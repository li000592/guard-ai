import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { findGitRoot, realPath } from "./detect.mjs";

export function findGitExcludePath(root) {
  const res = spawnSync("git", ["rev-parse", "--git-path", "info/exclude"], {
    cwd: root,
    encoding: "utf8",
  });
  if (res.status !== 0) return null;
  const raw = (res.stdout ?? "").trim();
  if (!raw) return null;
  return path.resolve(root, raw);
}

export function getSubprojectPrefix(root) {
  const gitRoot = findGitRoot(root);
  if (!gitRoot || realPath(gitRoot) === realPath(root)) return "";
  return path.relative(realPath(gitRoot), realPath(root)).split(path.sep).join("/");
}

export function localExcludeMarkers(subPrefix = "") {
  const suffix = subPrefix ? ` (${subPrefix})` : "";
  return {
    start: `# guard-ai:local:start${suffix}`,
    end: `# guard-ai:local:end${suffix}`,
  };
}

export function getTrackedFilesSet(root, rels) {
  const clean = [...new Set(rels.filter(Boolean).map((r) => r.replace(/\\/g, "/").replace(/\/+$/, "")))];
  if (!clean.length) return new Set();
  const res = spawnSync("git", ["ls-files", "-z", "--", ...clean], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.status !== 0) return new Set();
  return new Set((res.stdout ?? "").split("\0").filter(Boolean).map((p) => p.replace(/\\/g, "/")));
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function anchoredBlockRegex(markers, flags = "m") {
  return new RegExp(
    `^${escapeRegExp(markers.start)}\\r?\\n[\\s\\S]*?^${escapeRegExp(markers.end)}(?=\\r?\\n|$)`,
    flags,
  );
}

/**
 * Returns true when `text` contains a full-line-anchored managed block matching `markers`.
 */
export function hasManagedBlock(text, markers) {
  return anchoredBlockRegex(markers, "m").test(String(text ?? ""));
}

/**
 * Replace an existing full-line-anchored managed block without interpreting `$` sequences in `block`.
 */
export function replaceManagedBlock(text, markers, block) {
  return String(text ?? "").replace(anchoredBlockRegex(markers, "m"), () => block);
}

/**
 * Remove a full-line-anchored managed block and normalize surrounding blank lines.
 */
export function removeManagedBlock(text, markers) {
  const re = new RegExp(
    `\\r?\\n?^${escapeRegExp(markers.start)}\\r?\\n[\\s\\S]*?^${escapeRegExp(markers.end)}\\r?\\n?`,
    "gm",
  );
  return String(text ?? "").replace(re, "\n");
}

export function upsertLocalExcludeBlock(current, entries, markers) {
  const blockBody = [markers.start, ...entries, markers.end].join("\n");
  if (hasManagedBlock(current, markers)) {
    return replaceManagedBlock(current, markers, blockBody);
  }
  const trimmed = current.replace(/\s*$/, "");
  return trimmed ? `${trimmed}\n\n${blockBody}\n` : `${blockBody}\n`;
}

export function removeLocalExcludeBlock(current, markers) {
  const startIdx = current.indexOf(markers.start);
  const endIdx = current.indexOf(markers.end);
  if (startIdx < 0 || endIdx <= startIdx) return current;
  let before = current.slice(0, startIdx).replace(/[ \t]*\r?\n?$/, "");
  let after = current.slice(endIdx + markers.end.length).replace(/^\r?\n/, "");
  if (!before && !after) return "";
  if (!before) return after.endsWith("\n") ? after : after + "\n";
  if (!after) return before.endsWith("\n") ? before : before + "\n";
  const sep = before.endsWith("\n") ? "\n" : "\n\n";
  const out = before + sep + after;
  return out.endsWith("\n") ? out : out + "\n";
}

function normalizeRel(root, raw) {
  const cleaned = String(raw ?? "").trim();
  if (!cleaned) return "";
  const abs = path.isAbsolute(cleaned) ? cleaned : path.resolve(root, cleaned);
  const rel = path.relative(root, abs).split(path.sep).join("/");
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return "";
  return rel.replace(/^\.\//, "");
}

function runGitLines(root, args) {
  const res = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (res.status !== 0 || !res.stdout) return [];
  return res.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * Collect changed files (POSIX paths relative to `root`) that exist on disk.
 * - `staged: true` -> only staged index changes (`--cached`).
 * - `base: <ref>`  -> diff against `merge-base <ref> HEAD` (falling back to `<ref>`).
 * - default        -> working tree + staged changes + untracked non-ignored files.
 */
export function collectChangedFiles(root, { base = null, staged = false } = {}) {
  const found = new Set();
  const addLines = (lines) => {
    for (const line of lines) {
      const rel = normalizeRel(root, line);
      if (!rel) continue;
      if (fs.existsSync(path.join(root, rel))) {
        found.add(rel);
      }
    }
  };

  if (staged) {
    addLines(runGitLines(root, ["diff", "--name-only", "--diff-filter=ACMR", "--cached"]));
  } else if (base) {
    const mb = runGitLines(root, ["merge-base", base, "HEAD"])[0];
    const ref = mb || base;
    addLines(runGitLines(root, ["diff", "--name-only", "--diff-filter=ACMR", ref]));
  } else {
    addLines(runGitLines(root, ["diff", "--name-only", "--diff-filter=ACMR", "HEAD"]));
    // Fallback for repos with no commits yet
    if (found.size === 0) {
      addLines(runGitLines(root, ["diff", "--name-only", "--diff-filter=ACMR", "--cached"]));
      addLines(runGitLines(root, ["diff", "--name-only", "--diff-filter=ACMR"]));
    }
    addLines(runGitLines(root, ["ls-files", "--others", "--exclude-standard"]));
  }

  return [...found].sort((a, b) => a.localeCompare(b));
}
