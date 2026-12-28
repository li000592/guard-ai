import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { detect, exists, readJson, resolveCapabilities, resolveKind } from "./detect.mjs";
import { findConfigFile, readConfigSync } from "./config.mjs";
import { buildEslintConfigObject } from "./eslint-config.mjs";
import {
  BASELINE_REL,
  buildBaselineMap,
  compareAgainstBaseline,
  formatBaselineSummary,
  loadBaseline,
  saveBaseline,
} from "./baseline.mjs";
import { runIntegrity } from "./integrity.mjs";
import { runDrogonLint } from "./drogon-lint.mjs";
import { runOpenWrtLint } from "./openwrt-lint.mjs";
import { isBurnInEnabled } from "./telemetry.mjs";

const require = createRequire(import.meta.url);

export function isFeatureMapPlaceholder(root) {
  const abs = path.join(root, "docs", "feature-map.md");
  if (!exists(abs)) return true;
  const text = fs.readFileSync(abs, "utf8");
  return /_\(fill in|_\(\.\.\.\)_/.test(text);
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

export function hasRealEvidence(root) {
  const dir = path.join(root, ".guardrails", "evidence");
  if (!exists(dir)) return false;
  const entries = fs.readdirSync(dir).filter((name) => !name.startsWith("."));
  if (!entries.length) return false;
  return entries.some((name) => {
    const abs = path.join(dir, name);
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile()) return false;
      return isValidEvidenceFile(abs, name, stat.size);
    } catch {
      return false;
    }
  });
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp)$/i;
const UI_FILE_RE = /\.(?:tsx|jsx|vue|svelte|css|scss|sass|less|html)$/i;
const UI_IGNORE_RE = /(?:^|\/)(?:__tests__|tests?|e2e|dist|build|node_modules|\.guardrails)\/|\.(?:test|spec|stories)\./i;
const CPP_SRC_RE = /\.(?:c|cc|cpp|cxx)$/i;
const CPP_IGNORE_SCAN_DIRS = new Set(["node_modules", ".git", "target", "third_party", "vendor", "dist"]);

function listGitChangedFiles(root) {
  const gitCheck = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], {
    cwd: root,
    encoding: "utf8",
  });
  if (gitCheck.status !== 0) return [];
  const res = spawnSync("git", ["status", "--porcelain", "-z", "--untracked-files=all"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.status !== 0 || !res.stdout) return [];
  const tokens = res.stdout.split("\0").filter(Boolean);
  const out = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const rel = entry.slice(3).split("\\").join("/");
    if (xy.includes("R") || xy.includes("C")) i += 1;
    if (xy[0] === "D" || xy[1] === "D") continue;
    out.push(rel);
  }
  return out;
}

