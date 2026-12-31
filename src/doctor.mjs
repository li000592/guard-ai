import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { detect, exists, findGitRoot, mergeUiDirs, readJson, realPath, resolveCapabilities, resolveKind } from "./detect.mjs";
import { findConfigFile, loadUserConfig, readConfigSync, resolveCopilotSkillsDir } from "./config.mjs";
import { SKILL_IDS } from "./prompts.mjs";
import { resolveVerifyHarness } from "./verify-harness.mjs";
import { buildEslintConfigObject } from "./eslint-config.mjs";
import { runCustomRules } from "./custom-rules.mjs";

import {
  BASELINE_REL,
  buildBaselineMap,
  buildBaselineMapFromDiagnostics,
  compareAgainstBaseline,
  formatBaselineSummary,
  loadBaseline,
  saveBaseline,
} from "./baseline.mjs";
import {
  diagnosticsToTelemetryRules,
  formatDiagnostics,
  normalizeEslintResults,
} from "./diagnostics.mjs";
import { buildGuardrailsRules } from "./rules-preset.mjs";
import { findOxlintRunner, tryRunOxlintGuardrails, validateElectronLayoutPaths } from "./oxlint-gate.mjs";
import { collectChangedFiles } from "./changed-files.mjs";
import { ELECTRON_DOMAINS, ELECTRON_TOOL_ADAPTERS, hasToolScopedElectronInstructions } from "./electron-instructions.mjs";
import { detectCiBaseRef, runIntegrity } from "./integrity.mjs";
import { runDrogonLint } from "./drogon-lint.mjs";
import { runOpenWrtLint } from "./openwrt-lint.mjs";
import { isBurnInEnabled } from "./telemetry.mjs";
import { findGitExcludePath, getSubprojectPrefix, localExcludeMarkers } from "./init.mjs";

const CLI_VERSION =
  JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8"))
    .version ?? "0.0.0";

const require = createRequire(import.meta.url);
const MISSING_ESLINT_HINT =
  'Install optional peers (`npm i -D eslint @typescript-eslint/parser "typescript@<7"`) or configure Oxlint via `guard-ai/oxlint`.';

function loadEslintModule(root) {
  try {
    return require("eslint");
  } catch {
    if (root) {
      const hostPkg = path.join(root, "package.json");
      if (exists(hostPkg)) {
        try {
          return createRequire(hostPkg)("eslint");
        } catch {
          return null;
        }
      }
    }
    return null;
  }
}

export function isFeatureRegistryPlaceholder(root, rel = "docs/feature-map.md") {
  const abs = path.join(root, rel);
  if (!exists(abs)) return true;
  const text = fs.readFileSync(abs, "utf8");
  return /_\(fill in|_\(\.\.\.\)_/.test(text);
}

export function isFeatureMapPlaceholder(root) {
  return isFeatureRegistryPlaceholder(root, "docs/feature-map.md");
}

function featureDocRels(cfg) {
  const harness = resolveVerifyHarness(cfg);
  return harness.features ? ["AGENTS.md", harness.features] : ["AGENTS.md"];
}

function copilotSkillStatus(root, tools, cfg = {}) {
  const skillsDir = resolveCopilotSkillsDir(root, cfg, tools);
  const missingPrimary = SKILL_IDS.filter((id) => !exists(path.join(root, skillsDir, id, "SKILL.md")));
  if (!missingPrimary.length) {
    if (skillsDir === ".agents/skills" && tools.includes("antigravity")) {
      return { ok: true, detail: `${SKILL_IDS.length} workflows reused from .agents/skills` };
    }
    return { ok: true, detail: `${SKILL_IDS.length} workflows in ${skillsDir}` };
  }
  const prompts = SKILL_IDS.filter((id) => !exists(path.join(root, ".github/prompts", id + ".prompt.md")));
  if (!prompts.length) return { ok: true, detail: `${SKILL_IDS.length} legacy prompt workflows` };
  return { ok: false, detail: "missing " + missingPrimary.join(", ") };
}

const UNKNOWN_RULE_DEF_RE = /^Definition for rule '.+' was not found\.?$/;

export function isUnknownRuleDisableMessage(msg) {
  return Boolean(msg && UNKNOWN_RULE_DEF_RE.test(String(msg.message ?? "")));
}

export function filterUnknownRuleDisableResults(results) {
  return results.map((fileRes) => {
    const messages = (fileRes.messages ?? []).filter((m) => !isUnknownRuleDisableMessage(m));
    if (messages.length === (fileRes.messages ?? []).length) return fileRes;
    const errorCount = messages.filter((m) => m.severity === 2).length;
    const warningCount = messages.filter((m) => m.severity === 1).length;
    const fatalErrorCount = messages.filter((m) => m.fatal).length;
    return { ...fileRes, messages, errorCount, warningCount, fatalErrorCount };
  });
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

function isValidEvidenceFile(abs, name, size) {
  const lower = name.toLowerCase();
  if (lower.endsWith(".png")) {
    if (size < 256) return false;
    const buf = Buffer.alloc(8);
    const fd = fs.openSync(abs, "r");
    try {
      fs.readSync(fd, buf, 0, 8, 0);
    } finally {
      fs.closeSync(fd);
    }
    return buf.equals(PNG_MAGIC);
  }
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
    if (size < 256) return false;
    const buf = Buffer.alloc(3);
    const fd = fs.openSync(abs, "r");
    try {
      fs.readSync(fd, buf, 0, 3, 0);
    } finally {
      fs.closeSync(fd);
    }
    return buf.equals(JPEG_MAGIC);
  }
  if (lower.endsWith(".webp")) {
    if (size < 256) return false;
    const buf = Buffer.alloc(12);
    const fd = fs.openSync(abs, "r");
    try {
      fs.readSync(fd, buf, 0, 12, 0);
    } finally {
      fs.closeSync(fd);
    }
    return buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP";
  }
  if (lower.endsWith(".webm") || lower.endsWith(".mp4")) {
    return size >= 1024;
  }
  if (lower.endsWith(".txt") || lower.endsWith(".log") || lower.endsWith(".json")) {
    if (size < 64) return false;
    const text = fs.readFileSync(abs, "utf8");
    if (text.includes("replace with real Playwright screenshot")) return false;
    return true;
  }
  return false;
}

function resolveEvidenceDir(root, cfg = {}) {
  const rel =
    typeof cfg?.verify?.evidenceDir === "string" && cfg.verify.evidenceDir.trim()
      ? cfg.verify.evidenceDir.trim().replace(/\\/g, "/").replace(/\/+$/, "")
      : ".guardrails/evidence";
  return { rel, abs: path.resolve(root, rel) };
}

function walkEvidenceFiles(dir, maxDepth = 3) {
  const out = [];
  const queue = [{ cur: dir, depth: 0 }];
  while (queue.length) {
    const { cur, depth } = queue.shift();
    let entries = [];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.name.startsWith(".")) continue;
      const abs = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (depth < maxDepth) queue.push({ cur: abs, depth: depth + 1 });
        continue;
      }
      if (!ent.isFile()) continue;
      try {
        const stat = fs.statSync(abs);
        out.push({ abs, name: ent.name, rel: path.relative(dir, abs).split(path.sep).join("/"), size: stat.size, mtimeMs: stat.mtimeMs });
      } catch {
        continue;
      }
    }
  }
  return out;
}

export function hasRealEvidence(root, evidenceDirRel = undefined) {
  const { abs } = resolveEvidenceDir(root, evidenceDirRel ? { verify: { evidenceDir: evidenceDirRel } } : {});
  if (!exists(abs)) return false;
  return walkEvidenceFiles(abs).some((entry) => isValidEvidenceFile(entry.abs, entry.name, entry.size));
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp)$/i;
const UI_FILE_RE = /\.(?:tsx|jsx|vue|svelte|css|scss|sass|less|html)$/i;
const UI_IGNORE_RE = /(?:^|\/)(?:__tests__|tests?|e2e|dist|dist-[^/]+|build|node_modules|\.guardrails|\.worktrees)\/|\.(?:test|spec|stories)\./i;
const CPP_SRC_RE = /\.(?:c|cc|cpp|cxx)$/i;
const CPP_IGNORE_SCAN_DIRS = new Set(["node_modules", ".git", "target", "third_party", "vendor", "dist", ".worktrees"]);

function getGitCommitTimeMs(root, rel) {
  const res = spawnSync("git", ["log", "-1", "--format=%ct", "--", rel], {
    cwd: root,
    encoding: "utf8",
  });
  if (res.status !== 0) return null;
  const sec = Number((res.stdout ?? "").trim());
  return Number.isFinite(sec) && sec > 0 ? sec * 1000 : null;
}

