import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  detect,
  detectExistingTools,
  detectGitRemoteHost,
  detectMultiProduct,
  exists,
  findGitRoot,
  mergeUiDirs,
  parseStackPresets,
  realPath,
  readJson,
  resolveCapabilities,
  resolveKind,
} from "./detect.mjs";
import { findConfigFile, patchConfigBooleans, patchConfigLintLevel, readConfigSync, renderConfigSource, resolveCopilotSkillsDir } from "./config.mjs";
import { renderEslintConfigSource } from "./eslint-config.mjs";
import { SKILL_IDS, renderSkills } from "./prompts.mjs";
import { electronInstructionFiles, electronInstructionRouteLines, hasToolScopedElectronInstructions } from "./electron-instructions.mjs";
import { findOxlintRunner, tryRunOxlintGuardrails } from "./oxlint-gate.mjs";
import { buildGuardrailsRules } from "./rules-preset.mjs";
import { isYamlFeaturesPath, resolveVerifyHarness } from "./verify-harness.mjs";

export { detectExistingTools };

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI_VERSION = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8")).version ?? "0.0.0";
const START = "<!-- ui-guardrails:start -->";
const END = "<!-- ui-guardrails:end -->";
const JS_START = "// ui-guardrails:start https://github.com/li000592/guard-ai";
const JS_END = "// ui-guardrails:end https://github.com/li000592/guard-ai";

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

function getTrackedFilesSet(root, rels) {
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

function upsertLocalExcludeBlock(current, entries, markers) {
  const blockBody = [markers.start, ...entries, markers.end].join("\n");
  const startIdx = current.indexOf(markers.start);
  const endIdx = current.indexOf(markers.end);
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = current.slice(0, startIdx);
    const after = current.slice(endIdx + markers.end.length);
    return before + blockBody + after;
  }
  const trimmed = current.replace(/\s*$/, "");
  return trimmed ? `${trimmed}\n\n${blockBody}\n` : `${blockBody}\n`;
}

