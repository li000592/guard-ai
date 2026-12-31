import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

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