function listGitChangedFiles(root, { base = null, env = process.env } = {}) {
  const gitCheck = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], {
    cwd: root,
    encoding: "utf8",
  });
  if (gitCheck.status !== 0) return { files: [], uncommitted: new Set() };

  const uncommitted = new Set();
  const res = spawnSync("git", ["status", "--porcelain", "-z", "--untracked-files=all"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  const byPath = new Map();
  if (res.status === 0 && res.stdout) {
    const tokens = res.stdout.split("\0").filter(Boolean);
    for (let i = 0; i < tokens.length; i += 1) {
      const entry = tokens[i];
      if (entry.length < 4) continue;
      const xy = entry.slice(0, 2);
      const rel = entry.slice(3).split("\\").join("/");
      if (xy.includes("R") || xy.includes("C")) i += 1;
      if (xy[0] === "D" || xy[1] === "D") continue;
      uncommitted.add(rel);
      byPath.set(rel, { rel, committed: false });
    }
  }

  const effectiveBase = base ?? detectCiBaseRef(root, env)?.ref ?? null;
  if (effectiveBase) {
    const mb = spawnSync("git", ["merge-base", effectiveBase, "HEAD"], {
      cwd: root,
      encoding: "utf8",
    });
    const mergeBase = mb.status === 0 ? (mb.stdout ?? "").trim() : "";
    if (mergeBase) {
      const diffRes = spawnSync(
        "git",
        ["-c", "core.quotepath=false", "diff", "--name-only", "--diff-filter=ACMR", "-z", mergeBase, "HEAD"],
        { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
      );
      if (diffRes.status === 0 && diffRes.stdout) {
        for (const raw of diffRes.stdout.split("\0").filter(Boolean)) {
          const rel = raw.split("\\").join("/");
          if (!byPath.has(rel)) {
            byPath.set(rel, { rel, committed: true });
          }
        }
      }
    }
  }

  return { files: [...byPath.values()], uncommitted };
}

export function findChangedUiFiles(root, options = {}) {
  const { files } = listGitChangedFiles(root, options);
  const out = [];
  for (const item of files) {
    const { rel, committed } = item;
    if (!UI_FILE_RE.test(rel) || UI_IGNORE_RE.test(rel)) continue;
    const abs = path.join(root, rel);
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile()) continue;
      const commitTimeMs = committed ? getGitCommitTimeMs(root, rel) : null;
      out.push({
        rel,
        committed,
        mtimeMs: committed && commitTimeMs !== null ? commitTimeMs : stat.mtimeMs,
      });
    } catch {
      continue;
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

function loadTrackedEvidenceCommitTimes(root, evRel) {
  const ls = spawnSync("git", ["ls-files", "-z", "--", evRel], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  const tracked = new Set(ls.status === 0 && ls.stdout ? ls.stdout.split("\0").filter(Boolean) : []);
  const commitTimes = new Map();
  if (!tracked.size) return { tracked, commitTimes };

  const logRes = spawnSync(
    "git",
    ["-c", "core.quotepath=false", "log", "--format=__GAI_CT__%ct", "--name-only", "-z", "--", evRel],
    { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  if (logRes.status === 0 && logRes.stdout) {
    let currentMs = null;
    for (const token of logRes.stdout.split("\0")) {
      if (!token) continue;
      const cleaned = token.replace(/^\n+/, "");
      if (!cleaned) continue;
      if (cleaned.startsWith("__GAI_CT__")) {
        const sec = Number(cleaned.slice("__GAI_CT__".length));
        currentMs = Number.isFinite(sec) ? sec * 1000 : null;
      } else if (currentMs !== null && tracked.has(cleaned) && !commitTimes.has(cleaned)) {
        commitTimes.set(cleaned, currentMs);
      }
    }
  }
  return { tracked, commitTimes };
}

export function inspectEvidence(root, cfg = {}, options = {}) {
  const { rel: evRel, abs: dir } = resolveEvidenceDir(root, cfg);
  const effectiveBase = options?.base ?? cfg?.integrity?.base ?? null;
  const { uncommitted } = listGitChangedFiles(root, { base: effectiveBase, env: options?.env });
  let hasAny = false;
  let latestAny = null;
  let latestImage = null;

  if (exists(dir)) {
    const { tracked, commitTimes } = loadTrackedEvidenceCommitTimes(root, evRel);
    for (const entry of walkEvidenceFiles(dir)) {
      if (!isValidEvidenceFile(entry.abs, entry.name, entry.size)) continue;
      hasAny = true;
      const relFromRoot = path.relative(root, entry.abs).split(path.sep).join("/");
      const imgCommitMs =
        tracked.has(relFromRoot) && !uncommitted.has(relFromRoot)
          ? (commitTimes.get(relFromRoot) ?? null)
          : null;
      const effectiveTimeMs = imgCommitMs !== null ? imgCommitMs : entry.mtimeMs;
      const item = { name: entry.rel, abs: entry.abs, mtimeMs: effectiveTimeMs };
      if (!latestAny || item.mtimeMs > latestAny.mtimeMs) latestAny = item;
      if (IMAGE_EXT_RE.test(entry.name) && (!latestImage || item.mtimeMs > latestImage.mtimeMs)) {
        latestImage = item;
      }
    }
  }

  const changedUiFiles =
    cfg?.verify?.screenshot !== false
      ? findChangedUiFiles(root, { base: effectiveBase, env: options?.env })
      : [];

  if (!hasAny) {
    if (changedUiFiles.length > 0) {
      const latestUi = changedUiFiles.reduce((a, b) => (b.mtimeMs > a.mtimeMs ? b : a));
      return {
        status: "missing-image",
        hasAny: false,
        changedUiFiles,
        latestUi,
        evidenceDir: evRel,
        detail: `no image screenshot found for modified UI file ${latestUi.rel} — run \`${resolveVerifyHarness(cfg).screenshotHint}\` or Playwright`,
      };
    }
    return {
      status: "missing",
      hasAny: false,
      changedUiFiles: [],
      evidenceDir: evRel,
      detail: `no valid artifact recorded in ${evRel}/ (run \`${resolveVerifyHarness(cfg).screenshotHint}\` or Playwright)`,
    };
  }

  if (cfg?.verify?.screenshot !== false) {
    if (changedUiFiles.length > 0) {
      const latestUi = changedUiFiles.reduce((a, b) => (b.mtimeMs > a.mtimeMs ? b : a));
      if (!latestImage) {
        return {
          status: "missing-image",
          hasAny: true,
          changedUiFiles,
          latestUi,
          evidenceDir: evRel,
          detail: `no image screenshot found for modified UI file ${latestUi.rel} — run \`${resolveVerifyHarness(cfg).screenshotHint}\` or Playwright`,
        };
      }
      if (latestImage.mtimeMs < latestUi.mtimeMs) {
        return {
          status: "stale",
          hasAny: true,
          changedUiFiles,
          latestUi,
          latestImage,
          evidenceDir: evRel,
          detail: `stale screenshot (${latestImage.name} is older than modified UI file ${latestUi.rel}) — run \`${resolveVerifyHarness(cfg).screenshotHint}\` or Playwright after UI edits`,
        };
      }
      return {
        status: "fresh",
        hasAny: true,
        changedUiFiles,
        latestUi,
        latestImage,
        evidenceDir: evRel,
        detail: `fresh screenshot (${latestImage.name}) newer than modified UI files`,
      };
    }
  }

  return {
    status: "ok",
    hasAny: true,
    changedUiFiles: [],
    latestAny,
    latestImage,
    evidenceDir: evRel,
    detail: `real artifact found in ${evRel}/`,
  };
}

export function findCompileCommandsDir(root, cfg = {}) {
  if (typeof cfg?.verify?.buildDir === "string" && cfg.verify.buildDir.trim()) {
    const explicit = path.resolve(root, cfg.verify.buildDir);
    if (exists(path.join(explicit, "compile_commands.json"))) return explicit;
    return null;
  }
  const fixed = [".", "build", "cmake-build-debug", "cmake-build-release", "out/build"];
  for (const rel of fixed) {
    const dir = path.resolve(root, rel);
    if (exists(path.join(dir, "compile_commands.json"))) return dir;
  }
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift();
    if (depth > 0) {
      if (exists(path.join(dir, "compile_commands.json"))) return dir;
      if (exists(path.join(dir, "build", "compile_commands.json"))) return path.join(dir, "build");
    }
    if (depth >= 2) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith(".") || CPP_IGNORE_SCAN_DIRS.has(ent.name)) continue;
      queue.push({ dir: path.join(dir, ent.name), depth: depth + 1 });
    }
  }
  return null;
}

function findChangedCppFiles(root) {
  const out = [];
  for (const { rel } of listGitChangedFiles(root).files) {
    if (!CPP_SRC_RE.test(rel)) continue;
    if (/(?:^|\/)(?:build|target|vendor|models|views|third_party|node_modules|cmake-build-[^/]+)\//.test(rel)) continue;
    const abs = path.join(root, rel);
    if (exists(abs)) out.push(abs);
  }
  return [...new Set(out)].sort();
}

export function runClangTidyCheck(root, { cfg = /** @type {any} */ ({}), clangTidyBin = "clang-tidy", files = null } = {}) {
  const start = Date.now();
  if (cfg?.verify?.clangTidy === false) {
    return { status: "PASS", exitCode: 0, findings: [], text: "PASS  clang-tidy — disabled in config" };
  }
  const dbDir = findCompileCommandsDir(root, cfg);
  if (!dbDir) {
    return {
      status: "WARN",
      exitCode: 0,
      findings: [],
      text: "WARN  clang-tidy — skipped (compile_commands.json not found; configure CMake with -DCMAKE_EXPORT_COMPILE_COMMANDS=ON)",
    };
  }
  const useShell = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(clangTidyBin);
  const ver = spawnSync(clangTidyBin, ["--version"], { encoding: "utf8", shell: useShell });
  if (ver.error || ver.status !== 0) {
    return {
      status: "WARN",
      exitCode: 0,
      findings: [],
      text: `WARN  clang-tidy — skipped (${clangTidyBin} not found on PATH)`,
    };
  }
  const dbPath = path.join(dbDir, "compile_commands.json");
  const dbEntries = readJson(dbPath);
  const indexed = new Set();
  if (Array.isArray(dbEntries)) {
    for (const entry of dbEntries) {
      if (!entry || typeof entry.file !== "string") continue;
      const base = typeof entry.directory === "string" ? entry.directory : dbDir;
      indexed.add(path.resolve(base, entry.file));
    }
  }
  const rawTargets = Array.isArray(files)
    ? files.map((f) => path.resolve(root, f))
    : findChangedCppFiles(root);
  const targetFiles = rawTargets.filter((abs) => exists(abs) && indexed.has(abs));
  const dbRel = path.relative(root, dbDir).split(path.sep).join("/") || ".";
  if (!targetFiles.length) {
    return {
      status: "PASS",
      exitCode: 0,
      findings: [],
      text: `PASS  clang-tidy (${Date.now() - start}ms) — 0 changed C++ files in ${dbRel}/compile_commands.json`,
    };
  }

  const res = spawnSync(clangTidyBin, ["-p", dbDir, ...targetFiles], {
    cwd: root,
    encoding: "utf8",
    timeout: 60000,
    maxBuffer: 16 * 1024 * 1024,
    shell: useShell,
  });
  const combined = ((res.stdout ?? "") + "\n" + (res.stderr ?? "")).trim();
  const diagRe = /^(.+?):(\d+):\d+:\s+(warning|error):\s+(.+?)(?:\s+\[([^\]]+)\])?$/;
  const findings = [];
  for (const rawLine of combined.split(/\r?\n/)) {
    const m = rawLine.match(diagRe);
    if (!m) continue;
    const [, filePath, , sev, , checkName] = m;
    const rel = path.isAbsolute(filePath)
      ? path.relative(root, filePath).split(path.sep).join("/")
      : filePath.split(path.sep).join("/");
    findings.push({
      ruleId: checkName ? `clang-tidy/${checkName}` : "clang-tidy",
      severity: sev === "error" ? "error" : "warn",
      file: rel,
    });
  }
  const errors = findings.filter((f) => f.severity === "error").length;
  const warnings = findings.filter((f) => f.severity === "warn").length;
  const failed = res.status !== 0 || errors > 0 || Boolean(res.error);
  const status = failed ? "FAIL" : warnings > 0 ? "WARN" : "PASS";
  const detail = failed
    ? `${errors} error(s), ${warnings} warning(s) across ${targetFiles.length} file(s)`
    : warnings > 0
      ? `${warnings} warning(s) across ${targetFiles.length} file(s)`
      : `clean (${targetFiles.length} file(s))`;
  const lines = [`${status}  clang-tidy (${Date.now() - start}ms) — ${detail}`];
  if (combined && (failed || warnings > 0)) lines.push(combined);
  return {
    status,
    exitCode: failed ? 1 : 0,
    findings,
    text: lines.join("\n"),
  };
}

function line(status, label, detail) {
  return status.padEnd(4) + "  " + label + (detail ? " — " + detail : "");
}

function has(root, rel, needle) {
  const p = path.join(root, rel);
  if (!exists(p)) return false;
  if (!needle) return true;
  return fs.readFileSync(p, "utf8").includes(needle);
}

const KNOWN_EXT_RE = /\.(?:mjs|cjs|js|jsx|ts|tsx|json|md|yml|yaml|toml|rs|css|html|sh|jsonl|conf)$/;

export function findStaleDocPaths(root, docRels = ["AGENTS.md", "docs/feature-map.md"]) {
  const stale = [];
  for (const rel of docRels) {
    const abs = path.join(root, rel);
    if (!exists(abs)) continue;
    const text = fs.readFileSync(abs, "utf8");
    const seen = new Set();
    for (const m of text.matchAll(/`([^`\n]+)`/g)) {
      const token = m[1].trim().replace(/^\.\//, "");
      if (
        !token ||
        seen.has(token) ||
        token.includes(" ") ||
        token.includes("*") ||
        token.includes("<") ||
        token.includes(">") ||
        token.includes("://") ||
        token.startsWith("/") ||
        token.startsWith("-") ||
        token.startsWith("dist/") ||
        token.endsWith("log.jsonl") ||
        token.endsWith("compile_commands.json") ||
        (!token.includes("/") && token.startsWith("."))
      ) {
        continue;
      }
      if (!token.includes("/") && !KNOWN_EXT_RE.test(token)) continue;
      if (!KNOWN_EXT_RE.test(token)) continue;
      seen.add(token);
      if (!exists(path.join(root, token))) {
        stale.push({ doc: rel, ref: token });
      }
    }
  }
  return stale;
}

function parseMajorVersion(spec) {
  if (typeof spec !== "string") return null;
  const match = spec.trim().match(/^(?:[\^~>=<\s]*)(\d+)(?:\.|\b)/);
  return match ? Number(match[1]) : null;
}

function parseCargoTauriMajor(cargoText) {
  if (typeof cargoText !== "string") return null;
  const inline = cargoText.match(/^\s*tauri\s*=\s*\{[^}]*\bversion\s*=\s*"([^"]+)"/m);
  if (inline) return parseMajorVersion(inline[1]);
  const simple = cargoText.match(/^\s*tauri\s*=\s*"([^"]+)"/m);
  return simple ? parseMajorVersion(simple[1]) : null;
}

function checkEntryAndTauriPaths(root, pkg, add) {
  if (typeof pkg?.main === "string" && pkg.main.trim() && !pkg.main.startsWith("node:")) {
    const mainPath = path.resolve(root, pkg.main);
    if (!exists(mainPath)) {
      add("FAIL", "package.json main", `missing entry file: ${pkg.main}`);
    } else {
      add("PASS", "package.json main", pkg.main);
    }
  }

  const tauriConfCandidates = [
    path.join(root, "src-tauri", "tauri.conf.json"),
    path.join(root, "tauri.conf.json"),
  ];
  const tauriConfPath = tauriConfCandidates.find((p) => exists(p));
  if (tauriConfPath) {
    const tauriDir = path.dirname(tauriConfPath);
    const conf = readJson(tauriConfPath);
    const frontendDist = conf?.build?.frontendDist;
    if (typeof frontendDist === "string" && frontendDist.trim() && !/^https?:\/\//.test(frontendDist)) {
      const distPath = path.resolve(tauriDir, frontendDist);
      if (!exists(distPath)) {
        add("WARN", "tauri frontendDist", `${frontendDist} not built yet (relative to ${path.relative(root, tauriDir) || "."})`);
      } else {
        add("PASS", "tauri frontendDist", frontendDist);
      }
    }

    const icons = Array.isArray(conf?.bundle?.icon) ? conf.bundle.icon : [];
    const missingIcons = icons.filter((p) => typeof p === "string" && p.trim() && !exists(path.resolve(tauriDir, p)));
    if (missingIcons.length) {
      add("FAIL", "tauri bundle.icon", `missing: ${missingIcons.join(", ")}`);
    } else if (icons.length) {
      add("PASS", "tauri bundle.icon", `${icons.length} icon(s) exist`);
    }

    const resources = Array.isArray(conf?.bundle?.resources) ? conf.bundle.resources : [];
    const missingRes = resources.filter(
      (p) => typeof p === "string" && p.trim() && !/[*?]/.test(p) && !exists(path.resolve(tauriDir, p)),
    );
    if (missingRes.length) {
      add("FAIL", "tauri bundle.resources", `missing: ${missingRes.join(", ")}`);
    } else if (resources.length) {
      add("PASS", "tauri bundle.resources", "all non-glob resources exist");
    }
  }

  const tauriApiSpec = pkg?.dependencies?.["@tauri-apps/api"] ?? pkg?.devDependencies?.["@tauri-apps/api"];
  const cargoPath = path.join(root, "src-tauri", "Cargo.toml");
  if (tauriApiSpec && exists(cargoPath)) {
    const jsMajor = parseMajorVersion(tauriApiSpec);
    const rustMajor = parseCargoTauriMajor(fs.readFileSync(cargoPath, "utf8"));
    if (jsMajor !== null && rustMajor !== null) {
      if (jsMajor !== rustMajor) {
        add(
          "FAIL",
          "tauri version match",
          `@tauri-apps/api (${tauriApiSpec}, v${jsMajor}) mismatches src-tauri/Cargo.toml tauri (v${rustMajor}) — align both to the same major version`,
        );
      } else {
        add("PASS", "tauri version match", `v${jsMajor} (@tauri-apps/api & Cargo.toml)`);
      }
    }
  }
}

export function runDoctor(root, userConfig = undefined, configWarnings = []) {
  const manifest = readJson(path.join(root, ".guardrails", "manifest.json"));
  const cfgFile = findConfigFile(root);
  const cfg = userConfig !== undefined ? (userConfig ?? {}) : (readConfigSync(root).config ?? {});
  const info = detect(root, cfg.stack ?? manifest?.stack ?? null, { uiDir: cfg.uiDir, cppDir: cfg.cppDir });
  const rows = [];
  const add = (status, label, detail) => rows.push({ status, label, detail });

  if (cfgFile) add("PASS", "config", cfgFile);
  else add("WARN", "config", "guard.config.mjs not found (using manifest/defaults)");

  for (const w of configWarnings) {
    add("WARN", "config key", w);
  }

  const isLocal = Boolean(cfg.local !== undefined ? cfg.local : manifest?.local);
  if (isLocal) {
    const excludePath = findGitExcludePath(root);
    const markers = localExcludeMarkers(getSubprojectPrefix(root));
    if (!excludePath) {
      add("WARN", "local mode", "not a git repository; cannot manage .git/info/exclude");
    } else if (exists(excludePath) && fs.readFileSync(excludePath, "utf8").includes(markers.start)) {
      add("PASS", "local mode", "excluded via .git/info/exclude (tracked files untouched)");
    } else {
      add("WARN", "local mode", "missing guard-ai block in .git/info/exclude — run gai init --yes --local");
    }
  }

  if (manifest) {
    if (!manifest.cliVersion) {
      add(
        "WARN",
        "guard-ai templates",
        `manifest has no cliVersion (generated by <=0.4.0); installed CLI is v${CLI_VERSION} — run gai upgrade --yes (edited managed files like docs/feature-map.md are skipped safely)`,
      );
    } else if (manifest.cliVersion !== CLI_VERSION) {
      add(
        "WARN",
        "guard-ai templates",
        `generated by v${manifest.cliVersion}, installed CLI is v${CLI_VERSION} — run gai upgrade --yes (edited managed files like docs/feature-map.md are skipped safely)`,
      );
    }
  }

  const agentsPath = path.join(root, "AGENTS.md");
  if (has(root, "AGENTS.md", "ui-guardrails:start")) {
    const agentsText = fs.readFileSync(agentsPath, "utf8");
    const userText = agentsText.replace(
      /<!-- ui-guardrails:start -->[\s\S]*?<!-- ui-guardrails:end -->\s*/g,
      "",
    );
    const agentsLines = userText.trim() ? userText.trimEnd().split(/\r?\n/).length : 0;
    const agentsBytes = Buffer.byteLength(userText, "utf8");
    const maxLines =
      Number.isInteger(cfg.agents?.maxLines) && cfg.agents.maxLines > 0 ? cfg.agents.maxLines : 160;
    const maxBytes =
      Number.isInteger(cfg.agents?.maxBytes) && cfg.agents.maxBytes > 0 ? cfg.agents.maxBytes : 8192;
    const alreadyCompact =
      cfg.agents?.compact === true ||
      cfg.compactAgents === true ||
      (cfg.agents?.compact === undefined && cfg.compactAgents === undefined);
    if (agentsLines > maxLines || agentsBytes > maxBytes) {
      const advice = alreadyCompact
        ? "trim repo prose or move details to .guardrails/BACKGROUND.md / scoped instruction files"
        : "keep hard rules compact (gai init --compact) and move prose to .guardrails/BACKGROUND.md";
      add(
        "WARN",
        "AGENTS.md",
        `bloated (${agentsLines} user lines, ${agentsBytes} B outside managed block) — ${advice}`,
      );
    } else {
      add("PASS", "AGENTS.md", `hard rules present (${agentsLines} user lines)`);
    }
  } else if (exists(agentsPath)) {
    if (isLocal) {
      add("WARN", "AGENTS.md", "existing file kept untouched in local mode (no ui-guardrails block)");
    } else {
      add("FAIL", "AGENTS.md", "missing ui-guardrails block");
    }
  } else add("FAIL", "AGENTS.md", "missing");

  if (exists(path.join(root, ".guardrails/BACKGROUND.md"))) add("PASS", "BACKGROUND.md", ".guardrails/BACKGROUND.md");
  else add("FAIL", "BACKGROUND.md", "missing");

  const principlesPath = path.join(root, ".guardrails/principles.md");
  if (exists(principlesPath)) {
    const pText = fs.readFileSync(principlesPath, "utf8");
    const pLines = pText.split(/\r?\n/).length;
    const pBytes = Buffer.byteLength(pText, "utf8");
    if (pLines > 80 || pBytes > 4096) {
      add(
        "WARN",
        "principles.md",
        `bloated (${pLines} lines, ${pBytes} B) — trim to concise design-principles, project-goals, and empirical-research anchors`,
      );
    } else {
      add("PASS", "principles.md", `.guardrails/principles.md (${pLines} lines)`);
    }
  }

  const tools = cfg.tools ?? manifest?.tools ?? ["antigravity", "cursor", "claude", "copilot"];
  const skillCount = `${SKILL_IDS.length} workflows`;
  if (tools.includes("antigravity")) {
    const missing = SKILL_IDS.filter((id) => !exists(path.join(root, ".agents/skills", id, "SKILL.md")));
    add(missing.length ? "FAIL" : "PASS", "Antigravity skills", missing.length ? "missing " + missing.join(", ") : skillCount);
  }
  if (tools.includes("cursor")) {
    const missing = SKILL_IDS.filter((id) => !exists(path.join(root, ".cursor/skills", id, "SKILL.md")));
    add(missing.length ? "FAIL" : "PASS", "Cursor skills", missing.length ? "missing " + missing.join(", ") : skillCount);
  }
  if (tools.includes("claude")) {
    const missing = SKILL_IDS.filter((id) => !exists(path.join(root, ".claude/commands", id + ".md")));
    add(missing.length ? "FAIL" : "PASS", "Claude commands", missing.length ? "missing " + missing.join(", ") : skillCount);
  }
  if (tools.includes("copilot")) {
    const status = copilotSkillStatus(root, tools, cfg);
    add(status.ok ? "PASS" : "FAIL", "Copilot skills", status.detail);
    const gitRootForCopilot = findGitRoot(root);
    if (gitRootForCopilot && realPath(gitRootForCopilot) !== realPath(root)) {
      add(
        "WARN",
        "Copilot placement",
        `VS Code Copilot reads .github/ at repo root (${path.relative(root, gitRootForCopilot) || ".."}), not nested subproject .github/`,
      );
    }
  }

  const caps = resolveCapabilities(info, cfg);
  const kind = resolveKind(caps, cfg);
  if (caps.js) {
    if (info.stack.kind === "electron" && (cfg.electronLayout || cfg.dirs)) {
      const explicitLayout = cfg.electronLayout ?? cfg.dirs;
      const layoutIssues = validateElectronLayoutPaths(root, explicitLayout);
      if (layoutIssues.length) {
        add("FAIL", "electron layout", layoutIssues.join("; "));
      } else {
        add("PASS", "electron layout", "configured paths exist");
      }
    }
    add("PASS", "ESLint plugin", "guard-ai/eslint-plugin");
    const eslintCfgPath = path.join(root, "eslint.config.guardrails.mjs");
    if (!exists(eslintCfgPath)) {
      const runner = findOxlintRunner(root);
      let oxParity = false;
      if (runner) {
        const requiredRules = buildGuardrailsRules({
          stackKind: info.stack.kind,
          dirs: info.dirs,
          level: cfg.lint?.level,
          strictReact: cfg.strictReact ?? manifest?.strictReact,
          strict: cfg.strict,
          explanatoryComments: cfg.explanatoryComments,
          ruleOverrides: cfg.lint?.rules,
          allowTicketId: Boolean(cfg.allowTicketId),
          plugins: cfg.lint?.plugins,
        });
        oxParity = Boolean(tryRunOxlintGuardrails(root, requiredRules, runner).used);
      }
      if (oxParity) {
        add("PASS", "ESLint config", `optional (${runner.label} parity gate active)`);
      } else {
        add("FAIL", "ESLint config", "eslint.config.guardrails.mjs missing");
      }
    } else if (!fs.readFileSync(eslintCfgPath, "utf8").includes("guard-ai/eslint-plugin")) {
      add("FAIL", "ESLint config", "eslint.config.guardrails.mjs must import guard-ai/eslint-plugin — run gai upgrade");
    } else {
      add("PASS", "ESLint config", "eslint.config.guardrails.mjs");
    }
    if (info.stack.kind === "electron") {
      const toolScoped = hasToolScopedElectronInstructions(root, tools);
      const allCanonical = ELECTRON_DOMAINS.every((id) => exists(path.join(root, ".guardrails/instructions", id + ".md")));
      if (allCanonical) {
        add("PASS", "Electron instructions", "path-scoped main/preload/renderer contracts");
      } else if (toolScoped.ok) {
        add(
          "PASS",
          "Electron instructions",
          `tool-scoped main/preload/renderer contracts (${toolScoped.adapters.join(", ")})`,
        );
      } else {
        const missing = ELECTRON_DOMAINS.filter(
          (id) =>
            !exists(path.join(root, ".guardrails/instructions", id + ".md")) &&
            !(toolScoped.adapters.length > 0 && toolScoped.adapters.every((t) => exists(path.join(root, ELECTRON_TOOL_ADAPTERS[t](id))))),
        );
        add("FAIL", "Electron instructions", "missing " + missing.join(", "));
      }
    }
    const harness = resolveVerifyHarness(cfg);
    if (harness.doctorCmd) {
      add("PASS", "verify doctorCmd", harness.doctorCmd);
    } else {
      const hasVerify = exists(path.join(root, "scripts/verify.mjs"));
      add(hasVerify ? "PASS" : "FAIL", "scripts/verify.mjs", hasVerify ? "present" : "missing");
    }
    if (typeof cfg?.verify?.fuzzCmd === "string" && cfg.verify.fuzzCmd.trim()) {
      add("PASS", "verify fuzzCmd", cfg.verify.fuzzCmd.trim());
    }
    if (harness.features) {
      if (!exists(path.join(root, harness.features))) {
        add("FAIL", harness.features, "missing");
      } else if (isFeatureRegistryPlaceholder(root, harness.features)) {
        add("WARN", harness.features, "template placeholders remain — populate via create-verification-skill");
      } else {
        add("PASS", harness.features, "populated");
      }
    }

    const ev = inspectEvidence(root, cfg);
    if (ev.status === "ok" || ev.status === "fresh") {
      add("PASS", "verification evidence", ev.status === "fresh" ? ev.detail : `${ev.evidenceDir}/ has recorded artifacts`);
    } else if (ev.status === "missing") {
      add("WARN", "verification evidence", `none recorded yet — run ${harness.screenshotHint} or E2E and save real evidence`);
    } else {
      add("WARN", "verification evidence", ev.detail);
    }

    const rootPkg = readJson(path.join(root, "package.json")) ?? {};
    const pkgDeps = {
      ...(rootPkg.dependencies ?? {}),
      ...(rootPkg.devDependencies ?? {}),
      ...(info.pkg?.dependencies ?? {}),
      ...(info.pkg?.devDependencies ?? {}),
    };
    const binName = process.platform === "win32" ? "gai.cmd" : "gai";
    const hasLocalGai =
      Boolean(pkgDeps["guard-ai"]) ||
      exists(path.join(root, "node_modules", ".bin", binName)) ||
      (info.uiDir && info.uiDir !== "." && exists(path.join(root, info.uiDir, "node_modules", ".bin", binName)));
    if (hasLocalGai) {
      add("PASS", "guard-ai dependency", pkgDeps["guard-ai"] ? `guard-ai ${pkgDeps["guard-ai"]}` : "node_modules/.bin/gai present");
    } else if (isLocal) {
      add("PASS", "guard-ai dependency", "optional in local mode (run via gai / npx guard-ai)");
    } else {
      const installCmd = info.packageManager === "pnpm" ? "pnpm add -D guard-ai" : info.packageManager === "yarn" ? "yarn add -D guard-ai" : info.packageManager === "bun" ? "bun add -d guard-ai" : "npm i -D guard-ai";
      add("FAIL", "guard-ai dependency", `not installed locally — run: ${installCmd}`);
    }

    const scripts = info.pkg?.scripts ?? {};
    const rp = info.packageManager === "pnpm" ? "pnpm" : info.packageManager === "yarn" ? "yarn" : info.packageManager === "bun" ? "bun run" : "npm run";
    const legacyLint = new Set([
      "vp lint",
      "vp lint && gai lint",
      "eslint --no-error-on-unmatched-pattern -c eslint.config.guardrails.mjs .",
    ]);
    const legacyCheck = `${rp} guardrails:lint && ${rp} verify:doctor`;
    for (const name of ["verify:doctor", "guardrails:lint", "guardrails:check"]) {
      if (!scripts[name]) {
        add(isLocal ? "PASS" : "FAIL", "script " + name, isLocal ? "optional in local mode" : "missing");
      } else if (name === "guardrails:lint" && legacyLint.has(scripts[name])) {
        add("FAIL", "script " + name, `${scripts[name]} is stale — re-run gai init to upgrade to gai lint`);
      } else if (name === "guardrails:check" && scripts[name] === legacyCheck) {
        add("FAIL", "script " + name, `${scripts[name]} is stale — re-run gai init to upgrade to gai check`);
      } else add("PASS", "script " + name, scripts[name]);
    }
  }

  if (caps.cpp) {
    add(exists(path.join(root, ".clang-tidy")) ? "PASS" : "WARN", "clang-tidy config", exists(path.join(root, ".clang-tidy")) ? ".clang-tidy" : "missing — re-run gai init");
    add(exists(path.join(root, ".clang-format")) ? "PASS" : "WARN", "clang-format config", exists(path.join(root, ".clang-format")) ? ".clang-format" : "missing — re-run gai init");
    if (!caps.js) {
      if (!exists(path.join(root, "docs/feature-map.md"))) {
        add("WARN", "docs/feature-map.md", "missing — re-run gai init to scaffold C++ contract map");
      } else if (isFeatureMapPlaceholder(root)) {
        const fields = cfg?.openwrt ? "routes, topics, and UCI keys" : "routes and topics";
        add("WARN", "docs/feature-map.md", `template placeholders remain — populate ${fields}`);
      } else {
        add("PASS", "docs/feature-map.md", "populated");
      }
    }
    const dbDir = findCompileCommandsDir(root, cfg);
    if (dbDir) {
      const dbRel = path.relative(root, dbDir).split(path.sep).join("/") || ".";
      add("PASS", "compile_commands.json", `${dbRel}/compile_commands.json`);
    } else {
      add("WARN", "compile_commands.json", "not found (configure CMake with -DCMAKE_EXPORT_COMPILE_COMMANDS=ON for clang-tidy)");
    }
    if (info.stack.kind === "drogon") {
      add(
        has(root, "AGENTS.md", "guard-ai:drogon-cpp-rules:start") ? "PASS" : "WARN",
        "Drogon C++ rules",
        has(root, "AGENTS.md", "guard-ai:drogon-cpp-rules:start") ? "AGENTS.md" : "missing guard-ai:drogon-cpp-rules block — run gai upgrade",
      );
    }
  } else {
    const legacyCppConfigs = [".clang-tidy", ".clang-format"].filter((rel) => exists(path.join(root, rel)));
    if (legacyCppConfigs.length) {
      add(
        "WARN",
        "legacy C/C++ configs",
        `${legacyCppConfigs.join(", ")} found on non-C/C++ repo (likely leftover from guard-ai <=0.3.0) — remove if unused`,
      );
    }
  }

  const workflowsDir = path.join(root, ".github", "workflows");
  const gitRootForWf = findGitRoot(root);
  if (gitRootForWf && realPath(gitRootForWf) !== realPath(root) && exists(path.join(workflowsDir, "ui-guardrails.yml"))) {
    add(
      "WARN",
      "nested CI workflow",
      ".github/workflows/ui-guardrails.yml sits below git root so GitHub Actions will ignore it — run gai upgrade to prune",
    );
  }
  if (exists(workflowsDir)) {
    const workflowText = fs
      .readdirSync(workflowsDir)
      .filter((name) => /\.(ya?ml)$/.test(name))
      .map((name) => fs.readFileSync(path.join(workflowsDir, name), "utf8"))
      .join("\n");
    if (caps.js) {
      const pinned =
        workflowText.includes("node_modules/.bin/gai check") ||
        workflowText.includes("pnpm exec gai check") ||
        workflowText.includes("yarn gai check") ||
        workflowText.includes("bunx --no-install gai check");
      if (!pinned && isLocal) add("PASS", "CI guardrails check", "optional in local mode");
      else if (!pinned) add("FAIL", "CI guardrails check", "no workflow runs a pinned local gai check");
      else add("PASS", "CI guardrails check", "pinned local gai check");
    } else {
      const hasCppCi = /\bgai\s+(?:check|lint)\b/.test(workflowText);
      if (!hasCppCi) add("WARN", "CI guardrails check", "no workflow runs gai check or gai lint");
      else add("PASS", "CI guardrails check", "runs gai check/lint");
    }
  }

  const stale = findStaleDocPaths(root, featureDocRels(cfg));
  if (stale.length) {
    add("WARN", "doc path refs", stale.map((s) => `${s.doc} -> ${s.ref}`).join(", "));
  } else {
    add("PASS", "doc path refs", "all referenced files exist");
  }

  checkEntryAndTauriPaths(root, info.pkg, add);

  const burnOn = isBurnInEnabled(root, cfg);
  add(
    "PASS",
    "burn-in",
    !burnOn ? "off (enable via: gai burn-in on)" : "on (.guardrails/log.jsonl)",
  );

  add(
    "PASS",
    "detected",
    "kind=" + kind + " stack=" + info.stack.kind + " pm=" + info.packageManager + " linter=" + (info.linter.kinds.join(",") || "none"),
  );

  const fail = rows.filter((r) => r.status === "FAIL").length;
  const warn = rows.filter((r) => r.status === "WARN").length;
  const text =
    rows.map((r) => line(r.status, r.label, r.detail)).join("\n") +
    "\ndoctor: " +
    (fail ? "FAIL" : warn ? "WARN" : "PASS") +
    " (" +
    fail +
    " fail, " +
    warn +
    " warn)";
  return { rows, fail, warn, text, exitCode: fail ? 1 : 0 };
}

const COMPACT_DIAG_THRESHOLD = 15;
const COMPACT_BYTES_THRESHOLD = 4096;
const LAST_CHECK_LOG_REL = ".guardrails/last-check.log";

function writeLastCheckLog(root, content) {
  try {
    const abs = path.join(root, LAST_CHECK_LOG_REL);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content + "\n");
    return LAST_CHECK_LOG_REL;
  } catch {
    return null;
  }
}

export function formatCompactDiagnosticsSummary(diagnostics, fullText = "") {
  if (!Array.isArray(diagnostics) || diagnostics.length === 0) return "";
  const byRule = new Map();
  const byDir = new Map();
  for (const d of diagnostics) {
    byRule.set(d.ruleId, (byRule.get(d.ruleId) ?? 0) + 1);
    const segs = String(d.file || "").split("/").filter(Boolean);
    const dir = segs.length > 1 ? segs.slice(0, Math.min(2, segs.length - 1)).join("/") : ".";
    byDir.set(dir, (byDir.get(dir) ?? 0) + 1);
  }
  const topRules = [...byRule.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8);
  const topDirs = [...byDir.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6);
  const lines = [
    `  summary: ${diagnostics.length} finding(s) across ${byDir.size} dir(s), ${byRule.size} rule(s)`,
    "  by rule: " + topRules.map(([r, n]) => `${r} (${n})`).join(", "),
    "  by dir:  " + topDirs.map(([d, n]) => `${d}/ (${n})`).join(", "),
  ];
  const sample = formatDiagnostics(diagnostics.slice(0, 5));
  if (sample) lines.push(sample);
  if (fullText) lines.push(`  full output: ${LAST_CHECK_LOG_REL}`);
  return lines.join("\n");
}

function formatExternalRepoLint(root, runner, cfg) {
  const start = Date.now();
  if (cfg?.lintCmd) {
    const res = spawnSync(cfg.lintCmd, { cwd: root, shell: true, encoding: "utf8" });
    const out = ((res.stdout ?? "") + (res.stderr ?? "")).trim();
    return {
      text: (res.status === 0 ? "PASS" : "FAIL") + `  ${cfg.lintCmd} (${Date.now() - start}ms)` + (out ? "\n" + out : ""),
      failed: res.status !== 0,
    };
  }
  if (!runner?.isVp) return null;
  const pkg = readJson(path.join(root, "package.json")) ?? {};
  const binExt = process.platform === "win32" ? ".cmd" : "";
  const vprBin = path.join(root, "node_modules", ".bin", "vpr" + binExt);
  const useVpr = Boolean(pkg.scripts?.lint) && exists(vprBin);
  const bin = useVpr ? vprBin : runner.bin;
  const args = ["lint"];
  const label = useVpr ? "vpr lint" : "vp lint";
  const useShell = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(bin);
  const lint = spawnSync(bin, args, { cwd: root, encoding: "utf8", shell: useShell });
  const out = ((lint.stdout ?? "") + (lint.stderr ?? "")).trim();
  return {
    text: (lint.status === 0 ? "PASS" : "FAIL") + `  ${label} (${Date.now() - start}ms)` + (out ? "\n" + out : ""),
    failed: lint.status !== 0,
  };
}

export async function runLint(root, options = {}) {
  const parts = [];
  let code = 0;
  const lintConfig = path.join(root, "eslint.config.guardrails.mjs");
  const cfg =
    options?.userConfig !== undefined
      ? (options.userConfig ?? {})
      : ((await loadUserConfig(root)).config ?? {});
  const manifest = readJson(path.join(root, ".guardrails", "manifest.json"));
  const info = detect(root, cfg.stack ?? manifest?.stack ?? null, { uiDir: cfg.uiDir, cppDir: cfg.cppDir });
  info.dirs = mergeUiDirs(info.dirs, cfg);
  const caps = resolveCapabilities(info, cfg);
  const strictReact = cfg.strictReact !== undefined ? Boolean(cfg.strictReact) : Boolean(manifest?.strictReact);
  const strict = Boolean(cfg.strict);
  const explanatoryComments = Boolean(cfg.explanatoryComments);
  const baseline = loadBaseline(root);
  const useStrict = strict || Boolean(baseline?.strict);
  const useChanged =
    options?.changed === true || (options?.changed === undefined && cfg.scope === "changed");
  const changedFiles = useChanged
    ? (Array.isArray(options?.changedFiles)
        ? options.changedFiles
        : collectChangedFiles(root, { base: options?.base ?? cfg?.integrity?.base, staged: Boolean(options?.staged) }))
    : null;
  const effectiveLevel =
    useChanged && cfg.lint?.changedLevel ? cfg.lint.changedLevel : cfg.lint?.level;
  const effectiveRuleOverrides =
    useChanged && cfg.lint?.changedRules
      ? { ...(cfg.lint?.rules ?? {}), ...cfg.lint.changedRules }
      : cfg.lint?.rules;
  const effectiveStrict = effectiveLevel === "strict" || useStrict;
  const changedJsFiles = changedFiles
    ? changedFiles.filter((f) => /\.(?:[cm]?[jt]sx?)$/i.test(f))
    : null;
  const changedCppFiles = changedFiles
    ? changedFiles.filter((f) => /\.(?:c|cc|cpp|cxx|h|hh|hpp|hxx|ipp|inl)$/i.test(f))
    : null;

  if (caps.js && info.stack.kind === "electron" && (cfg.electronLayout || cfg.dirs)) {
    const layoutIssues = validateElectronLayoutPaths(root, cfg.electronLayout ?? cfg.dirs);
    if (layoutIssues.length) {
      parts.push(`FAIL  electron layout — ${layoutIssues.join("; ")}`);
      code = 1;
    }
  }

  const rules = [];
  const hasCustomRules =
    (Array.isArray(cfg.customRules) && cfg.customRules.length > 0) ||
    (Array.isArray(cfg.boundaries) && cfg.boundaries.length > 0);
  if (hasCustomRules) {
    const customRes = runCustomRules(root, {
      customRules: cfg.customRules,
      boundaries: cfg.boundaries,
      ignores: cfg.ignores,
      ...(useChanged ? { files: changedFiles } : {}),
    });
    if (!customRes.skipped) {
      parts.push(customRes.text);
      for (const f of customRes.findings) {
        rules.push({
          ruleId: f.ruleId,
          severity: f.severity === "FAIL" ? "error" : "warn",
          file: f.file,
        });
      }
      if (customRes.exitCode !== 0) code = 1;
    }
  }

  const runner = caps.js && (!useChanged || (changedJsFiles && changedJsFiles.length > 0)) ? findOxlintRunner(root) : null;
  let oxGate = { used: false, reasons: [] };
  if (runner) {
    const requiredRules = buildGuardrailsRules({
      stackKind: info.stack.kind,
      dirs: info.dirs,
      level: effectiveLevel,
      strictReact,
      strict: effectiveStrict,
      explanatoryComments,
      ruleOverrides: effectiveRuleOverrides,
      allowTicketId: Boolean(cfg.allowTicketId),
      plugins: cfg.lint?.plugins,
    });
    oxGate = tryRunOxlintGuardrails(root, requiredRules, runner, useChanged ? { files: changedJsFiles } : {});
  }

  if (!oxGate.used && runner && oxGate.reasons.length) {
    parts.push(`WARN  oxlint parity gate — falling back to eslint (${oxGate.reasons.join("; ")})`);
  }

  if (!oxGate.used && !useChanged && (cfg.lintCmd || runner?.isVp)) {
    const extLint = formatExternalRepoLint(root, runner, cfg);
    if (extLint) {
      parts.push(extLint.text);
      if (extLint.failed) code = 1;
    }
  }

  if (caps.cpp) {
    const cppRes = useChanged && changedCppFiles.length === 0
      ? {
          findings: [],
          fail: 0,
          warn: 0,
          exitCode: 0,
          text: "SKIP  drogon lint (changed) — 0 changed C++ files (try --base <ref> to check committed changes)",
        }
      : runDrogonLint(root, {
          dirs: cfg.dirs,
          multiProduct: cfg.multiProduct,
          ignores: cfg.ignores,
          ...(useChanged ? { files: changedCppFiles } : {}),
          userConfig: cfg,
        });
    parts.push(cppRes.text);
    if (Array.isArray(cppRes.findings)) {
      for (const f of cppRes.findings) {
        rules.push({
          ruleId: f.rule,
          severity: f.severity === "FAIL" ? "error" : "warn",
          file: f.file,
        });
      }
    }
    if (cppRes.exitCode !== 0) code = 1;
  }

  if (caps.cpp && cfg.openwrt !== false) {
    const owRes = useChanged && changedCppFiles.length === 0
      ? { skipped: true, findings: [], fail: 0, warn: 0, exitCode: 0, text: "" }
      : runOpenWrtLint(root, {
          uciWriter: cfg.dirs?.uciWriter,
          ignores: cfg.ignores,
          ...(useChanged ? { files: changedCppFiles } : {}),
        });
    if (!owRes.skipped) {
      parts.push(owRes.text);
      for (const f of owRes.findings) {
        rules.push({
          ruleId: f.rule,
          severity: f.severity === "FAIL" ? "error" : "warn",
          file: f.file,
        });
      }
      if (owRes.exitCode !== 0) code = 1;
    }
  }

  const scanMeta = {
    scope: useChanged ? "changed" : "all",
    ...(useChanged && Array.isArray(changedFiles) ? { scannedFiles: changedFiles.slice(0, 200) } : {}),
  };
  const baselineByRule = baseline
    ? Object.fromEntries(
        Object.values(baseline.files ?? {}).flatMap((rMap) => Object.entries(rMap ?? {})).reduce((acc, [r, c]) => {
          acc.set(r, (acc.get(r) ?? 0) + (Number.isFinite(c) ? Number(c) : 0));
          return acc;
        }, new Map()),
      )
    : undefined;

  if (!caps.js) {
    if (!caps.cpp && !hasCustomRules) {
      parts.push("FAIL  no JS/TS or C++ lint surface detected");
      return { text: parts.join("\n"), exitCode: 1, rules, ...scanMeta };
    }
    return { text: parts.join("\n"), exitCode: code, rules, ...scanMeta };
  }

  let baselined;
  if (oxGate.used) {
    rules.push(...diagnosticsToTelemetryRules(oxGate.diagnostics));
    const failedRaw = oxGate.exitCode !== 0 || oxGate.diagnostics.some((d) => d.severity === "error");
    if (baseline) {
      const current = buildBaselineMapFromDiagnostics(oxGate.diagnostics);
      baselined = current.total;
      const diff = compareAgainstBaseline(baseline, current);
      if (!diff.ok) {
        parts.push(
          `FAIL  guardrails ${oxGate.label} ratchet (${oxGate.durationMs}ms, ${oxGate.numberOfFiles} files) — new violations above baseline`,
        );
        for (const r of diff.regressions) {
          parts.push(`  +${r.delta}  ${r.file}  ${r.rule} (${r.prev} -> ${r.count})`);
        }
        code = 1;
      } else {
        parts.push(
          `PASS  guardrails ${oxGate.label} ratchet (${oxGate.durationMs}ms, ${oxGate.numberOfFiles} files) — ${current.total} legacy violation(s) tracked in ${BASELINE_REL}`,
        );
        if (!useChanged && diff.improved.length) {
          const reduced = diff.improved.reduce((sum, x) => sum + x.delta, 0);
          parts.push(`  improved by -${reduced} violation(s)! Run \`gai baseline\` to lock in progress.`);
        }
      }
    } else {
      parts.push(
        `${failedRaw ? "FAIL" : "PASS"}  guardrails ${oxGate.label} (${oxGate.durationMs}ms, ${oxGate.numberOfFiles} files)`,
      );
      const fullOut = formatDiagnostics(oxGate.diagnostics);
      if (oxGate.diagnostics.length > COMPACT_DIAG_THRESHOLD || fullOut.length > COMPACT_BYTES_THRESHOLD) {
        writeLastCheckLog(root, fullOut);
        parts.push(formatCompactDiagnosticsSummary(oxGate.diagnostics, fullOut));
      } else if (fullOut) {
        parts.push(fullOut);
      }
      if (failedRaw) {
        parts.push("  hint: existing legacy violations? Run `gai baseline` to snapshot them and block only new regressions.");
        code = 1;
      }
    }
    return {
      text: parts.join("\n"),
      exitCode: code,
      rules,
      ...scanMeta,
      ...(typeof baselined === "number" ? { baselined } : {}),
      ...(baselineByRule ? { baselineByRule } : {}),
    };
  }

  if (useChanged && changedJsFiles.length === 0) {
    const skipLabel = findOxlintRunner(root)?.label ?? "eslint";
    parts.push(`SKIP  guardrails ${skipLabel} (changed) — 0 changed JS/TS files (try --base <ref> to check committed changes)`);
    return { text: parts.join("\n"), exitCode: code, rules, ...scanMeta };
  }

  if (!exists(lintConfig)) {
    parts.push("FAIL  eslint.config.guardrails.mjs missing. Run `./node_modules/.bin/gai init` first.");
    return { text: parts.join("\n"), exitCode: 1 };
  }

  const eslintMod = loadEslintModule(root);
  if (!eslintMod?.ESLint) {
    parts.push(`FAIL  eslint not available (neither local nor peer) — guard-ai rules did not run. ${MISSING_ESLINT_HINT}`);
    return { text: parts.join("\n"), exitCode: 1 };
  }
  const { ESLint } = eslintMod;

  const eStart = Date.now();
  let guardrailsConfig;
  try {
    guardrailsConfig = buildEslintConfigObject(
      info,
      strictReact,
      undefined,
      effectiveStrict,
      explanatoryComments,
      cfg.ignores,
      { level: effectiveLevel, ruleOverrides: effectiveRuleOverrides, allowTicketId: Boolean(cfg.allowTicketId), plugins: cfg.lint?.plugins },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    parts.push("FAIL  typescript parser — " + message);
    return { text: parts.join("\n"), exitCode: 1 };
  }
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [{ ignores: guardrailsConfig.ignores }, guardrailsConfig],
  });
  const lintTargets = useChanged ? changedJsFiles : ["."];
  const results = filterUnknownRuleDisableResults(await eslint.lintFiles(lintTargets));
  const diagnostics = normalizeEslintResults(root, results);
  rules.push(...diagnosticsToTelemetryRules(diagnostics));
  const failedRaw = results.some((r) => r.errorCount > 0 || r.fatalErrorCount > 0);

  if (baseline) {
    const current = buildBaselineMap(root, results);
    baselined = current.total;
    const diff = compareAgainstBaseline(baseline, current);
    if (!diff.ok) {
      parts.push("FAIL  guardrails eslint ratchet (" + (Date.now() - eStart) + "ms) — new violations above baseline");
      for (const r of diff.regressions) {
        parts.push(`  +${r.delta}  ${r.file}  ${r.rule} (${r.prev} -> ${r.count})`);
      }
      code = 1;
    } else {
      parts.push(
        `PASS  guardrails eslint ratchet (${Date.now() - eStart}ms) — ${current.total} legacy violation(s) tracked in ${BASELINE_REL}`,
      );
      if (!useChanged && diff.improved.length) {
        const reduced = diff.improved.reduce((sum, x) => sum + x.delta, 0);
        parts.push(`  improved by -${reduced} violation(s)! Run \`gai baseline\` to lock in progress.`);
      }
    }
  } else {
    const formatter = await eslint.loadFormatter("stylish");
    const out = formatter.format(results).trim();
    parts.push((failedRaw ? "FAIL" : "PASS") + "  guardrails eslint (" + (Date.now() - eStart) + "ms)");
    if (diagnostics.length > COMPACT_DIAG_THRESHOLD || out.length > COMPACT_BYTES_THRESHOLD) {
      writeLastCheckLog(root, out);
      parts.push(formatCompactDiagnosticsSummary(diagnostics, out));
    } else if (out) {
      parts.push(out);
    }
    if (failedRaw) {
      parts.push("  hint: existing legacy violations? Run `gai baseline` to snapshot them and block only new regressions.");
      code = 1;
    }
  }

  return {
    text: parts.join("\n"),
    exitCode: code,
    rules,
    ...scanMeta,
    ...(typeof baselined === "number" ? { baselined } : {}),
    ...(baselineByRule ? { baselineByRule } : {}),
  };
}