function removeLocalExcludeBlock(current, markers) {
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

function sha(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function readText(p) {
  return fs.readFileSync(p, "utf8");
}

function template(name) {
  return readText(path.join(here, name));
}

function runPrefix(pm) {
  if (pm === "pnpm") return "pnpm";
  if (pm === "yarn") return "yarn";
  if (pm === "bun") return "bun run";
  return "npm run";
}

function stackLabel(kind) {
  if (kind === "tauri") return "Tauri v2 / Web UI";
  if (kind === "electron") return "Electron UI";
  if (kind === "drogon") return "Drogon C++20/23 Web Server";
  return "Web UI";
}

function stackRules(info, tools = []) {
  if (info.stack.kind === "drogon") {
    return [
      "- **Never block the Drogon event loop**: no `sleep()`, `sleep_for()`, sync disk I/O, or blocking HTTP/DB calls inside controller handlers — use coroutines (`drogon::Task<T>`) or async callbacks.",
      "- **Memory & concurrency safety**: use `std::unique_ptr`, `std::scoped_lock`, and `std::jthread`; forbid raw `new`/`delete`, `malloc`/`free`, `system()`/`popen()`, `std::thread::detach()`, and C-style casts.",
      "- **Structured logging**: use Drogon/Trantor `LOG_INFO` / `LOG_WARN` / `LOG_ERROR` instead of `std::cout` / `printf`.",
      "- **Safe lookups**: prefer `.find()` / `.contains()` / `.at()` over `std::map::operator[]` on read paths.",
      "- **Security & smoke checks**: enforce auth filters on mutating endpoints, never commit TLS keys/secrets, and verify handlers against the running binary with real HTTP requests.",
    ].join("\n");
  }
  if (info.stack.kind === "tauri") {
    return [
      "- Keep platform-specific Tauri APIs (`@tauri-apps/*`) behind a thin adapter so browser/SPA and mobile builds keep working.",
      "- Gate desktop-only Rust features (tray, desktop keyring) with `#[cfg(desktop)]` so iOS/Android builds stay intact.",
      "- Keep backend type contracts single-source (e.g. generated `src/generated/` locked to runtime Zod schemas); never hand-edit generated files.",
      "- Drive real user flows via browser/Playwright or Tauri WebView during verification; never rely on internal setters.",
    ].join("\n");
  }
  if (info.stack.kind === "electron") {
    return [
      `- Directories carry context: \`${info.dirs.main.join(", ")}\` (main), \`${info.dirs.preload.join(", ")}\` (preload), \`${info.dirs.renderer.join(", ")}\` (renderer).`,
      "- Forbidden: renderer importing `electron` or main; main/preload importing renderer. Use typed `contextBridge` APIs on `window.api`.",
      "- Forbidden: exposing raw `ipcRenderer` or disabling `contextIsolation`.",
      "- Verify running Electron windows via CDP (`--remote-debugging-port`) or Playwright `_electron`.",
      "- Load path-scoped Electron contracts only when editing that layer:",
      ...electronInstructionRouteLines(info, tools),
    ].join("\n");
  }
  return [
    "- Keep server state, telemetry, and local UI preferences cleanly separated.",
    "- Lock runtime validation schemas (e.g. Zod) to generated or shared API types where available.",
    "- Verify UI changes through the real running app (Playwright / browser) capturing action + resulting state + side effects.",
  ].join("\n");
}

function buildMatrixRows(info, strictReact, caps, cfg = {}) {
  const rows = [];
  const rp = runPrefix(info.packageManager);
  const harness = resolveVerifyHarness(cfg);
  if (caps.js) {
    rows.push("| No explanatory comments without URL (opt-in) | `ui-guardrails/no-explanatory-comments` via `strict`, `strictReact`, or `explanatoryComments` |");
    rows.push(
      cfg.allowTicketId
        ? `| No lint/type suppression without \`https://\` URL or ticket id | \`ui-guardrails/no-suppression-comments\` (\`${rp} guardrails:lint\`) |`
        : `| No lint/type suppression without \`https://\` URL | \`ui-guardrails/no-suppression-comments\` (\`${rp} guardrails:lint\`) |`,
    );
    rows.push(`| Pure \`components/ui/\` layer (no store/page imports) | \`ui-guardrails/ui-layer-boundary\` (\`${rp} guardrails:lint\`) |`);
    rows.push(`| No silent empty \`catch {}\` or \`eval\` | \`no-empty\`, \`no-eval\`, \`ui-guardrails/no-implied-eval\` (\`${rp} guardrails:lint\`) |`);
    if (info.stack.kind === "electron") {
      rows.push(`| Main / preload / renderer isolation | \`ui-guardrails/electron-boundary\` (\`${rp} guardrails:lint\`) |`);
    }
    if (strictReact) {
      rows.push(`| No \`useEffect\` in UI product code | \`ui-guardrails/no-product-use-effect\` (\`${rp} guardrails:lint\`) |`);
    }
    rows.push("| No hallucinated (404) or suspicious npm packages | `gai verify-deps` |");
  }
  if (caps.cpp) {
    rows.push("| No sync DB/Redis/HTTP or future waits on IO threads | `drogon/no-sync-*`, `drogon/no-sync-future-wait`, `drogon/no-blocking-sleep` (`gai lint`) |");
    rows.push("| No shell execution, detached threads, or bare `NOLINT` | `cpp/no-shell-exec`, `cpp/no-detached-thread`, `cpp/no-bare-nolint` (`gai lint`) |");
    rows.push("| DrogonTest / GTest isolation & integrity | `cpp/no-mixed-test-frameworks`, `drogon/test-integrity`, `cpp/gtest-integrity` (`gai lint`) |");
    rows.push("| Static analysis via `clang-tidy` (when `compile_commands.json` exists) | `gai check` |");
  }
  rows.push("| No test tampering (`.skip`/`.only`, `DISABLED_`, lowered coverage, bare diff suppressions) | `gai integrity` (included in `gai check`) |");
  if (caps.js) {
    const featureLabel = harness.features ? `\`${harness.features}\`` : "configured feature registry";
    rows.push(
      `| Fresh UI screenshots & feature registry | \`${harness.doctorHint}\` / ${featureLabel} (enforced by \`gai check\`) |`,
    );
  }
  return rows.join("\n");
}

export function renderDrogonRules(multiProduct) {
  const multi = multiProduct ? template("templates/drogon-multi-product.md").trimEnd() + "\n\n" : "";
  return template("templates/drogon-cpp-rules.md")
    .replace(/\{\{MULTI_PRODUCT_RULES\}\}\r?\n/, multi)
    .replace("{{TEST_SECTION}}", multiProduct ? "4" : "3")
    .replace("{{GATE_SECTION}}", multiProduct ? "5" : "4");
}

export function renderAgents(
  info,
  strictReact,
  multiProduct = false,
  caps = info.capabilities ?? { js: info.stack.kind !== "drogon", cpp: info.stack.kind === "drogon" },
  cfg = {},
  tools = [],
) {
  const rp = runPrefix(info.packageManager);
  const harness = resolveVerifyHarness(cfg);
  const reactRule = strictReact
    ? "- Forbidden: calling `useEffect` in UI product code. Derive values during render, run work in event handlers, or isolate external subscriptions in `hooks/use*.ts`.\n- Enforced by `ui-guardrails/no-product-use-effect` (`--strict-react`)."
    : "- `useEffect` ban is off by default. Enable `strictReact: true` in `guard.config.mjs` (or run `gai init --strict-react`) to enforce it in UI product code.";
  const reactSection = caps.js ? `## 5b. React Rules\n${reactRule}` : "";
  const docsTarget = harness.features ? `\`AGENTS.md\` / \`${harness.features}\`` : "`AGENTS.md`";
  const docsPathsCheck = caps.js
    ? `${docsTarget} (\`./node_modules/.bin/gai doctor\`)`
    : "`AGENTS.md` (`gai doctor`)";
  const suppressionRule = cfg.allowTicketId
    ? "Forbidden: `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck` without an `https://` URL or ticket id (`PROJ-1234`) in the same comment."
    : "Forbidden: `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck` without an `https://` URL in the same comment.";

  const base = template("agents-template.md")
    .replaceAll("{{STACK_LABEL}}", stackLabel(info.stack.kind))
    .replaceAll("{{RUN_PREFIX}}", rp)
    .replaceAll("{{MATRIX_ROWS}}", buildMatrixRows(info, strictReact, caps, cfg))
    .replaceAll("{{STACK_RULES}}", stackRules(info, tools))
    .replaceAll("{{REACT_SECTION}}", reactSection)
    .replaceAll("{{DOCS_PATHS_CHECK}}", docsPathsCheck)
    .replaceAll("{{SCREENSHOT_HINT}}", harness.screenshotHint)
    .replaceAll("{{SUPPRESSION_RULE}}", suppressionRule)
    .replaceAll("{{WORKFLOW_LIST}}", SKILL_IDS.map((id) => `\`${id}\``).join(" · "))
    .replace(/\n{3,}/g, "\n\n");
  if (!caps.cpp && info.stack.kind !== "drogon") return base;
  return base.trimEnd() + "\n\n" + renderDrogonRules(multiProduct).trimEnd() + "\n";
}

export function renderCompactAgents(
  info,
  strictReact,
  multiProduct = false,
  caps = info.capabilities ?? { js: info.stack.kind !== "drogon", cpp: info.stack.kind === "drogon" },
  cfg = {},
) {
  const rp = runPrefix(info.packageManager);
  const harness = resolveVerifyHarness(cfg);
  const doctorBin = caps.js ? "./node_modules/.bin/gai doctor" : "gai doctor";
  const checksParts = [
    `\`${rp} guardrails:check\` (\`gai check\`)`,
    `\`${rp} guardrails:lint\` (\`gai lint\`)`,
    `\`${doctorBin}\``,
    "`gai baseline`",
  ];
  if (caps.js && harness.screenshotHint) {
    checksParts.push(`\`${harness.screenshotHint}\``);
  }
  const lines = [
    `# Guardrails — ${stackLabel(info.stack.kind)} (compact)`,
    "",
    "Managed by `guard-ai` (`gai`). Rationale: `.guardrails/BACKGROUND.md` · Anchors: `.guardrails/principles.md`.",
    "",
    "| Rule | Enforced by |",
    "| --- | --- |",
    buildMatrixRows(info, strictReact, caps, cfg),
    "",
    "- **Intent first**: Before non-trivial edits, state `Goal`, `Root Problem`, `Scope & Non-goals`, and `Verification Plan`.",
    "- **Evidence**: Report observed check output (omit raw `exit 0` on passing commands; include exit codes on failure). Do not claim green without running.",
    "- **Shift-Left**: When a mistake repeats or escapes review, turn it into a deterministic rule/test rather than adding more prose.",
    `- **Scoped Verification & Workflows**: ${SKILL_IDS.map((id) => `\`${id}\``).join(" · ")}.`,
    `- **Checks**: ${checksParts.join(" · ")}.`,
  ];
  if (info.stack.kind === "electron") {
    lines.push(
      "- **Electron layers**: `.guardrails/instructions/electron-main.md`, `.guardrails/instructions/electron-preload.md`, `.guardrails/instructions/electron-renderer.md`.",
    );
  }
  if (info.stack.kind === "drogon") {
    lines.push(stackRules(info, []));
  }
  if (caps.cpp) {
    lines.push("", renderDrogonRules(multiProduct).trimEnd());
  }
  return lines.join("\n") + "\n";
}

function eslintConfigSource(info, strictReact, strict, explanatoryComments, extraIgnores = [], allowTicketId = false) {
  return renderEslintConfigSource(info, strictReact, strict, explanatoryComments, extraIgnores, allowTicketId);
}

function isLegacyGuardrailsEslintConfig(source) {
  if (source.includes("./.guardrails/eslint-plugin-ui-guardrails.mjs") && source.includes("ui-guardrails")) return true;
  return source.includes("guard-ai/eslint-plugin") && source.includes("tsParser = undefined");
}

function workflowList() {
  return SKILL_IDS.join(", ");
}

function cursorRule(pm) {
  const rp = runPrefix(pm);
  return `---
description: UI engineering guardrails. Follow AGENTS.md; read .guardrails/BACKGROUND.md on demand.
alwaysApply: true
---

Follow the hard rules in the repository root \`AGENTS.md\`.
For background rationale, inverse-pyramid trust model, and case studies, read \`.guardrails/BACKGROUND.md\`.

Workflows in \`.cursor/skills/\`: ${workflowList()}.
Checks: \`${rp} guardrails:lint\`, \`${rp} verify:doctor\`, \`${rp} guardrails:check\`.
`;
}

function claudePointer() {
  return `# Claude Code

Follow [AGENTS.md](./AGENTS.md). For deeper rationale and case studies, read [.guardrails/BACKGROUND.md](./.guardrails/BACKGROUND.md).

Slash commands in \`.claude/commands/\`: ${SKILL_IDS.map((id) => "/" + id).join(", ")}.
`;
}

function copilotPointer(tools, skillsDir = ".github/skills") {
  const skillHome =
    skillsDir === ".agents/skills" && tools.includes("antigravity")
      ? "Skills in `.agents/skills/` (shared with Copilot; do not duplicate under `.github/prompts/`)."
      : `Skills in \`${skillsDir}/\`.`;
  return `# GitHub Copilot

Follow \`AGENTS.md\`. For deeper rationale and case studies, read \`.guardrails/BACKGROUND.md\`.

${skillHome}
Workflows: ${workflowList()}.
`;
}

function skillFile(skill) {
  return `---
name: ${skill.id}
description: ${JSON.stringify(String(skill.description ?? ""))}
---

${skill.body}`;
}

function ciWorkflow(pm) {
  const install =
    pm === "pnpm"
      ? "pnpm install --frozen-lockfile"
      : pm === "yarn"
        ? "yarn install --frozen-lockfile"
        : pm === "bun"
          ? "bun install --frozen-lockfile"
          : "npm ci";
  const setup =
    pm === "pnpm"
      ? "      - uses: pnpm/action-setup@v4\n"
      : pm === "bun"
        ? "      - uses: oven-sh/setup-bun@v2\n"
        : "";
  const ciCmd =
    pm === "pnpm"
      ? "pnpm exec gai check"
      : pm === "yarn"
        ? "yarn gai check"
        : pm === "bun"
          ? "bunx --no-install gai check"
          : "./node_modules/.bin/gai check";
  return `name: ui-guardrails
on:
  push:
  pull_request:
jobs:
  guardrails:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
${setup}      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: ${install}
      - run: ${ciCmd}
`;
}

export function parseTools(value) {
  if (Array.isArray(value)) {
    return parseTools(value.join(","));
  }
  const raw = (value ?? "antigravity")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const allowed = new Set(["antigravity", "cursor", "claude", "copilot"]);
  const bad = raw.filter((t) => !allowed.has(t));
  if (bad.length) throw new Error("Unknown tool: " + bad.join(", ") + ". Use antigravity, cursor, claude, copilot.");
  return [...new Set(raw)];
}

function managedRecord(manifest, rel) {
  return manifest.files?.[rel] ?? null;
}

function matchesRecordHash(rec, text) {
  if (!rec) return false;
  const h = sha(text);
  return h === rec.hash || (Boolean(rec.formattedHash) && h === rec.formattedHash);
}

function planWrite(plans, root, rel, contents, manifest, force, kind = "managed") {
  const abs = path.join(root, rel);
  if (!exists(abs)) {
    plans.push({ rel, action: "create", contents, kind });
    return;
  }
  const current = readText(abs);
  if (current === contents) {
    plans.push({ rel, action: "unchanged", contents, kind });
    return;
  }
  const rec = managedRecord(manifest, rel);
  if (rec && rec.formattedHash && sha(current) === rec.formattedHash && sha(contents) === rec.hash) {
    plans.push({ rel, action: "unchanged", contents, kind });
    return;
  }
  const userEdited = rec ? !matchesRecordHash(rec, current) : true;
  if (!force && userEdited && rec) {
    plans.push({ rel, action: "skip-modified", contents, kind, note: "managed file was edited; use --force to overwrite" });
    return;
  }
  if (!force && !rec) {
    plans.push({ rel, action: "skip-existing", contents, kind, note: "existing file is not managed by guard-ai" });
    return;
  }
  plans.push({ rel, action: "overwrite", contents, kind });
}

function planBlock(plans, root, rel, block, manifest, force, skipTracked = false) {
  const abs = path.join(root, rel);
  if (skipTracked && !force && exists(abs)) {
    plans.push({
      rel,
      action: "skip-existing",
      kind: "block",
      note: "tracked in git; left untouched in --local mode (pass --force to update)",
    });
    return;
  }
  const wrapped = START + "\n" + block.trimEnd() + "\n" + END + "\n";
  if (!exists(abs)) {
    plans.push({ rel, action: "create", contents: wrapped, kind: "block" });
    return;
  }
  const current = readText(abs);
  const start = current.indexOf(START);
  const end = current.indexOf(END);
  if (start >= 0 && end > start) {
    const existingBlock = current.slice(start, end + END.length);
    const nextBlock = START + "\n" + block.trimEnd() + "\n" + END;
    if (existingBlock === nextBlock) {
      plans.push({ rel, action: "unchanged", contents: current, kind: "block" });
      return;
    }
    const rec = managedRecord(manifest, rel);
    if (rec && rec.formattedHash && sha(existingBlock) === rec.formattedHash && sha(nextBlock) === rec.hash) {
      plans.push({ rel, action: "unchanged", contents: current, kind: "block" });
      return;
    }
    const userEdited = rec ? !matchesRecordHash(rec, existingBlock) : false;
    if (!force && userEdited) {
      plans.push({ rel, action: "skip-modified", contents: current, kind: "block", note: "managed block was edited; use --force to overwrite" });
      return;
    }
    const next = current.slice(0, start) + nextBlock + current.slice(end + END.length);
    plans.push({ rel, action: "merge", contents: next, kind: "block" });
    return;
  }
  const sep = current.endsWith("\n") ? "\n" : "\n\n";
  plans.push({ rel, action: "merge", contents: current + sep + wrapped, kind: "block" });
}

function insertFlatConfig(source, rel, importPath = "./eslint.config.guardrails.mjs") {
  if (source.includes("eslint.config.guardrails.mjs") || source.includes("ui-guardrails:start")) {
    return { ok: true, already: true, source };
  }
  const patterns = [
    /export\s+default\s+defineConfig\s*\(\s*\[/,
    /export\s+default\s+tseslint\.config\s*\(\s*\[/,
    /export\s+default\s+\[/,
    /module\.exports\s*=\s*\[/,
  ];
  let match = null;
  for (const re of patterns) {
    const m = source.match(re);
    if (m) {
      match = m;
      break;
    }
  }
  if (!match) return { ok: false, source };
  const open = source.indexOf("[", match.index);
  let depth = 0;
  let close = -1;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "[") depth++;
    else if (source[i] === "]") {
      depth--;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close < 0) return { ok: false, source };
  const before = source.slice(0, close).replace(/\s*$/, "");
  const needsComma = !before.endsWith("[") && !before.endsWith(",");
  const insertion = (needsComma ? "," : "") + "\n  " + JS_START + "\n  ...uiGuardrailsConfig,\n  " + JS_END + "\n";
  let next = source.slice(0, close) + insertion + source.slice(close);
  if (rel.endsWith(".cjs") || source.includes("module.exports")) {
    next = `const uiGuardrailsConfig = require(${JSON.stringify(importPath)});\n` + next;
  } else {
    next = `import uiGuardrailsConfig from ${JSON.stringify(importPath)};\n` + next;
  }
  return { ok: true, already: false, source: next };
}

function planEslintIntegration(plans, root, info, local = false) {
  const uiPrefix = info.uiDir && info.uiDir !== "." ? info.uiDir : null;
  const flat = info.linter.flat;
  const guardrailsImportPath = uiPrefix
    ? (() => {
        const r = path.posix.relative(uiPrefix, "eslint.config.guardrails.mjs");
        return r.startsWith(".") ? r : "./" + r;
      })()
    : "./eslint.config.guardrails.mjs";
  if (local) {
    const targetRel = flat ? (uiPrefix ? `${uiPrefix}/${flat}` : flat) : "eslint.config.guardrails.mjs";
    plans.push({
      rel: targetRel,
      action: "note",
      note: "left untouched in --local mode (gai lint uses eslint.config.guardrails.mjs directly)",
    });
    return;
  }
  if (!flat) {
    if (info.linter.legacy) {
      const legacyRel = uiPrefix ? `${uiPrefix}/${info.linter.legacy}` : info.linter.legacy;
      plans.push({
        rel: legacyRel,
        action: "note",
        note: "legacy eslintrc left untouched. Run rules via: npx eslint -c eslint.config.guardrails.mjs .",
      });
      return;
    }
    if (info.linter.kinds.includes("oxlint") || info.linter.kinds.includes("biome")) {
      plans.push({
        rel: "eslint.config.guardrails.mjs",
        action: "note",
        note: 'oxlint/vite-plus left untouched (never auto-edits vite.config.ts). Optional native speed-up: `import { createOxlintConfig } from "guard-ai/oxlint";` and set `lint: createOxlintConfig(guardConfig)`.',
      });
    }
    return;
  }
  const flatRel = uiPrefix ? `${uiPrefix}/${flat}` : flat;
  const flatAbs = path.join(root, flatRel);
  if (!exists(flatAbs)) {
    plans.push({
      rel: flatRel,
      action: "note",
      note: `ESLint config not found at ${flatRel}; left untouched`,
    });
    return;
  }
  if (!/\.(mjs|js|cjs)$/.test(flat)) {
    plans.push({
      rel: flatRel,
      action: "note",
      note: `TS ESLint config left untouched. Import ${JSON.stringify(guardrailsImportPath)} and spread it.`,
    });
    return;
  }
  const current = readText(flatAbs);
  const result = insertFlatConfig(current, flatRel, guardrailsImportPath);
  if (result.already) plans.push({ rel: flatRel, action: "unchanged", kind: "integration" });
  else if (!result.ok) plans.push({ rel: flatRel, action: "note", note: "could not safely merge into " + flatRel });
  else plans.push({ rel: flatRel, action: "merge", contents: result.source, kind: "integration" });
}

const LEGACY_GUARDRAILS_LINT_SCRIPTS = new Set([
  "vp lint",
  "vp lint && gai lint",
  "eslint --no-error-on-unmatched-pattern -c eslint.config.guardrails.mjs .",
]);

function planPackageScripts(plans, root, pm, doctorCmd = null, uiDir = ".") {
  const rootPkgRel = "package.json";
  const nestedPkgRel = uiDir && uiDir !== "." ? `${uiDir}/package.json` : null;
  const rel = exists(path.join(root, rootPkgRel))
    ? rootPkgRel
    : nestedPkgRel && exists(path.join(root, nestedPkgRel))
      ? nestedPkgRel
      : rootPkgRel;
  const abs = path.join(root, rel);
  if (!exists(abs)) {
    plans.push({ rel, action: "note", note: "package.json not found; scripts were not added" });
    return;
  }
  const raw = readText(abs);
  const pkg = JSON.parse(raw);
  const scripts = { ...(pkg.scripts ?? {}) };
  const rp = runPrefix(pm);
  const wanted = {
    "verify:doctor": doctorCmd || "node scripts/verify.mjs --doctor",
    "guardrails:lint": "gai lint",
    "guardrails:check": "gai check",
  };
  const legacyCheckScript = `${rp} guardrails:lint && ${rp} verify:doctor`;
  const added = [];
  const upgraded = [];
  const kept = [];
  for (const [k, v] of Object.entries(wanted)) {
    if (scripts[k] == null) {
      scripts[k] = v;
      added.push(k);
    } else if (scripts[k] === v) {
      continue;
    } else if (
      (k === "guardrails:lint" && LEGACY_GUARDRAILS_LINT_SCRIPTS.has(scripts[k])) ||
      (k === "guardrails:check" && scripts[k] === legacyCheckScript)
    ) {
      scripts[k] = v;
      upgraded.push(k);
    } else {
      kept.push(k);
    }
  }
  if (!added.length && !upgraded.length) {
    plans.push({ rel, action: "unchanged", kind: "scripts" });
    return;
  }
  pkg.scripts = scripts;
  const indent = raw.match(/\n([ \t]+)"/)?.[1] ?? "  ";
  const notes = [];
  if (added.length) notes.push("added " + added.join(", "));
  if (upgraded.length) notes.push("upgraded " + upgraded.join(", "));
  if (kept.length) notes.push("kept " + kept.join(", "));
  plans.push({
    rel,
    action: "merge",
    contents: JSON.stringify(pkg, null, indent) + "\n",
    kind: "scripts",
    note: notes.join("; "),
  });
}

export function buildPlan(root, options = {}) {
  const loaded =
    options.userConfig !== undefined
      ? { file: findConfigFile(root), config: options.userConfig ?? {} }
      : readConfigSync(root);
  const cfg = loaded.config ?? {};
  const manifestPath = path.join(root, ".guardrails", "manifest.json");
  const manifest = readJson(manifestPath) ?? { files: {}, strictReact: false };

  const explicitPresets = parseStackPresets(options.presets ?? options.stack);
  const stackOverride = explicitPresets.length
    ? explicitPresets
    : (cfg.stack ?? manifest.stack ?? null);
  const info = detect(root, stackOverride, { uiDir: cfg.uiDir, cppDir: cfg.cppDir });
  info.dirs = mergeUiDirs(info.dirs, cfg);

  const strictReact =
    options.strictReact !== undefined
      ? Boolean(options.strictReact)
      : cfg.strictReact !== undefined
        ? Boolean(cfg.strictReact)
        : Boolean(manifest.strictReact);
  const burnIn =
    options.burnIn !== undefined
      ? Boolean(options.burnIn)
      : cfg.burnIn !== undefined
        ? Boolean(cfg.burnIn)
        : (manifest.burnIn ?? true);
  const local =
    options.local !== undefined
      ? Boolean(options.local)
      : cfg.local !== undefined
        ? Boolean(cfg.local)
        : Boolean(manifest.local);
  const explanatoryComments = Boolean(cfg.explanatoryComments);
  const strict = Boolean(cfg.strict);
  const baseCaps = resolveCapabilities(info, cfg);
  const caps = explicitPresets.length
    ? {
        js: explicitPresets.some((p) => ["react", "electron", "tauri", "web", "ui", "fullstack"].includes(p)),
        cpp: explicitPresets.some((p) => ["cpp", "drogon", "openwrt", "fullstack"].includes(p)),
      }
    : baseCaps;
  const kind = explicitPresets.length
    ? (caps.js && caps.cpp ? "fullstack" : caps.cpp ? "cpp" : "ui")
    : resolveKind(caps, cfg);
  const openwrt = Boolean(explicitPresets.includes("openwrt") || cfg.openwrt || info.stack.openwrt);
  const presets = explicitPresets.length
    ? explicitPresets
    : (() => {
        const derived = [];
        if (caps.js) {
          if (info.stack.kind === "electron") derived.push("electron");
          else if (info.stack.kind === "tauri") derived.push("tauri");
          else if (info.stack.react) derived.push("react");
          else derived.push("web");
        }
        if (caps.cpp) {
          if (info.stack.drogon || info.stack.kind === "drogon") derived.push("drogon");
          else derived.push("cpp");
          if (openwrt) derived.push("openwrt");
        }
        return derived.length ? derived : ["web"];
      })();
  const multiProduct =
    options.multiProduct !== undefined
      ? Boolean(options.multiProduct)
      : cfg.multiProduct !== undefined
        ? Boolean(cfg.multiProduct)
        : caps.cpp && detectMultiProduct(root, cfg.dirs);
  const detectedTools = detectExistingTools(root);
  const tools = parseTools(
    options.tools ??
      cfg.tools ??
      manifest.tools ??
      (detectedTools.length ? detectedTools : ["antigravity"]),
  );
  const force = Boolean(options.force);
  const compactAgents =
    options.compactAgents !== undefined
      ? Boolean(options.compactAgents)
      : cfg.compactAgents !== undefined
        ? Boolean(cfg.compactAgents)
        : true;
  const plans = [];

  const devCmd = cfg.verify?.cmd ?? `${runPrefix(info.packageManager)} dev`;
  const configRel = loaded.file ?? "guard.config.mjs";
  const trackedBlockSet = local
    ? getTrackedFilesSet(root, [configRel, "AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md"])
    : new Set();
  let configDirs = cfg.dirs;
  if (caps.cpp) {
    const defaultCppDirs = {
      core: ["core"],
      hal: ["hal"],
      infra: ["infra"],
      platforms: ["platforms", "src/platforms"],
      unitTests: ["tests/unit"],
    };
    const resolvedDirs = {};
    for (const [key, candidates] of Object.entries(defaultCppDirs)) {
      const present = multiProduct
        ? candidates
        : candidates.filter((rel) => exists(path.join(root, rel)));
      if (present.length) resolvedDirs[key] = present;
    }
    const mergedDirs = { ...resolvedDirs, ...(cfg.dirs ?? {}) };
    configDirs = Object.keys(mergedDirs).length ? mergedDirs : undefined;
  }
  const renderedConfig = renderConfigSource({
    kind,
    stack: info.stack.kind,
    presets,
    openwrt,
    tools,
    burnIn,
    local,
    strictReact,
    explanatoryComments,
    multiProduct,
    level: options.level ?? cfg.lint?.level,
    uiDir: info.uiDir,
    cppDir: info.cppDir,
    dirs: configDirs,
    electronLayout: cfg.electronLayout,
    ignores: cfg.ignores,
    lintCmd: cfg.lintCmd,
    compactAgents,
    allowTicketId: Boolean(cfg.allowTicketId),
    agents: cfg.agents,
    devCmd,
    devUrl: info.devUrl,
    verify: cfg.verify,
  });
  const configAbs = path.join(root, configRel);
  if (!exists(configAbs)) {
    plans.push({ rel: configRel, action: "create", contents: renderedConfig, kind: "config" });
  } else if (local && !force && trackedBlockSet.has(configRel)) {
    plans.push({
      rel: configRel,
      action: "skip-existing",
      contents: readText(configAbs),
      kind: "config",
      note: "tracked in git; left untouched in --local mode (pass --force to update)",
    });
  } else if (force && readText(configAbs) !== renderedConfig) {
    plans.push({ rel: configRel, action: "overwrite", contents: renderedConfig, kind: "config" });
  } else {
    const currentCfgText = readText(configAbs);
    const cliBoolOverrides = {};
    if (options.strictReact !== undefined && Boolean(options.strictReact) !== Boolean(cfg.strictReact)) {
      cliBoolOverrides.strictReact = Boolean(options.strictReact);
    }
    if (options.multiProduct !== undefined && Boolean(options.multiProduct) !== Boolean(cfg.multiProduct)) {
      cliBoolOverrides.multiProduct = Boolean(options.multiProduct);
    }
    if (options.compactAgents !== undefined && Boolean(options.compactAgents) !== Boolean(cfg.compactAgents)) {
      cliBoolOverrides.compactAgents = Boolean(options.compactAgents);
    }
    if (options.burnIn !== undefined && Boolean(options.burnIn) !== Boolean(cfg.burnIn)) {
      cliBoolOverrides.burnIn = Boolean(options.burnIn);
    }
    if (options.local !== undefined && Boolean(options.local) !== Boolean(cfg.local)) {
      cliBoolOverrides.local = Boolean(options.local);
    }
    const overrideKeys = Object.keys(cliBoolOverrides);
    const wantedLevel =
      typeof options.level === "string" && options.level.trim() ? options.level.trim().toLowerCase() : null;
    const currentLevel = cfg.lint?.level ?? "recommended";
    const shouldPatchLevel = Boolean(wantedLevel && wantedLevel !== currentLevel);
    if (overrideKeys.length || shouldPatchLevel) {
      let nextText = currentCfgText;
      const changed = [];
      if (overrideKeys.length) {
        const patched = patchConfigBooleans(nextText, cliBoolOverrides);
        if (!patched.ok) {
          throw new Error(
            `Cannot persist CLI flag override (${overrideKeys.join(", ")}) into non-standard ${configRel}. Edit ${configRel} directly or pass --force.`,
          );
        }
        nextText = patched.text;
        changed.push(...patched.changed);
      }
      if (shouldPatchLevel) {
        const patched = patchConfigLintLevel(nextText, wantedLevel);
        if (!patched.ok) {
          throw new Error(
            `Cannot persist CLI flag override (lint.level) into non-standard ${configRel}. Edit ${configRel} directly or pass --force.`,
          );
        }
        nextText = patched.text;
        changed.push(...patched.changed);
      }
      plans.push({
        rel: configRel,
        action: "merge",
        contents: nextText,
        kind: "config",
        note: `updated ${changed.join(", ")} from CLI flags`,
      });
    } else {
      plans.push({ rel: configRel, action: "unchanged", contents: currentCfgText, kind: "config" });
    }
  }

  if (options.agent === false) {
    plans.push({
      rel: "AGENTS.md",
      action: "skip-existing",
      kind: "agent",
      note: "skipped via --no-agent",
    });
  } else {
    const agentsBlock = compactAgents
      ? renderCompactAgents(info, strictReact, multiProduct, caps, cfg)
      : renderAgents(info, strictReact, multiProduct, caps, cfg, tools);
    planBlock(plans, root, "AGENTS.md", agentsBlock, manifest, force, local && trackedBlockSet.has("AGENTS.md"));
    planWrite(plans, root, ".guardrails/BACKGROUND.md", template("background-template.md"), manifest, force);
    planWrite(plans, root, ".guardrails/principles.md", template("templates/principles.md"), manifest, force);

    const skills = renderSkills(cfg);
    if (tools.includes("antigravity")) {
      for (const skill of skills) planWrite(plans, root, ".agents/skills/" + skill.id + "/SKILL.md", skillFile(skill), manifest, force);
    }
    if (tools.includes("cursor")) {
      planWrite(plans, root, ".cursor/rules/ui-guardrails.mdc", cursorRule(info.packageManager), manifest, force);
      for (const skill of skills) planWrite(plans, root, ".cursor/skills/" + skill.id + "/SKILL.md", skillFile(skill), manifest, force);
    }
    if (tools.includes("claude")) {
      planBlock(plans, root, "CLAUDE.md", claudePointer(), manifest, force, local && trackedBlockSet.has("CLAUDE.md"));
      for (const skill of skills) planWrite(plans, root, ".claude/commands/" + skill.id + ".md", skillFile(skill), manifest, force);
    }
    if (tools.includes("copilot")) {
      const copilotSkillsDir = resolveCopilotSkillsDir(root, cfg, tools);
      planBlock(
        plans,
        root,
        ".github/copilot-instructions.md",
        copilotPointer(tools, copilotSkillsDir),
        manifest,
        force,
        local && trackedBlockSet.has(".github/copilot-instructions.md"),
      );
      if (copilotSkillsDir === ".agents/skills" && tools.includes("antigravity")) {
        plans.push({
          rel: ".github/skills",
          action: "skip-existing",
          kind: "agent",
          note: "reusing .agents/skills for Copilot (avoids duplicate .github/prompts)",
        });
      } else {
        for (const skill of skills) {
          planWrite(plans, root, copilotSkillsDir + "/" + skill.id + "/SKILL.md", skillFile(skill), manifest, force);
        }
      }
    }
    const skipCanonicalElectron = !force && hasToolScopedElectronInstructions(root, tools).ok;
    for (const file of electronInstructionFiles(info, tools)) {
      if (skipCanonicalElectron && file.rel.startsWith(".guardrails/instructions/")) {
        plans.push({
          rel: file.rel,
          action: "skip-existing",
          kind: "agent",
          note: "tool-scoped Electron instruction files already present",
        });
        continue;
      }
      planWrite(plans, root, file.rel, file.contents, manifest, force);
    }
  }

  const featureMapTemplate =
    kind === "cpp"
      ? "feature-map-cpp-template.md"
      : kind === "fullstack"
        ? "feature-map-fullstack-template.md"
        : "feature-map-template.md";

  if (caps.cpp) {
    planWrite(plans, root, ".clang-tidy", template("templates/clang-tidy.yaml"), manifest, force);
    planWrite(plans, root, ".clang-format", template("templates/clang-format.yaml"), manifest, force);
    planWrite(plans, root, ".editorconfig", template("templates/editorconfig"), manifest, force);
    if (!caps.js && options.verify !== false) {
      let featureMapContent = template(featureMapTemplate);
      if (featureMapTemplate === "feature-map-cpp-template.md" && !openwrt) {
        featureMapContent = featureMapContent
          .replace("# Feature Map (C++ / Drogon / OpenWrt)", "# Feature Map (C++ / Drogon)")
          .replace("real routes, topics, UCI keys, and gotchas", "real routes, topics, and gotchas")
          .replace(/^\s*- \*\*UCI sections \/ config keys:\*\*.*\n?/m, "");
      }
      planWrite(plans, root, "docs/feature-map.md", featureMapContent, manifest, force);
    }
  }
  if (caps.js) {
    const eslintRel = "eslint.config.guardrails.mjs";
    const eslintAbs = path.join(root, eslintRel);
    const eslintSource = eslintConfigSource(
      info,
      strictReact,
      strict,
      explanatoryComments,
      cfg.ignores,
      Boolean(cfg.allowTicketId),
    );
    let skipOptionalEslint = false;
    let dryRunParityNote = null;
    let oxRunner = null;
    if (!exists(eslintAbs) && !force) {
      const hasOxlintConfig =
        Boolean(info.linter?.oxlint) ||
        OXLINT_OR_VITE_CONFIGS.some((f) => exists(path.join(root, f)));
      if (hasOxlintConfig) {
        oxRunner = findOxlintRunner(root);
        if (oxRunner) {
          if (options.dryRun) {
            dryRunParityNote = `skipped if ${oxRunner.label} parity gate passes (not spawned during --dry-run)`;
          } else {
            const requiredRules = buildGuardrailsRules({
              stackKind: info.stack.kind,
              dirs: info.dirs,
              level: cfg.lint?.level,
              strictReact,
              strict,
              explanatoryComments,
              ruleOverrides: cfg.lint?.rules,
              allowTicketId: Boolean(cfg.allowTicketId),
              plugins: cfg.lint?.plugins,
            });
            skipOptionalEslint = Boolean(tryRunOxlintGuardrails(root, requiredRules, oxRunner).used);
          }
        }
      }
    }
    if (skipOptionalEslint && oxRunner) {
      plans.push({
        rel: eslintRel,
        action: "skip-existing",
        kind: "managed",
        note: `optional (${oxRunner.label} parity gate active)`,
      });
    } else if (exists(eslintAbs) && !force && isLegacyGuardrailsEslintConfig(readText(eslintAbs))) {
      plans.push({
        rel: eslintRel,
        action: "overwrite",
        contents: eslintSource,
        kind: "managed",
        note: "upgraded generated config to load guard-ai/eslint-plugin",
      });
    } else if (dryRunParityNote) {
      plans.push({
        rel: eslintRel,
        action: "create",
        contents: eslintSource,
        kind: "managed",
        note: dryRunParityNote,
      });
    } else {
      planWrite(plans, root, eslintRel, eslintSource, manifest, force);
    }
    planEslintIntegration(plans, root, info, local);
    if (options.verify === false) {
      plans.push({
        rel: "scripts/verify.mjs",
        action: "skip-existing",
        kind: "verify",
        note: "skipped via --no-verify",
      });
    } else if (cfg.verify?.doctorCmd) {
      plans.push({
        rel: "scripts/verify.mjs",
        action: "skip-existing",
        kind: "verify",
        note: `reusing configured verify.doctorCmd (${cfg.verify.doctorCmd})`,
      });
    } else {
      planWrite(plans, root, "scripts/verify.mjs", template("verify-template.mjs"), manifest, force);
    }
    if (options.verify !== false) {
      const harness = resolveVerifyHarness(cfg);
      if (harness.features) {
        const featureContents = isYamlFeaturesPath(harness.features)
          ? template("features-yaml-template.yaml")
          : template(featureMapTemplate);
        planWrite(plans, root, harness.features, featureContents, manifest, force);
      }
    }
    const gitRoot = findGitRoot(root);
    const remoteHost = gitRoot ? detectGitRemoteHost(root) : null;
    const workflowsDir = path.join(root, ".github", "workflows");
    const existingCiRunsGuardrails =
      exists(workflowsDir) &&
      fs.readdirSync(workflowsDir).some((name) => {
        if (name === "ui-guardrails.yml" || !/\.(ya?ml)$/.test(name)) return false;
        const content = readText(path.join(workflowsDir, name));
        return /(?:node_modules\/\.bin\/gai check|pnpm exec gai check|yarn gai check|bunx --no-install gai check)/.test(content);
      });
    if (local) {
      plans.push({
        rel: ".github/workflows/ui-guardrails.yml",
        action: "skip-existing",
        kind: "ci",
        note: "skipped in --local mode (not committed)",
      });
    } else if (options.ci === false || cfg.ci === "none") {
      plans.push({
        rel: ".github/workflows/ui-guardrails.yml",
        action: "skip-existing",
        kind: "ci",
        note: options.ci === false ? "skipped via --no-ci" : 'skipped via config (ci: "none")',
      });
    } else if (gitRoot && realPath(root) !== realPath(gitRoot)) {
      const relSub = path.relative(realPath(gitRoot), realPath(root)).split(path.sep).join("/");
      plans.push({
        rel: ".github/workflows/ui-guardrails.yml",
        action: "skip-existing",
        kind: "ci",
        note: `subdirectory of git repo (${relSub}); GitHub Actions ignores nested .github/workflows/`,
      });
    } else if (remoteHost && remoteHost !== "github") {
      plans.push({
        rel: ".github/workflows/ui-guardrails.yml",
        action: "skip-existing",
        kind: "ci",
        note: `git remote is not GitHub (${remoteHost}); skipping GitHub Actions workflow`,
      });
    } else if (existingCiRunsGuardrails) {
      plans.push({
        rel: ".github/workflows/ui-guardrails.yml",
        action: "skip-existing",
        kind: "ci",
        note: "another workflow already runs guardrails check",
      });
    } else {
      planWrite(plans, root, ".github/workflows/ui-guardrails.yml", ciWorkflow(info.packageManager), manifest, force);
    }
    if (local) {
      plans.push({
        rel: "package.json",
        action: "skip-existing",
        kind: "scripts",
        note: "skipped in --local mode (run `gai check` / `npx guard-ai check` directly)",
      });
    } else {
      planPackageScripts(plans, root, info.packageManager, cfg.verify?.doctorCmd, info.uiDir);
    }
  }

  const excludePath = findGitExcludePath(root);
  const subPrefix = getSubprojectPrefix(root);
  const excludeMarkers = localExcludeMarkers(subPrefix);
  const gitRootForExclude = findGitRoot(root);
  const excludeLabel = excludePath
    ? (gitRootForExclude && !path.relative(gitRootForExclude, excludePath).startsWith("..")
        ? path.relative(gitRootForExclude, excludePath).split(path.sep).join("/")
        : excludePath)
    : ".git/info/exclude";

  if (local) {
    if (exists(path.join(root, ".gitignore"))) {
      plans.push({
        rel: ".gitignore",
        action: "skip-existing",
        kind: "gitignore",
        note: "left untouched in --local mode (using .git/info/exclude)",
      });
    }
    if (!excludePath) {
      plans.push({
        rel: excludeLabel,
        action: "note",
        kind: "git-exclude",
        note: "not a git repository; skipped local exclude entries",
      });
    } else {
      const candidateRels = [];
      for (const p of plans) {
        if (!["create", "overwrite", "merge", "unchanged", "skip-modified"].includes(p.action)) continue;
        if (!["managed", "block", "config"].includes(p.kind)) continue;
        if (p.rel === ".guardrails" || p.rel.startsWith(".guardrails/")) continue;
        candidateRels.push(p.rel);
      }
      const trackedAll = getTrackedFilesSet(root, [".guardrails", ...candidateRels]);
      const hasTrackedGuardrails = [...trackedAll].some((f) => f === ".guardrails" || f.startsWith(".guardrails/"));
      const rawEntries = [];
      if (!hasTrackedGuardrails) rawEntries.push(".guardrails/");
      for (const rel of candidateRels) {
        if (!trackedAll.has(rel)) rawEntries.push(rel);
      }
      const patternEntries = [...new Set(rawEntries)]
        .sort()
        .map((rel) => (subPrefix ? `/${subPrefix}/${rel}` : `/${rel}`));
      const currentExclude = exists(excludePath) ? readText(excludePath) : "";
      const nextExclude = upsertLocalExcludeBlock(currentExclude, patternEntries, excludeMarkers);
      if (nextExclude === currentExclude) {
        plans.push({ rel: excludeLabel, absPath: excludePath, action: "unchanged", kind: "git-exclude" });
      } else {
        plans.push({
          rel: excludeLabel,
          absPath: excludePath,
          action: exists(excludePath) ? "merge" : "create",
          contents: nextExclude,
          kind: "git-exclude",
          note: `excluded ${patternEntries.length} local path(s) from git status`,
        });
      }
    }
  } else {
    if (excludePath && exists(excludePath)) {
      const currentExclude = readText(excludePath);
      if (currentExclude.includes(excludeMarkers.start) && currentExclude.includes(excludeMarkers.end)) {
        const nextExclude = removeLocalExcludeBlock(currentExclude, excludeMarkers);
        plans.push({
          rel: excludeLabel,
          absPath: excludePath,
          action: "merge",
          contents: nextExclude,
          kind: "git-exclude",
          note: "removed local-only exclude block",
        });
      }
    }
    const gitignore = path.join(root, ".gitignore");
    if (exists(gitignore)) {
      const g = readText(gitignore);
      const lines = g.split(/\r?\n/).map((l) => l.trim());
      const additions = [
        ".guardrails/evidence/",
        ".guardrails/verify-state.json",
        ".guardrails/verify-launch.log",
        ".guardrails/last-check.log",
        ".guardrails/log.jsonl",
      ].filter((entry) => !lines.includes(entry) && !lines.includes(".guardrails/"));
      if (additions.length) {
        plans.push({
          rel: ".gitignore",
          action: "merge",
          contents: g + (g.endsWith("\n") ? "" : "\n") + additions.join("\n") + "\n",
          kind: "gitignore",
        });
      } else {
        plans.push({ rel: ".gitignore", action: "unchanged", kind: "gitignore" });
      }
    }
  }

  if (options.prune) {
    const activeRels = new Set(
      plans
        .filter((p) => {
          if (p.action === "skip-existing" && p.kind === "ci") return false;
          if (String(p.action).startsWith("skip-") && !exists(path.join(root, p.rel))) return false;
          return true;
        })
        .map((p) => p.rel),
    );
    const dropSkipExisting = (targetRel) => {
      for (let i = plans.length - 1; i >= 0; i -= 1) {
        if (plans[i].rel === targetRel && plans[i].action === "skip-existing") {
          plans.splice(i, 1);
        }
      }
    };
    const gitRootForPrune = findGitRoot(root);
    const isNestedSubdir = Boolean(gitRootForPrune && realPath(gitRootForPrune) !== realPath(root));
    const staleCandidates = new Set(Object.keys(manifest.files ?? {}));
    if (exists(path.join(root, ".guardrails", "eslint-plugin-ui-guardrails.mjs"))) {
      staleCandidates.add(".guardrails/eslint-plugin-ui-guardrails.mjs");
    }
    if (isNestedSubdir && exists(path.join(root, ".github", "workflows", "ui-guardrails.yml"))) {
      staleCandidates.add(".github/workflows/ui-guardrails.yml");
    }
    for (const rel of staleCandidates) {
      if (activeRels.has(rel)) continue;
      const abs = path.join(root, rel);
      if (!exists(abs)) {
        dropSkipExisting(rel);
        plans.push({ rel, action: "prune-entry", note: "stale manifest entry (already absent)", kind: "stale" });
        continue;
      }
      const rec = manifest.files?.[rel];
      const diskHash = sha(readText(abs));
      const isUnmodifiedManaged =
        rec && (diskHash === rec.hash || (rec.formattedHash && diskHash === rec.formattedHash));
      const isKnownLegacy =
        rel === ".guardrails/eslint-plugin-ui-guardrails.mjs" ||
        (isNestedSubdir && rel === ".github/workflows/ui-guardrails.yml");
      if (isUnmodifiedManaged || (isKnownLegacy && !rec)) {
        dropSkipExisting(rel);
        plans.push({
          rel,
          action: "prune",
          note: "obsolete managed file removed by upgrade",
          kind: "stale",
        });
      } else {
        dropSkipExisting(rel);
        plans.push({
          rel,
          action: "warn-stale",
          note: "WARN: obsolete managed file was edited — kept untouched (review manually)",
          kind: "stale",
        });
      }
    }
  }

  return { info, caps, kind, presets, openwrt, plans, strictReact, burnIn, local, tools, manifest, multiProduct };
}

const OXLINT_OR_VITE_CONFIGS = [
  ".oxlintrc.json",
  "oxlint.json",
  ".oxlintrc.jsonc",
  "vite.config.ts",
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.cjs",
  "vite.config.mts",
  "electron.vite.config.ts",
  "electron.vite.config.js",
  "electron.vite.config.mjs",
  "electron.vite.config.cjs",
  "electron.vite.config.mts",
];

const PRETTIER_CONFIG_FILES = [
  ".prettierrc",
  ".prettierrc.json",
  ".prettierrc.yml",
  ".prettierrc.yaml",
  ".prettierrc.json5",
  ".prettierrc.js",
  ".prettierrc.cjs",
  ".prettierrc.mjs",
  ".prettierrc.toml",
  "prettier.config.js",
  "prettier.config.cjs",
  "prettier.config.mjs",
];

const FORMATTABLE_EXT_RE = /\.(?:[cm]?[jt]sx?|json|md|ya?ml)$/i;

export function detectLocalFormatter(root, pkg = null) {
  const binExt = process.platform === "win32" ? ".cmd" : "";
  const vpBin = path.join(root, "node_modules", ".bin", "vp" + binExt);
  if (exists(vpBin)) {
    return { bin: vpBin, args: ["fmt", "--write", "--no-error-on-unmatched-pattern"], label: "vp fmt" };
  }
  const prettierBin = path.join(root, "node_modules", ".bin", "prettier" + binExt);
  const hasPrettierConfig = Boolean(pkg?.prettier) || PRETTIER_CONFIG_FILES.some((f) => exists(path.join(root, f)));
  if (exists(prettierBin) && hasPrettierConfig) {
    return { bin: prettierBin, args: ["--write", "--ignore-unknown"], label: "prettier" };
  }
  return null;
}

function formatGeneratedFiles(root, writtenItems, pkg) {
  const formatter = detectLocalFormatter(root, pkg);
  if (!formatter) return null;
  const targets = writtenItems.filter(
    (item) =>
      !["scripts", "gitignore", "git-exclude", "integration"].includes(item.kind) &&
      FORMATTABLE_EXT_RE.test(item.rel),
  );
  if (!targets.length) return null;
  const rels = targets.map((t) => t.rel);
  const res = spawnSync(formatter.bin, [...formatter.args, ...rels], {
    cwd: root,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  return {
    label: formatter.label,
    count: rels.length,
    ok: res.status === 0,
    targets,
  };
}

function applyPlan(root, plan, strictReact, tools) {
  const manifest = {
    version: 1,
    cliVersion: CLI_VERSION,
    kind: plan.kind,
    stack: plan.info.stack.kind,
    strictReact,
    burnIn: plan.burnIn,
    ...(plan.local ? { local: true } : {}),
    tools,
    files: { ...(plan.manifest.files ?? {}) },
  };
  const writtenItems = [];
  for (const item of plan.plans) {
    if (item.action === "prune") {
      const abs = path.join(root, item.rel);
      if (exists(abs)) fs.rmSync(abs, { force: true });
      if (item.rel === ".github/workflows/ui-guardrails.yml") {
        for (const dirRel of [".github/workflows", ".github"]) {
          const dirAbs = path.join(root, dirRel);
          try {
            if (exists(dirAbs) && fs.readdirSync(dirAbs).length === 0) {
              fs.rmdirSync(dirAbs);
            }
          } catch {
            // Keep directory if it cannot be removed safely
          }
        }
      }
      delete manifest.files[item.rel];
      continue;
    }
    if (item.action === "prune-entry") {
      delete manifest.files[item.rel];
      continue;
    }
    if (!["create", "overwrite", "merge"].includes(item.action)) continue;
    const abs = item.absPath ?? path.join(root, item.rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, item.contents);
    writtenItems.push(item);
    if (item.kind === "block") {
      const start = item.contents.indexOf(START);
      const end = item.contents.indexOf(END);
      const block = start >= 0 && end > start ? item.contents.slice(start, end + END.length) : item.contents;
      manifest.files[item.rel] = { hash: sha(block), kind: "block" };
    } else if (!["scripts", "integration", "gitignore", "git-exclude", "config"].includes(item.kind)) {
      manifest.files[item.rel] = { hash: sha(item.contents), kind: item.kind ?? "managed" };
    }
  }
  const formatted = formatGeneratedFiles(root, writtenItems, plan.info.pkg);
  if (formatted?.ok) {
    for (const item of formatted.targets) {
      const rec = manifest.files[item.rel];
      if (!rec) continue;
      const abs = path.join(root, item.rel);
      if (!exists(abs)) continue;
      const disk = readText(abs);
      if (item.kind === "block") {
        const start = disk.indexOf(START);
        const end = disk.indexOf(END);
        if (start >= 0 && end > start) {
          const nextHash = sha(disk.slice(start, end + END.length));
          if (nextHash !== rec.hash) rec.formattedHash = nextHash;
        }
      } else {
        const nextHash = sha(disk);
        if (nextHash !== rec.hash) rec.formattedHash = nextHash;
      }
    }
  }
  const manifestAbs = path.join(root, ".guardrails", "manifest.json");
  const nextManifestText = JSON.stringify(manifest, null, 2) + "\n";
  const prevManifestText = exists(manifestAbs) ? readText(manifestAbs) : null;
  let prevManifestJson = null;
  if (prevManifestText !== null) {
    try {
      prevManifestJson = JSON.stringify(JSON.parse(prevManifestText));
    } catch {
      prevManifestJson = null;
    }
  }
  const manifestUnchanged = prevManifestJson !== null && prevManifestJson === JSON.stringify(manifest);
  if (!manifestUnchanged) {
    fs.mkdirSync(path.join(root, ".guardrails"), { recursive: true });
    fs.writeFileSync(manifestAbs, nextManifestText);
    const manifestFmt = formatGeneratedFiles(
      root,
      [{ rel: ".guardrails/manifest.json", kind: "manifest" }],
      plan.info.pkg,
    );
    if (formatted && manifestFmt?.ok) formatted.count += manifestFmt.count;
    else if (!formatted && manifestFmt?.ok) return { formatted: manifestFmt };
  }
  return { formatted };
}

export function formatPlan(plan, dryRun) {
  const { info } = plan;
  const caps = plan.caps ?? info.capabilities ?? { js: info.stack.kind !== "drogon", cpp: info.stack.kind === "drogon" };
  const lines = [
    (dryRun ? "dry-run: " : "") + "gai init",
    "presets: " + (plan.presets?.length ? plan.presets.join(", ") : (plan.kind ?? (caps.js && caps.cpp ? "fullstack" : caps.cpp ? "cpp" : "ui"))),
    "stack: " + info.stack.kind + " (react=" + info.stack.react + " ts=" + info.stack.typescript + " vite=" + info.stack.vite + ")",
    "package manager: " + info.packageManager,
    "linter: " + (info.linter.kinds.join(", ") || "none detected"),
    "tools: " + plan.tools.join(","),
    ...(caps.js ? ["strict-react: " + plan.strictReact] : []),
    ...(caps.cpp ? ["multi-product: " + plan.multiProduct] : []),
    "burn-in: " + plan.burnIn + (plan.burnIn ? " (local-only logging to .guardrails/log.jsonl — no remote telemetry or upload; disable with --no-burn-in)" : " (disabled via --no-burn-in or config)"),
    ...(plan.local ? ["local: true (excluded via .git/info/exclude; tracked files untouched)"] : []),
    "",
  ];
  for (const item of plan.plans) {
    lines.push(item.action.padEnd(14) + " " + item.rel + (item.note ? "  (" + item.note + ")" : ""));
  }
  const deps = { ...(info.pkg?.dependencies ?? {}), ...(info.pkg?.devDependencies ?? {}) };
  if (caps.js && !deps["guard-ai"]) {
    if (plan.local) {
      lines.push("", "next: run guard-ai without touching package.json: gai check (or npx guard-ai check)");
    } else {
      const installCmd =
        info.packageManager === "pnpm"
          ? "pnpm add -D guard-ai"
          : info.packageManager === "yarn"
            ? "yarn add -D guard-ai"
            : info.packageManager === "bun"
              ? "bun add -d guard-ai"
              : "npm i -D guard-ai";
      lines.push("", `next: install guard-ai locally so CI and scripts work: ${installCmd}`);
    }
  }
  return lines.join("\n");
}

export function runInit(root, options) {
  const plan = buildPlan(root, options);
  let text = formatPlan(plan, options.dryRun);
  if (!options.dryRun) {
    const applied = applyPlan(root, plan, plan.strictReact, plan.tools);
    if (applied.formatted) {
      text += `\nformat         ${applied.formatted.label} (${applied.formatted.count} file(s), ${applied.formatted.ok ? "ok" : "skipped on error"})`;
    }
  }
  return { plan, text };
}
