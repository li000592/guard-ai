import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { detect, exists, findGitRoot, mergeUiDirs, readJson, realPath, resolveCapabilities, resolveKind } from "./detect.mjs";
import { findConfigFile, loadUserConfig, readConfigSync, resolveCopilotSkillsDir } from "./config.mjs";
import { SKILL_IDS } from "./prompts.mjs";
import { resolveVerifyHarness } from "./verify-harness.mjs";
import { BASELINE_REL, loadBaseline } from "./baseline.mjs";
import { validateElectronLayoutPaths } from "./oxlint-gate.mjs";
import {
  filterUnknownRuleDisableResults,
  formatCompactDiagnosticsSummary,
  isTypecheckEnabled,
  isUnknownRuleDisableMessage,
  probeOxlintParity,
  runBaseline,
  runLint,
  runTypecheck,
} from "./lint-gate.mjs";
import { ELECTRON_DOMAINS, ELECTRON_TOOL_ADAPTERS, hasToolScopedElectronInstructions } from "./electron-instructions.mjs";
import { detectCiBaseRef, runIntegrity } from "./integrity.mjs";
import { integrityFindingsToRules } from "./diagnostics.mjs";
import { isBurnInEnabled } from "./telemetry.mjs";
import { MAX_LEARNED_BULLETS, countLearnedBullets } from "./learn.mjs";
import { collectChangedFiles, findGitExcludePath, getSubprojectPrefix, localExcludeMarkers } from "./git-workspace.mjs";

export {
  filterUnknownRuleDisableResults,
  formatCompactDiagnosticsSummary,
  isTypecheckEnabled,
  isUnknownRuleDisableMessage,
  runBaseline,
  runLint,
  runTypecheck,
};

const CLI_VERSION =
  JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"), "utf8"))
    .version ?? "0.0.0";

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