export async function runBaseline(root, { strict = undefined, json = false, userConfig = undefined } = {}) {
  const cfg =
    userConfig !== undefined
      ? (userConfig ?? {})
      : ((await loadUserConfig(root)).config ?? {});
  const manifest = readJson(path.join(root, ".guardrails", "manifest.json"));
  const info = detect(root, cfg.stack ?? manifest?.stack ?? null, { uiDir: cfg.uiDir, cppDir: cfg.cppDir });
  info.dirs = mergeUiDirs(info.dirs, cfg);
  const strictReact = cfg.strictReact !== undefined ? Boolean(cfg.strictReact) : Boolean(manifest?.strictReact);
  const useStrict = strict !== undefined ? Boolean(strict) : Boolean(cfg.strict);
  const explanatoryComments = Boolean(cfg.explanatoryComments);

  const runner = findOxlintRunner(root);
  if (runner) {
    const requiredRules = buildGuardrailsRules({
      stackKind: info.stack.kind,
      dirs: info.dirs,
      level: cfg.lint?.level,
      strictReact,
      strict: useStrict,
      explanatoryComments,
      ruleOverrides: cfg.lint?.rules,
      allowTicketId: Boolean(cfg.allowTicketId),
      plugins: cfg.lint?.plugins,
    });
    const oxGate = tryRunOxlintGuardrails(root, requiredRules, runner);
    if (oxGate.used) {
      const baseline = { ...buildBaselineMapFromDiagnostics(oxGate.diagnostics), strict: useStrict };
      saveBaseline(root, baseline);
      if (json) {
        return { text: JSON.stringify(baseline, null, 2), baseline, exitCode: 0 };
      }
      const bridgeNote =
        baseline.total > 0
          ? `\nnote: ${runner.label} does not read ${BASELINE_REL} directly. Keep lint.level safe for whole-repo ${runner.label} and put stricter ratchet rules in lint.changedLevel / lint.changedRules (enforced by \`gai check --changed\`).`
          : "";
      return { text: formatBaselineSummary(baseline) + bridgeNote, baseline, exitCode: 0 };
    }
  }

  const eslintMod = loadEslintModule(root);
  if (!eslintMod?.ESLint) {
    return { text: `FAIL  eslint not available. ${MISSING_ESLINT_HINT}`, exitCode: 1 };
  }
  const { ESLint } = eslintMod;

  const guardrailsConfig = buildEslintConfigObject(
    info,
    strictReact,
    undefined,
    useStrict,
    explanatoryComments,
    cfg.ignores,
    { level: cfg.lint?.level, ruleOverrides: cfg.lint?.rules, allowTicketId: Boolean(cfg.allowTicketId), plugins: cfg.lint?.plugins },
  );
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [{ ignores: guardrailsConfig.ignores }, guardrailsConfig],
  });
  const results = filterUnknownRuleDisableResults(await eslint.lintFiles(["."]));
  const baseline = { ...buildBaselineMap(root, results), strict: useStrict };
  saveBaseline(root, baseline);

  if (json) {
    return { text: JSON.stringify(baseline, null, 2), baseline, exitCode: 0 };
  }
  return { text: formatBaselineSummary(baseline), baseline, exitCode: 0 };
}