export function findChangedUiFiles(root) {
  const out = [];
  for (const rel of listGitChangedFiles(root)) {
    if (!UI_FILE_RE.test(rel) || UI_IGNORE_RE.test(rel)) continue;
    const abs = path.join(root, rel);
    try {
      const stat = fs.statSync(abs);
      if (stat.isFile()) out.push({ rel, mtimeMs: stat.mtimeMs });
    } catch {
      continue;
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

export function inspectEvidence(root, cfg = {}) {
  const dir = path.join(root, ".guardrails", "evidence");
  let hasAny = false;
  let latestAny = null;
  let latestImage = null;

  if (exists(dir)) {
    for (const name of fs.readdirSync(dir).filter((n) => !n.startsWith("."))) {
      const abs = path.join(dir, name);
      try {
        const stat = fs.statSync(abs);
        if (!stat.isFile() || !isValidEvidenceFile(abs, name, stat.size)) continue;
        hasAny = true;
        const item = { name, abs, mtimeMs: stat.mtimeMs };
        if (!latestAny || item.mtimeMs > latestAny.mtimeMs) latestAny = item;
        if (IMAGE_EXT_RE.test(name) && (!latestImage || item.mtimeMs > latestImage.mtimeMs)) {
          latestImage = item;
        }
      } catch {
        continue;
      }
    }
  }

  if (!hasAny) {
    return {
      status: "missing",
      hasAny: false,
      changedUiFiles: [],
      detail: "no valid artifact recorded in .guardrails/evidence/ (run `node scripts/verify.mjs --screenshot` or Playwright)",
    };
  }

  if (cfg?.verify?.screenshot !== false) {
    const changedUiFiles = findChangedUiFiles(root);
    if (changedUiFiles.length > 0) {
      const latestUi = changedUiFiles.reduce((a, b) => (b.mtimeMs > a.mtimeMs ? b : a));
      if (!latestImage) {
        return {
          status: "missing-image",
          hasAny: true,
          changedUiFiles,
          latestUi,
          detail: `no image screenshot found for modified UI file ${latestUi.rel} — run \`node scripts/verify.mjs --screenshot\` or Playwright`,
        };
      }
      if (latestImage.mtimeMs < latestUi.mtimeMs) {
        return {
          status: "stale",
          hasAny: true,
          changedUiFiles,
          latestUi,
          latestImage,
          detail: `stale screenshot (${latestImage.name} is older than modified UI file ${latestUi.rel}) — run \`node scripts/verify.mjs --screenshot\` or Playwright after UI edits`,
        };
      }
      return {
        status: "fresh",
        hasAny: true,
        changedUiFiles,
        latestUi,
        latestImage,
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
    detail: "real artifact found in .guardrails/evidence/",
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
  for (const rel of listGitChangedFiles(root)) {
    if (!CPP_SRC_RE.test(rel)) continue;
    if (/(?:^|\/)(?:build|target|vendor|models|views|third_party|node_modules|cmake-build-[^/]+)\//.test(rel)) continue;
    const abs = path.join(root, rel);
    if (exists(abs)) out.push(abs);
  }
  return [...new Set(out)].sort();
}

export function runClangTidyCheck(root, { cfg = {}, clangTidyBin = "clang-tidy", files = null } = {}) {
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
  const ver = spawnSync(clangTidyBin, ["--version"], { encoding: "utf8" });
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
        token.endsWith("compile_commands.json")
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

export function runDoctor(root, userConfig = undefined) {
  const manifest = readJson(path.join(root, ".guardrails", "manifest.json"));
  const cfgFile = findConfigFile(root);
  const cfg = userConfig ?? readConfigSync(root).config ?? {};
  const info = detect(root, cfg.stack ?? manifest?.stack ?? null);
  const rows = [];
  const add = (status, label, detail) => rows.push({ status, label, detail });

  if (cfgFile) add("PASS", "config", cfgFile);
  else add("WARN", "config", "guard.config.mjs not found (using manifest/defaults)");

  if (has(root, "AGENTS.md", "ui-guardrails:start")) add("PASS", "AGENTS.md", "hard rules present");
  else if (exists(path.join(root, "AGENTS.md"))) add("FAIL", "AGENTS.md", "missing ui-guardrails block");
  else add("FAIL", "AGENTS.md", "missing");

  if (exists(path.join(root, ".guardrails/BACKGROUND.md"))) add("PASS", "BACKGROUND.md", ".guardrails/BACKGROUND.md");
  else add("FAIL", "BACKGROUND.md", "missing");

  const tools = cfg.tools ?? manifest?.tools ?? ["antigravity", "cursor", "claude", "copilot"];
  const skillIds = ["no-prose", "no-comments", "create-verification-skill", "shift-left", "intent-compete", "statechart"];
  if (tools.includes("antigravity")) {
    const missing = skillIds.filter((id) => !exists(path.join(root, ".agents/skills", id, "SKILL.md")));
    add(missing.length ? "FAIL" : "PASS", "Antigravity skills", missing.length ? "missing " + missing.join(", ") : "6 workflows");
  }
  if (tools.includes("cursor")) {
    const missing = skillIds.filter((id) => !exists(path.join(root, ".cursor/skills", id, "SKILL.md")));
    add(missing.length ? "FAIL" : "PASS", "Cursor skills", missing.length ? "missing " + missing.join(", ") : "6 workflows");
  }
  if (tools.includes("claude")) {
    const missing = skillIds.filter((id) => !exists(path.join(root, ".claude/commands", id + ".md")));
    add(missing.length ? "FAIL" : "PASS", "Claude commands", missing.length ? "missing " + missing.join(", ") : "6 workflows");
  }
  if (tools.includes("copilot")) {
    const missing = skillIds.filter((id) => !exists(path.join(root, ".github/prompts", id + ".prompt.md")));
    add(missing.length ? "FAIL" : "PASS", "Copilot prompts", missing.length ? "missing " + missing.join(", ") : "6 workflows");
  }

  const caps = resolveCapabilities(info, cfg);
  const kind = resolveKind(caps, cfg);
  if (caps.js) {
    add("PASS", "ESLint plugin", "guard-ai/eslint-plugin");
    const eslintCfgPath = path.join(root, "eslint.config.guardrails.mjs");
    if (!exists(eslintCfgPath)) {
      add("FAIL", "ESLint config", "eslint.config.guardrails.mjs missing");
    } else if (!fs.readFileSync(eslintCfgPath, "utf8").includes("guard-ai/eslint-plugin")) {
      add("FAIL", "ESLint config", "eslint.config.guardrails.mjs must import guard-ai/eslint-plugin — re-run gai init");
    } else {
      add("PASS", "ESLint config", "eslint.config.guardrails.mjs");
    }
    const hasVerify = exists(path.join(root, "scripts/verify.mjs"));
    add(hasVerify ? "PASS" : "FAIL", "scripts/verify.mjs", hasVerify ? "present" : "missing");
    if (!exists(path.join(root, "docs/feature-map.md"))) {
      add("FAIL", "docs/feature-map.md", "missing");
    } else if (isFeatureMapPlaceholder(root)) {
      add("WARN", "docs/feature-map.md", "template placeholders remain — populate via create-verification-skill");
    } else {
      add("PASS", "docs/feature-map.md", "populated");
    }

    const ev = inspectEvidence(root, cfg);
    if (ev.status === "ok" || ev.status === "fresh") {
      add("PASS", "verification evidence", ev.status === "fresh" ? ev.detail : ".guardrails/evidence/ has recorded artifacts");
    } else if (ev.status === "missing") {
      add("WARN", "verification evidence", "none recorded yet — run scripts/verify.mjs --screenshot or E2E and save real evidence");
    } else {
      add("WARN", "verification evidence", ev.detail);
    }

    const pkgDeps = { ...(info.pkg?.dependencies ?? {}), ...(info.pkg?.devDependencies ?? {}) };
    const hasLocalGai =
      Boolean(pkgDeps["guard-ai"]) ||
      exists(path.join(root, "node_modules", ".bin", process.platform === "win32" ? "gai.cmd" : "gai"));
    if (hasLocalGai) {
      add("PASS", "guard-ai dependency", pkgDeps["guard-ai"] ? `guard-ai ${pkgDeps["guard-ai"]}` : "node_modules/.bin/gai present");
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
      if (!scripts[name]) add("FAIL", "script " + name, "missing");
      else if (name === "guardrails:lint" && legacyLint.has(scripts[name])) {
        add("FAIL", "script " + name, `${scripts[name]} is stale — re-run gai init to upgrade to gai lint`);
      } else if (name === "guardrails:check" && scripts[name] === legacyCheck) {
        add("FAIL", "script " + name, `${scripts[name]} is stale — re-run gai init to upgrade to gai check`);
      } else add("PASS", "script " + name, scripts[name]);
    }
  }

  if (caps.cpp) {
    add(exists(path.join(root, ".clang-tidy")) ? "PASS" : "WARN", "clang-tidy config", exists(path.join(root, ".clang-tidy")) ? ".clang-tidy" : "missing — re-run gai init");
    add(exists(path.join(root, ".clang-format")) ? "PASS" : "WARN", "clang-format config", exists(path.join(root, ".clang-format")) ? ".clang-format" : "missing — re-run gai init");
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
        has(root, "AGENTS.md", "guard-ai:drogon-cpp-rules:start") ? "AGENTS.md" : "missing guard-ai:drogon-cpp-rules block — re-run gai init",
      );
    }
  }

  const workflowsDir = path.join(root, ".github", "workflows");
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
      if (!pinned) add("FAIL", "CI guardrails check", "no workflow runs a pinned local gai check");
      else add("PASS", "CI guardrails check", "pinned local gai check");
    } else {
      const hasCppCi = /\bgai\s+(?:check|lint)\b/.test(workflowText);
      if (!hasCppCi) add("WARN", "CI guardrails check", "no workflow runs gai check or gai lint");
      else add("PASS", "CI guardrails check", "runs gai check/lint");
    }
  }

  const stale = findStaleDocPaths(root);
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

export async function runLint(root) {
  const parts = [];
  let code = 0;
  const pkg = readJson(path.join(root, "package.json")) ?? {};
  const lintScript = pkg.scripts?.["guardrails:lint"] ?? "";
  const lintConfig = path.join(root, "eslint.config.guardrails.mjs");
  const binExt = process.platform === "win32" ? ".cmd" : "";
  const vpBin = path.join(root, "node_modules", ".bin", "vp" + binExt);

  if ((lintScript.includes("vp lint") || exists(vpBin)) && exists(vpBin)) {
    const vpStart = Date.now();
    const lint = spawnSync(vpBin, ["lint"], { cwd: root, encoding: "utf8" });
    const out = ((lint.stdout ?? "") + (lint.stderr ?? "")).trim();
    parts.push((lint.status === 0 ? "PASS" : "FAIL") + "  vp lint (" + (Date.now() - vpStart) + "ms)");
    if (out) parts.push(out);
    if (lint.status !== 0) code = 1;
  }

  const loaded = readConfigSync(root);
  const cfg = loaded.config ?? {};
  const manifest = readJson(path.join(root, ".guardrails", "manifest.json"));
  const info = detect(root, cfg.stack ?? manifest?.stack ?? null);
  if (cfg.dirs && typeof cfg.dirs === "object") info.dirs = { ...info.dirs, ...cfg.dirs };
  const caps = resolveCapabilities(info, cfg);
  const strictReact = cfg.strictReact !== undefined ? Boolean(cfg.strictReact) : Boolean(manifest?.strictReact);
  const strict = Boolean(cfg.strict);
  const explanatoryComments = Boolean(cfg.explanatoryComments);

  const rules = [];
  if (caps.cpp) {
    const cppRes = runDrogonLint(root, { dirs: cfg.dirs, multiProduct: cfg.multiProduct });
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
    const owRes = runOpenWrtLint(root, { uciWriter: cfg.dirs?.uciWriter });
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

  if (!caps.js) {
    if (!caps.cpp) {
      parts.push("FAIL  no JS/TS or C++ lint surface detected");
      return { text: parts.join("\n"), exitCode: 1, rules };
    }
    return { text: parts.join("\n"), exitCode: code, rules };
  }

  if (!exists(lintConfig)) {
    parts.push("FAIL  eslint.config.guardrails.mjs missing. Run `./node_modules/.bin/gai init` first.");
    return { text: parts.join("\n"), exitCode: 1 };
  }

  let ESLint;
  try {
    ({ ESLint } = require("eslint"));
  } catch {
    parts.push("FAIL  eslint not available (neither local nor bundled) — guard-ai rules did not run");
    return { text: parts.join("\n"), exitCode: 1 };
  }

  const eStart = Date.now();
  const baseline = loadBaseline(root);
  const useStrict = strict || Boolean(baseline?.strict);
  let guardrailsConfig;
  try {
    guardrailsConfig = buildEslintConfigObject(info, strictReact, undefined, useStrict, explanatoryComments);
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
  const results = await eslint.lintFiles(["."]);
  for (const r of results) {
    for (const m of r.messages ?? []) {
      rules.push({
        ruleId: m.ruleId ?? (m.fatal ? "parse-error" : "eslint"),
        severity: m.severity === 2 || m.fatal ? "error" : "warn",
        file: r.filePath,
      });
    }
  }
  const failedRaw = results.some((r) => r.errorCount > 0 || r.fatalErrorCount > 0);

  if (baseline) {
    const current = buildBaselineMap(root, results);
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
      if (diff.improved.length) {
        const reduced = diff.improved.reduce((sum, x) => sum + x.delta, 0);
        parts.push(`  improved by -${reduced} violation(s)! Run \`gai baseline\` to lock in progress.`);
      }
    }
  } else {
    const formatter = await eslint.loadFormatter("stylish");
    const out = formatter.format(results).trim();
    parts.push((failedRaw ? "FAIL" : "PASS") + "  guardrails eslint (" + (Date.now() - eStart) + "ms)");
    if (out) parts.push(out);
    if (failedRaw) code = 1;
  }

  return { text: parts.join("\n"), exitCode: code, rules };
}

export async function runBaseline(root, { strict = true, json = false } = {}) {
  const loaded = readConfigSync(root);
  const cfg = loaded.config ?? {};
  const manifest = readJson(path.join(root, ".guardrails", "manifest.json"));
  const info = detect(root, cfg.stack ?? manifest?.stack ?? null);
  if (cfg.dirs && typeof cfg.dirs === "object") info.dirs = { ...info.dirs, ...cfg.dirs };
  const strictReact = cfg.strictReact !== undefined ? Boolean(cfg.strictReact) : Boolean(manifest?.strictReact);
  const explanatoryComments = Boolean(cfg.explanatoryComments);

  let ESLint;
  try {
    ({ ESLint } = require("eslint"));
  } catch {
    return { text: "FAIL  eslint not available", exitCode: 1 };
  }

  const guardrailsConfig = buildEslintConfigObject(info, strictReact, undefined, strict, explanatoryComments);
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [{ ignores: guardrailsConfig.ignores }, guardrailsConfig],
  });
  const results = await eslint.lintFiles(["."]);
  const baseline = { ...buildBaselineMap(root, results), strict: Boolean(strict) };
  saveBaseline(root, baseline);

  if (json) {
    return { text: JSON.stringify(baseline, null, 2), baseline, exitCode: 0 };
  }
  return { text: formatBaselineSummary(baseline), baseline, exitCode: 0 };
}

export async function runCheck(root) {
  const start = Date.now();
  const parts = [];
  let code = 0;

  const loaded = readConfigSync(root);
  const cfg = loaded.config ?? {};
  const manifest = readJson(path.join(root, ".guardrails", "manifest.json"));
  const info = detect(root, cfg.stack ?? manifest?.stack ?? null);
  if (cfg.dirs && typeof cfg.dirs === "object") info.dirs = { ...info.dirs, ...cfg.dirs };
  const caps = resolveCapabilities(info, cfg);

  const lintRes = await runLint(root);
  parts.push(lintRes.text);
  if (lintRes.exitCode !== 0) code = 1;

  const integrityRes = runIntegrity(root);
  parts.push(integrityRes.text);
  if (integrityRes.exitCode !== 0) code = 1;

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

  if (caps.cpp) {
    const tidyRes = runClangTidyCheck(root, { cfg });
    parts.push(tidyRes.text);
    if (Array.isArray(tidyRes.findings)) rules.push(...tidyRes.findings);
    if (tidyRes.exitCode !== 0) code = 1;
  }

  const stale = findStaleDocPaths(root);
  if (stale.length) {
    parts.push("WARN  doc path refs — " + stale.map((s) => `${s.doc} -> ${s.ref}`).join(", "));
  } else {
    parts.push("PASS  doc path refs — all referenced files exist");
  }

  if (caps.js) {
    if (isFeatureMapPlaceholder(root)) {
      parts.push("FAIL  docs/feature-map.md — template placeholders remain (populate via create-verification-skill)");
      code = 1;
    } else {
      parts.push("PASS  docs/feature-map.md — populated");
    }

    const ev = inspectEvidence(root, cfg);
    if (ev.status === "ok" || ev.status === "fresh") {
      parts.push(`PASS  verification evidence — ${ev.detail}`);
    } else {
      parts.push(`FAIL  verification evidence — ${ev.detail}`);
      rules.push({
        ruleId: ev.status === "stale" || ev.status === "missing-image" ? "verify/stale-ui-evidence" : "verify/missing-evidence",
        severity: "error",
        file: ev.latestUi?.rel ?? ".guardrails/evidence/",
      });
      code = 1;
    }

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

  parts.push(`check: ${code ? "FAIL" : "PASS"} (${Date.now() - start}ms)`);
  return { text: parts.join("\n"), exitCode: code, rules };
}