function agentDocRels(root, cfg) {
  const rels = new Set(featureDocRels(cfg));
  for (const extra of ["CLAUDE.md", ".github/copilot-instructions.md", ".guardrails/principles.md"]) {
    if (exists(path.join(root, extra))) rels.add(extra);
  }
  const cursorRulesDir = path.join(root, ".cursor", "rules");
  if (exists(cursorRulesDir)) {
    try {
      const ruleFiles = fs
        .readdirSync(cursorRulesDir)
        .filter((name) => name.endsWith(".mdc"))
        .sort();
      for (const name of ruleFiles) {
        rels.add(`.cursor/rules/${name}`);
      }
    } catch {
      // Ignore unreadable rules directory
    }
  }
  return [...rels];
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

const KNOWN_EXT_RE =
  /\.(?:mjs|cjs|js|jsx|ts|tsx|mts|cts|json|md|mdc|yml|yaml|toml|rs|css|html|sh|bash|zsh|jsonl|conf|cpp|cc|cxx|c|h|hpp|py|go|cmake|bat|cmd|ps1|txt)$/;
const SCRIPT_EXT_RE = /\.(?:mjs|cjs|js|ts|mts|cts|sh|bash|zsh|py|ps1|bat|cmd)$/;
const THIRD_PARTY_HEADER_PREFIXES = new Set([
  "gtest",
  "gmock",
  "drogon",
  "trantor",
  "boost",
  "openssl",
  "sys",
  "arpa",
  "netinet",
  "linux",
  "nlohmann",
  "spdlog",
  "fmt",
  "std",
]);
const TEMPLATE_DIR_SKIP = new Set([
  "components/ui/",
  "src/generated/",
  "tests/unit/",
  "dist/",
  "build/",
  "target/",
  "node_modules/",
]);
const DOT_CONFIG_DIR_PREFIX_RE = /^\.(?:cursor|claude|agents|github|guardrails)\//;
const SCRIPT_RUNNERS = new Set(["node", "tsx", "bun", "bash", "sh", "zsh", "python", "python3", "pwsh", "powershell"]);
const INLINE_CODE_FLAGS = new Set(["-e", "-p", "-c", "--eval", "--print", "-m", "-command"]);

function hasPlaceholderChars(token) {
  return /[*?<>{}$]|:\//.test(token);
}

function isAbsoluteRef(token) {
  return token.startsWith("/") || /^[A-Za-z]:[\\/]/.test(token);
}

export function findStaleDocPaths(root, docRels = ["AGENTS.md", "docs/feature-map.md"]) {
  const stale = [];
  for (const rel of docRels) {
    const abs = path.join(root, rel);
    if (!exists(abs)) continue;
    const text = fs.readFileSync(abs, "utf8");
    const seen = new Set();
    for (const m of text.matchAll(/`([^`\n]+)`/g)) {
      const raw = m[1].trim();
      const hadDotSlash = raw.startsWith("./");
      const token = raw.replace(/^\.\//, "").replace(/\\/g, "/");
      if (
        !token ||
        seen.has(token) ||
        token.includes(" ") ||
        hasPlaceholderChars(token) ||
        isAbsoluteRef(token) ||
        token.startsWith("-") ||
        token.startsWith("dist/") ||
        token.endsWith("log.jsonl") ||
        token.endsWith("compile_commands.json")
      ) {
        continue;
      }

      if (token.endsWith("/")) {
        if (TEMPLATE_DIR_SKIP.has(token)) continue;
        const segments = token.split("/").filter(Boolean);
        if (!segments.length) continue;
        const isCheckableDir =
          hadDotSlash || DOT_CONFIG_DIR_PREFIX_RE.test(token) || segments.length >= 2;
        if (!isCheckableDir) continue;
        seen.add(token);
        if (!exists(path.join(root, token))) {
          stale.push({ doc: rel, ref: token });
        }
        continue;
      }

      if (!token.includes("/") && token.startsWith(".")) continue;
      if (!KNOWN_EXT_RE.test(token)) continue;
      if (/\.(?:h|hpp)$/.test(token) && token.includes("/")) {
        const firstSeg = token.split("/")[0];
        if (THIRD_PARTY_HEADER_PREFIXES.has(firstSeg)) continue;
      }
      seen.add(token);
      if (!exists(path.join(root, token))) {
        stale.push({ doc: rel, ref: token });
      }
    }
  }
  return stale;
}

function splitShellChain(cmd) {
  const segments = [];
  let cur = "";
  let quote = null;
  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i];
    if (quote) {
      cur += ch;
      if (ch === "\\" && quote === '"' && i + 1 < cmd.length) {
        cur += cmd[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ";" || (ch === "&" && cmd[i + 1] === "&") || (ch === "|" && cmd[i + 1] === "|")) {
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
      if (ch !== ";") i += 1;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

function tokenizeShellSegment(seg) {
  const tokens = [];
  let cur = "";
  let quote = null;
  let hasToken = false;
  for (let i = 0; i < seg.length; i += 1) {
    const ch = seg[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < seg.length) {
        cur += seg[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(cur);
        cur = "";
        hasToken = false;
      }
      continue;
    }
    cur += ch;
    hasToken = true;
  }
  if (hasToken) tokens.push(cur);
  return tokens;
}

function stripRunnerExt(token) {
  const base = path.basename(token).toLowerCase();
  return base.replace(/\.(?:exe|cmd|bat)$/, "");
}

function isLocalScriptCandidate(token) {
  if (!token || token.startsWith("-") || token.includes("=")) return false;
  if (hasPlaceholderChars(token) || isAbsoluteRef(token)) return false;
  return SCRIPT_EXT_RE.test(token.replace(/\\/g, "/"));
}

export function findStaleCommandRefs(cmd, root, uiDir = ".") {
  if (typeof cmd !== "string" || !cmd.trim()) return [];
  const stale = [];
  const seen = new Set();
  const pushStale = (item) => {
    const key = `${item.kind}:${item.ref}`;
    if (seen.has(key)) return;
    seen.add(key);
    stale.push(item);
  };

  let cwd = root;
  let cwdUnknown = false;
  for (const segment of splitShellChain(cmd)) {
    const tokens = tokenizeShellSegment(segment);
    if (!tokens.length) continue;

    let idx = 0;
    while (idx < tokens.length && (tokens[idx] === "env" || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]))) {
      idx += 1;
    }
    if (idx >= tokens.length) continue;

    const head = tokens[idx];
    if (head === "cd") {
      const target = tokens[idx + 1];
      if (!target || hasPlaceholderChars(target) || target === "-") {
        cwdUnknown = true;
      } else {
        const nextCwd = path.resolve(cwd, target);
        if (exists(nextCwd)) {
          cwd = nextCwd;
          cwdUnknown = false;
        } else {
          cwdUnknown = true;
        }
      }
      continue;
    }

    if (cwdUnknown) continue;

    const candidateDirs = [cwd];
    if (cwd === root && uiDir && uiDir !== ".") {
      const uiAbs = path.resolve(root, uiDir);
      if (exists(uiAbs)) candidateDirs.push(uiAbs);
    }

    const headName = stripRunnerExt(head);
    if (["npm", "pnpm", "yarn", "bun"].includes(headName) && tokens[idx + 1] === "run") {
      let scriptIdx = idx + 2;
      while (scriptIdx < tokens.length && tokens[scriptIdx].startsWith("-")) {
        scriptIdx += 1;
      }
      const scriptName = tokens[scriptIdx];
      if (
        scriptName &&
        !hasPlaceholderChars(scriptName) &&
        !scriptName.includes("=") &&
        !isAbsoluteRef(scriptName) &&
        !SCRIPT_EXT_RE.test(scriptName)
      ) {
        const pkgs = candidateDirs
          .map((d) => path.join(d, "package.json"))
          .filter((p) => exists(p))
          .map((p) => readJson(p))
          .filter(Boolean);
        if (pkgs.length > 0 && !pkgs.some((pkg) => typeof pkg?.scripts?.[scriptName] === "string")) {
          pushStale({
            kind: "missing-script",
            ref: `${headName} run ${scriptName}`,
            detail: `script '${scriptName}' not found in package.json`,
          });
        }
      }
      if (headName !== "bun" || !scriptName || !SCRIPT_EXT_RE.test(scriptName)) {
        continue;
      }
    }

    if (SCRIPT_RUNNERS.has(headName) || (headName === "deno" && tokens[idx + 1] === "run")) {
      let argIdx = headName === "deno" ? idx + 2 : idx + 1;
      if (headName === "bun" && tokens[argIdx] === "run") argIdx += 1;
      let inlineMode = false;
      while (argIdx < tokens.length && tokens[argIdx].startsWith("-")) {
        const flag = tokens[argIdx];
        if (INLINE_CODE_FLAGS.has(flag.toLowerCase())) {
          inlineMode = true;
          break;
        }
        argIdx += 1;
      }
      if (inlineMode) continue;
      const scriptArg = tokens[argIdx];
      if (isLocalScriptCandidate(scriptArg)) {
        const normalized = scriptArg.replace(/\\/g, "/");
        if (!candidateDirs.some((d) => exists(path.resolve(d, normalized)))) {
          pushStale({
            kind: "missing-file",
            ref: normalized,
            detail: `script file '${normalized}' not found`,
          });
        }
      }
      continue;
    }

    if (head.startsWith("./") && isLocalScriptCandidate(head)) {
      const normalized = head.replace(/\\/g, "/");
      if (!candidateDirs.some((d) => exists(path.resolve(d, normalized)))) {
        pushStale({
          kind: "missing-file",
          ref: normalized,
          detail: `script file '${normalized}' not found`,
        });
      }
    }
  }
  return stale;
}

export function findStaleDocCommands(root, docRels = ["AGENTS.md", "docs/feature-map.md"], uiDir = ".") {
  const stale = [];
  for (const rel of docRels) {
    const abs = path.join(root, rel);
    if (!exists(abs)) continue;
    const text = fs.readFileSync(abs, "utf8");
    const seen = new Set();
    for (const m of text.matchAll(/`([^`\n]+)`/g)) {
      const snippet = m[1].trim();
      if (!snippet || snippet.startsWith("#") || snippet.includes("...")) continue;
      if (/[<>]/.test(snippet)) continue;
      const refs = findStaleCommandRefs(snippet, root, uiDir);
      for (const item of refs) {
        const key = `${item.kind}:${item.ref}`;
        if (seen.has(key)) continue;
        seen.add(key);
        stale.push({ doc: rel, ...item });
      }
    }
  }
  return stale;
}

function checkVerifyCommandRefs(root, cfg, info, add) {
  const verify = cfg?.verify && typeof cfg.verify === "object" ? cfg.verify : {};
  const entries = [
    { key: "cmd", value: verify.cmd, label: "verify cmd", failStatus: "WARN", alwaysShowPass: false },
    { key: "doctorCmd", value: verify.doctorCmd, label: "verify doctorCmd", failStatus: "FAIL", alwaysShowPass: true },
    { key: "screenshotCmd", value: verify.screenshotCmd, label: "verify screenshotCmd", failStatus: "FAIL", alwaysShowPass: false },
    { key: "fuzzCmd", value: verify.fuzzCmd, label: "verify fuzzCmd", failStatus: "FAIL", alwaysShowPass: true },
    { key: "perfCmd", value: verify.perfCmd, label: "verify perfCmd", failStatus: "FAIL", alwaysShowPass: true },
    { key: "formalCmd", value: verify.formalCmd, label: "verify formalCmd", failStatus: "FAIL", alwaysShowPass: true },
    { key: "testCmd", value: verify.testCmd, label: "verify testCmd", failStatus: "FAIL", alwaysShowPass: false },
  ];
  for (const entry of entries) {
    if (typeof entry.value !== "string" || !entry.value.trim()) continue;
    const cmd = entry.value.trim();
    const stale = findStaleCommandRefs(cmd, root, info?.uiDir ?? ".");
    if (stale.length) {
      add(entry.failStatus, entry.label, `${cmd} (${stale.map((s) => s.detail).join("; ")})`);
    } else if (entry.alwaysShowPass) {
      add("PASS", entry.label, cmd);
    }
  }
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
    const learnedCount = countLearnedBullets(fs.readFileSync(agentsPath, "utf8"));
    if (learnedCount > MAX_LEARNED_BULLETS) {
      add(
        "WARN",
        "AGENTS.md learned",
        `${learnedCount}/${MAX_LEARNED_BULLETS} bullets in guard-ai:learned block — promote recurring items to customRules/tests and prune prose`,
      );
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
      const oxProbe = probeOxlintParity(root, {
        info,
        cfg,
        strictReact: Boolean(cfg.strictReact ?? manifest?.strictReact),
        strict: Boolean(cfg.strict),
        explanatoryComments: Boolean(cfg.explanatoryComments),
      });
      if (oxProbe.used && oxProbe.runner) {
        add("PASS", "ESLint config", `optional (${oxProbe.runner.label} parity gate active)`);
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
    if (!harness.doctorCmd) {
      const hasVerify = exists(path.join(root, "scripts/verify.mjs"));
      add(hasVerify ? "PASS" : "FAIL", "scripts/verify.mjs", hasVerify ? "present" : "missing");
    }
    checkVerifyCommandRefs(root, cfg, info, add);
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

  const docRels = agentDocRels(root, cfg);
  const stale = findStaleDocPaths(root, docRels);
  if (stale.length) {
    add("WARN", "doc path refs", stale.map((s) => `${s.doc} -> ${s.ref}`).join(", "));
  } else {
    add("PASS", "doc path refs", "all referenced files exist");
  }
  const staleCmds = findStaleDocCommands(root, docRels, info.uiDir);
  if (staleCmds.length) {
    add("WARN", "doc command refs", staleCmds.map((s) => `${s.doc} -> ${s.ref}`).join(", "));
  } else {
    add("PASS", "doc command refs", "all referenced scripts exist");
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
  /** @type {{ text: string, exitCode: number, rules: any[], baselined?: number, baselineByRule?: Record<string, Record<string, number>> }} */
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
    ...integrityFindingsToRules(integrityRes.findings),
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
    const docRels = agentDocRels(root, cfg);
    const stale = findStaleDocPaths(root, docRels);
    if (stale.length) {
      parts.push("WARN  doc path refs — " + stale.map((s) => `${s.doc} -> ${s.ref}`).join(", "));
    } else {
      parts.push("PASS  doc path refs — all referenced files exist");
    }
    const staleCmds = findStaleDocCommands(root, docRels, info.uiDir);
    if (staleCmds.length) {
      parts.push("WARN  doc command refs — " + staleCmds.map((s) => `${s.doc} -> ${s.ref}`).join(", "));
    } else {
      parts.push("PASS  doc command refs — all referenced scripts exist");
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

  if (!skipSet.has("verify") && typeof cfg?.verify?.formalCmd === "string" && cfg.verify.formalCmd.trim()) {
    const fCmd = cfg.verify.formalCmd.trim();
    const fStart = Date.now();
    const fRes = spawnSync(fCmd, { cwd: root, shell: true, encoding: "utf8" });
    const fOut = ((fRes.stdout ?? "") + (fRes.stderr ?? "")).trim();
    parts.push((fRes.status === 0 ? "PASS" : "FAIL") + `  verify formalCmd (${Date.now() - fStart}ms)`);
    if (fOut) parts.push(fOut);
    if (fRes.status !== 0) {
      code = 1;
      rules.push({
        ruleId: "check/verify-formal-cmd",
        severity: "error",
        file: "",
        message: fOut || `verify.formalCmd exited with status ${fRes.status}`,
      });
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