const TSC_ERR_RE = /^(.+?)(?:\((\d+),(\d+)\)|:(\d+):(\d+))\s*[:-]\s*error\s+(TS\d+):\s*(.+)$/;

function parseTscFindings(root, output) {
  const findings = [];
  for (const rawLine of String(output ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    const m = line.match(TSC_ERR_RE);
    if (!m) continue;
    const rawFile = m[1].replace(/\\/g, "/");
    const rel = path.isAbsolute(rawFile)
      ? path.relative(root, rawFile).replace(/\\/g, "/")
      : rawFile.replace(/^\.\//, "");
    const lineNo = Number(m[2] ?? m[4]);
    findings.push({
      ruleId: `tsc/${m[6]}`,
      severity: "error",
      file: rel,
      ...(Number.isInteger(lineNo) && lineNo > 0 ? { line: lineNo } : {}),
      message: m[7].trim(),
    });
  }
  return findings;
}

export function isTypecheckEnabled(cfg, explicitFlag = undefined) {
  if (typeof explicitFlag === "boolean") return explicitFlag;
  if (cfg?.typecheck === true) return true;
  if (cfg?.typecheck === false) return false;
  if (cfg?.typecheck && typeof cfg.typecheck === "object") {
    if (cfg.typecheck.enabled === false) return false;
    if (cfg.typecheck.enabled === true) return true;
    return Boolean(cfg.typecheck.cmd || cfg.typecheck.tsconfig);
  }
  return false;
}

/** @param {string} root @param {{ cfg?: Record<string, any> }} [options] */
export function runTypecheck(root, { cfg = {} } = {}) {
  const tcCfg = cfg?.typecheck && typeof cfg.typecheck === "object" ? cfg.typecheck : {};
  const start = Date.now();
  let res;
  if (tcCfg.cmd) {
    res = spawnSync(tcCfg.cmd, { cwd: root, shell: true, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  } else {
    const binExt = process.platform === "win32" ? ".cmd" : "";
    const localTsc = path.join(root, "node_modules", ".bin", "tsc" + binExt);
    if (!exists(localTsc)) {
      return {
        text: "FAIL  typecheck — local tsc not found (install typescript or configure typecheck.cmd)",
        exitCode: 1,
        findings: [{ ruleId: "tsc/missing", severity: "error", file: "", message: "local tsc binary not found" }],
      };
    }
    const args = ["--noEmit"];
    if (tcCfg.tsconfig) args.push("-p", tcCfg.tsconfig);
    const useShell = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(localTsc);
    res = spawnSync(localTsc, args, { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, shell: useShell });
  }
  const combined = ((res.stdout ?? "") + "\n" + (res.stderr ?? "")).trim();
  const ms = Date.now() - start;
  if (res.status === 0) {
    return { text: `PASS  typecheck (${ms}ms)`, exitCode: 0, findings: [] };
  }
  const findings = parseTscFindings(root, combined);
  const lines = [`FAIL  typecheck (${ms}ms)${findings.length ? ` — ${findings.length} error(s)` : ""}`];
  if (combined) {
    const preview = combined.split(/\r?\n/).slice(0, 40).join("\n");
    lines.push(preview);
  }
  return { text: lines.join("\n"), exitCode: 1, findings };
}

function extractCommandFileRefs(cmd) {
  if (typeof cmd !== "string" || !cmd.trim()) return [];
  const refs = [];
  for (const m of cmd.matchAll(/(?:"([^"]+)"|'([^']+)'|(\S+))/g)) {
    const raw = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (!raw || raw.startsWith("-") || /^[a-z]+:\/\//i.test(raw)) continue;
    if (!/[\\/]/.test(raw) && !/\.(?:[cm]?[jt]s|sh|py|ya?ml|json)$/i.test(raw)) continue;
    const norm = raw.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
    if (norm && !norm.includes("..")) refs.push(norm);
  }
  return refs;
}

function shouldRunVerifyDoctorCmd(changedFiles, doctorCmd, featuresRel) {
  const files = (Array.isArray(changedFiles) ? changedFiles : []).map((f) =>
    String(f).replace(/\\/g, "/").replace(/^(?:\.\/)+/, ""),
  );
  if (!files.length) return false;
  const normFeatures = featuresRel
    ? String(featuresRel).replace(/\\/g, "/").replace(/^(?:\.\/)+/, "")
    : null;
  const cmdRefs = extractCommandFileRefs(doctorCmd);
  return files.some((file) => {
    if (UI_FILE_RE.test(file)) return true;
    if (normFeatures && file === normFeatures) return true;
    if (file.startsWith("scripts/verify") || /(?:^|\/)verify[^/]*\.[cm]?[jt]s$/i.test(file)) return true;
    return cmdRefs.some((ref) => file === ref || file.startsWith(`${ref}/`));
  });
}

export async function runCheck(root, options = {}) {
  const start = Date.now();
  const parts = [];
  let code = 0;

  const cfg =
    options?.userConfig !== undefined
      ? (options.userConfig ?? {})
      : ((await loadUserConfig(root)).config ?? {});
  const manifest = readJson(path.join(root, ".guardrails", "manifest.json"));
  const info = detect(root, cfg.stack ?? manifest?.stack ?? null, { uiDir: cfg.uiDir, cppDir: cfg.cppDir });
  info.dirs = mergeUiDirs(info.dirs, cfg);
  const caps = resolveCapabilities(info, cfg);

  const skipSet = new Set(
    (Array.isArray(options?.skip) ? options.skip : []).map((s) => String(s).trim().toLowerCase()).filter(Boolean),
  );
  const effectiveBase = options?.base ?? cfg?.integrity?.base;
  const strictCi = Boolean(options?.strictCi ?? cfg?.integrity?.strictCi);

  const useChanged =
    options?.changed === true || (options?.changed === undefined && cfg.scope === "changed");
  const changedForCheck = useChanged
    ? (Array.isArray(options?.changedFiles)
        ? options.changedFiles
        : collectChangedFiles(root, { base: effectiveBase, staged: Boolean(options?.staged) }))
    : null;
  const lintRes = skipSet.has("lint")
    ? { text: "SKIP  lint — skipped via --skip", exitCode: 0, rules: [] }
    : await runLint(root, {
        userConfig: cfg,
        changed: useChanged,
        changedFiles: changedForCheck,
        base: effectiveBase,
        staged: Boolean(options?.staged),
      });
  parts.push(lintRes.text);
  if (lintRes.exitCode !== 0) code = 1;

  let integrityRes = { findings: [], exitCode: 0 };
  if (skipSet.has("integrity")) {
    parts.push("SKIP  integrity — skipped via --skip");
  } else {
    integrityRes = runIntegrity(root, {
      base: effectiveBase,
      staged: Boolean(options?.staged),
      strictCi,
      env: options?.env,
      allowTicketId: Boolean(cfg.allowTicketId),
    });
    parts.push(integrityRes.text);
    if (integrityRes.exitCode !== 0) code = 1;
  }

  const rules = [
    ...(Array.isArray(lintRes.rules) ? lintRes.rules : []),
    ...(Array.isArray(integrityRes.findings)
      ? integrityRes.findings.map((f) => ({
          ruleId: f.kind ?? "integrity",
          severity: f.severity === "FAIL" ? "error" : "warn",
          file: f.file,
        }))
      : []),
  ];

  if (isTypecheckEnabled(cfg, options?.typecheck)) {
    if (skipSet.has("typecheck")) {
      parts.push("SKIP  typecheck — skipped via --skip");
    } else {
      const tcRes = runTypecheck(root, { cfg });
      parts.push(tcRes.text);
      if (Array.isArray(tcRes.findings)) rules.push(...tcRes.findings);
      if (tcRes.exitCode !== 0) code = 1;
    }
  }

  if (caps.cpp && !skipSet.has("lint")) {
    const tidyRes = runClangTidyCheck(root, { cfg });
    parts.push(tidyRes.text);
    if (Array.isArray(tidyRes.findings)) rules.push(...tidyRes.findings);
    if (tidyRes.exitCode !== 0) code = 1;
  }

  if (skipSet.has("docs")) {
    parts.push("SKIP  doc path refs — skipped via --skip");
  } else {
    const stale = findStaleDocPaths(root, featureDocRels(cfg));
    if (stale.length) {
      parts.push("WARN  doc path refs — " + stale.map((s) => `${s.doc} -> ${s.ref}`).join(", "));
    } else {
      parts.push("PASS  doc path refs — all referenced files exist");
    }
  }

  if (caps.cpp && !caps.js && !skipSet.has("docs")) {
    if (!exists(path.join(root, "docs/feature-map.md"))) {
      parts.push("WARN  docs/feature-map.md — missing (re-run gai init to scaffold C++ contract map)");
    } else if (isFeatureMapPlaceholder(root)) {
      const fields = cfg?.openwrt ? "routes, topics, and UCI keys" : "routes and topics";
      parts.push(`WARN  docs/feature-map.md — template placeholders remain (populate ${fields})`);
    } else {
      parts.push("PASS  docs/feature-map.md — populated");
    }
  }

  if (caps.js && skipSet.has("verify")) {
    parts.push("SKIP  verify — skipped via --skip");
  } else if (caps.js) {
    const harness = resolveVerifyHarness(cfg);
    if (harness.features) {
      if (isFeatureRegistryPlaceholder(root, harness.features)) {
        parts.push(`TODO  ${harness.features} — template placeholders remain (next: populate via create-verification-skill)`);
      } else {
        parts.push(`PASS  ${harness.features} — populated`);
      }
    }

    const hasChangedUi = !useChanged || (changedForCheck ?? []).some((f) => UI_FILE_RE.test(f));
    if (skipSet.has("evidence")) {
      parts.push("SKIP  verification evidence — skipped via --skip");
    } else if (!hasChangedUi) {
      parts.push("PASS  verification evidence — no changed UI/render files");
    } else {
      const ev = inspectEvidence(root, cfg, { base: effectiveBase, env: options?.env });
      if (ev.status === "ok" || ev.status === "fresh") {
        parts.push(`PASS  verification evidence — ${ev.detail}`);
      } else if (ev.status === "missing") {
        const nextCmd = resolveVerifyHarness(cfg).screenshotHint;
        parts.push(`TODO  verification evidence — ${ev.detail} (next: run ${nextCmd})`);
      } else {
        parts.push(`FAIL  verification evidence — ${ev.detail}`);
        rules.push({
          ruleId: ev.status === "stale" || ev.status === "missing-image" ? "verify/stale-ui-evidence" : "verify/missing-evidence",
          severity: "error",
          file: ev.latestUi?.rel ?? ev.evidenceDir ?? ".guardrails/evidence/",
        });
        code = 1;
      }
    }

    if (cfg?.verify?.doctorCmd) {
      const hasVerifyTrigger =
        !useChanged ||
        shouldRunVerifyDoctorCmd(changedForCheck ?? [], cfg.verify.doctorCmd, harness.features);
      if (!hasVerifyTrigger) {
        parts.push("PASS  verify doctorCmd — skipped (no changed UI/verify files)");
      } else {
        const vStart = Date.now();
        const v = spawnSync(cfg.verify.doctorCmd, { cwd: root, shell: true, encoding: "utf8" });
        const out = ((v.stdout ?? "") + (v.stderr ?? "")).trim();
        parts.push((v.status === 0 ? "PASS" : "FAIL") + `  verify doctorCmd (${Date.now() - vStart}ms)`);
        if (out) parts.push(out);
        if (v.status !== 0) code = 1;
      }
    } else if (cfg?.verify?.run && cfg.verify.run.includes("{feature}")) {
      parts.push(
        `WARN  verify — verify.run ('${cfg.verify.run}') requires {feature}; set verify.doctorCmd for automated health checks`,
      );
    } else {
      const verify = path.join(root, "scripts", "verify.mjs");
      if (!exists(verify)) {
        parts.push("FAIL  scripts/verify.mjs missing");
        code = 1;
      } else {
        const vStart = Date.now();
        const v = spawnSync(process.execPath, [verify, "--doctor"], { cwd: root, encoding: "utf8" });
        const out = ((v.stdout ?? "") + (v.stderr ?? "")).trim();
        parts.push((v.status === 0 ? "PASS" : "FAIL") + "  verify --doctor (" + (Date.now() - vStart) + "ms)");
        if (out) parts.push(out);
        if (v.status !== 0) code = 1;
      }
    }
  }

  parts.push(`check: ${code ? "FAIL" : "PASS"} (${Date.now() - start}ms)`);
  return {
    text: parts.join("\n"),
    exitCode: code,
    rules,
    scope: useChanged ? "changed" : "all",
    ...(useChanged && Array.isArray(changedForCheck) ? { scannedFiles: changedForCheck.slice(0, 200) } : {}),
    ...(typeof lintRes.baselined === "number" ? { baselined: lintRes.baselined } : {}),
    ...(lintRes.baselineByRule ? { baselineByRule: lintRes.baselineByRule } : {}),
  };
}
