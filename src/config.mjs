import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isKnownGuardrailsRule } from "./rules-preset.mjs";

export const CONFIG_FILES = [
  "guard.config.ts",
  "guard.config.mjs",
  "guard.config.js",
  "guardrails.config.ts",
  "guardrails.config.mjs",
  "guardrails.config.js",
];

export function findConfigFile(root) {
  for (const name of CONFIG_FILES) {
    if (fs.existsSync(path.join(root, name))) return name;
  }
  return null;
}

const VALID_KINDS = new Set(["ui", "cpp", "fullstack"]);
const VALID_LEVELS = new Set(["essential", "recommended", "strict"]);
const VALID_CI_MODES = new Set(["github", "none"]);

function dedupeStrings(items) {
  const out = [];
  const seen = new Set();
  for (const item of items) {
    const v = String(item).trim();
    if (v && !seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

function flattenExtends(entries, out = []) {
  if (!entries) return out;
  const list = Array.isArray(entries) ? entries : [entries];
  for (const entry of list) {
    if (!entry) continue;
    if (Array.isArray(entry)) {
      flattenExtends(entry, out);
    } else if (typeof entry === "object") {
      if (entry.extends) flattenExtends(entry.extends, out);
      out.push(entry);
    }
  }
  return out;
}

function normalizeSingleLayer(raw) {
  if (!raw || typeof raw !== "object") return {};
  const cfg = {};
  if (typeof raw.kind === "string" && VALID_KINDS.has(raw.kind.toLowerCase())) {
    cfg.kind = raw.kind.toLowerCase();
  }
  if (typeof raw.stack === "string" && raw.stack.trim()) cfg.stack = raw.stack.trim().toLowerCase();
  if (typeof raw.ci === "string" && VALID_CI_MODES.has(raw.ci.toLowerCase())) {
    cfg.ci = raw.ci.toLowerCase();
  }
  if (Array.isArray(raw.tools)) cfg.tools = raw.tools.map((t) => String(t).trim().toLowerCase()).filter(Boolean);
  else if (typeof raw.tools === "string") {
    cfg.tools = raw.tools.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  }
  if (raw.agents && typeof raw.agents === "object") {
    const ag = {};
    if (Array.isArray(raw.agents.tools)) {
      ag.tools = raw.agents.tools.map((t) => String(t).trim().toLowerCase()).filter(Boolean);
    } else if (typeof raw.agents.tools === "string") {
      ag.tools = raw.agents.tools.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
    }
    if (typeof raw.agents.compact === "boolean") ag.compact = raw.agents.compact;
    if (Object.keys(ag).length) cfg.agents = ag;
    if (ag.tools && !cfg.tools) cfg.tools = ag.tools;
    if (typeof ag.compact === "boolean" && cfg.compactAgents === undefined) cfg.compactAgents = ag.compact;
  }
  if (typeof raw.burnIn === "boolean") cfg.burnIn = raw.burnIn;
  if (typeof raw.strictReact === "boolean") cfg.strictReact = raw.strictReact;
  if (typeof raw.strict === "boolean") cfg.strict = raw.strict;
  if (typeof raw.explanatoryComments === "boolean") cfg.explanatoryComments = raw.explanatoryComments;
  if (typeof raw.multiProduct === "boolean") cfg.multiProduct = raw.multiProduct;
  if (typeof raw.openwrt === "boolean") cfg.openwrt = raw.openwrt;
  if (typeof raw.compactAgents === "boolean") cfg.compactAgents = raw.compactAgents;
  if (typeof raw.uiDir === "string" && raw.uiDir.trim()) cfg.uiDir = raw.uiDir.trim();
  if (typeof raw.cppDir === "string" && raw.cppDir.trim()) cfg.cppDir = raw.cppDir.trim();
  if (typeof raw.lintCmd === "string" && raw.lintCmd.trim()) cfg.lintCmd = raw.lintCmd.trim();
  if (Array.isArray(raw.ignores)) cfg.ignores = dedupeStrings(raw.ignores);
  if (raw.lint && typeof raw.lint === "object") {
    const lt = {};
    if (typeof raw.lint.level === "string" && VALID_LEVELS.has(raw.lint.level.toLowerCase())) {
      lt.level = raw.lint.level.toLowerCase();
    }
    if (raw.lint.rules && typeof raw.lint.rules === "object" && !Array.isArray(raw.lint.rules)) {
      lt.rules = { ...raw.lint.rules };
    }
    if (Array.isArray(raw.lint.ignores)) lt.ignores = dedupeStrings(raw.lint.ignores);
    if (typeof raw.lint.cmd === "string" && raw.lint.cmd.trim()) lt.cmd = raw.lint.cmd.trim();
    if (Object.keys(lt).length) cfg.lint = lt;
    if (lt.cmd && !cfg.lintCmd) cfg.lintCmd = lt.cmd;
    if (lt.ignores) cfg.ignores = dedupeStrings([...(cfg.ignores ?? []), ...lt.ignores]);
  }
  if (raw.dirs && typeof raw.dirs === "object") cfg.dirs = { ...raw.dirs };
  if (raw.electronLayout && typeof raw.electronLayout === "object") cfg.electronLayout = { ...raw.electronLayout };
  if (raw.integrity && typeof raw.integrity === "object") {
    const ig = {};
    if (typeof raw.integrity.base === "string" && raw.integrity.base.trim()) ig.base = raw.integrity.base.trim();
    if (typeof raw.integrity.strictCi === "boolean") ig.strictCi = raw.integrity.strictCi;
    if (Object.keys(ig).length) cfg.integrity = ig;
  }
  if (raw.verify && typeof raw.verify === "object") {
    const v = {};
    if (typeof raw.verify.cmd === "string") v.cmd = raw.verify.cmd;
    if (typeof raw.verify.url === "string") v.url = raw.verify.url;
    if (typeof raw.verify.screenshot === "boolean") v.screenshot = raw.verify.screenshot;
    if (typeof raw.verify.evidenceDir === "string" && raw.verify.evidenceDir.trim()) {
      v.evidenceDir = raw.verify.evidenceDir.trim();
    } else if (typeof raw.verify.evidence === "string" && raw.verify.evidence.trim()) {
      v.evidenceDir = raw.verify.evidence.trim();
    }
    if (typeof raw.verify.run === "string" && raw.verify.run.trim()) {
      v.run = raw.verify.run.trim();
    }
    if (typeof raw.verify.doctorCmd === "string" && raw.verify.doctorCmd.trim()) {
      v.doctorCmd = raw.verify.doctorCmd.trim();
    } else if (v.run && !v.run.includes("{feature}")) {
      v.doctorCmd = v.run;
    }
    if (typeof raw.verify.features === "string" && raw.verify.features.trim()) {
      v.features = raw.verify.features.trim();
    }
    if (typeof raw.verify.screenshotCmd === "string" && raw.verify.screenshotCmd.trim()) {
      v.screenshotCmd = raw.verify.screenshotCmd.trim();
    }
    if (typeof raw.verify.buildDir === "string") v.buildDir = raw.verify.buildDir;
    if (typeof raw.verify.clangTidy === "boolean") v.clangTidy = raw.verify.clangTidy;
    if (typeof raw.verify.testCmd === "string") v.testCmd = raw.verify.testCmd;
    if (Object.keys(v).length) cfg.verify = v;
  }
  return cfg;
}

export function resolveComposedConfig(raw) {
  if (!raw || typeof raw !== "object") return { config: {}, sources: {} };
  const presets = flattenExtends(raw.extends);
  const layers = [
    ...presets.map((p, idx) => ({
      label: typeof p.__preset === "string" && p.__preset ? `preset:${p.__preset}` : `extends[${idx}]`,
      data: normalizeSingleLayer(p),
    })),
    { label: "config", data: normalizeSingleLayer(raw) },
  ];

  const merged = {};
  const sources = {};
  const seenPresetKinds = new Set();

  for (const { label, data } of layers) {
    if (label !== "config" && data.kind) seenPresetKinds.add(data.kind);
    for (const [key, val] of Object.entries(data)) {
      if (val === undefined) continue;
      if (key === "ignores") {
        merged.ignores = dedupeStrings([...(merged.ignores ?? []), ...val]);
        sources.ignores = label;
      } else if (key === "lint") {
        merged.lint = {
          ...(merged.lint ?? {}),
          ...val,
          ...(merged.lint?.rules || val.rules
            ? { rules: { ...(merged.lint?.rules ?? {}), ...(val.rules ?? {}) } }
            : {}),
          ...(merged.lint?.ignores || val.ignores
            ? { ignores: dedupeStrings([...(merged.lint?.ignores ?? []), ...(val.ignores ?? [])]) }
            : {}),
        };
        sources.lint = label;
      } else if (key === "verify" || key === "integrity" || key === "agents" || key === "dirs" || key === "electronLayout") {
        merged[key] = { ...(merged[key] ?? {}), ...val };
        sources[key] = label;
      } else {
        merged[key] = val;
        sources[key] = label;
      }
    }
  }

  // If presets combine UI and C++ and root config did not explicitly specify `kind`, promote to `fullstack`.
  if (sources.kind !== "config" && seenPresetKinds.has("ui") && seenPresetKinds.has("cpp")) {
    merged.kind = "fullstack";
    sources.kind = "extends:combined";
  }

  // Sync grouped lint.level <-> strict flag when strict was not explicitly set.
  if (merged.lint?.level === "strict" && merged.strict === undefined) {
    merged.strict = true;
  } else if (merged.lint?.level === "essential" && merged.strict === undefined) {
    merged.strict = false;
  }

  return { config: merged, sources };
}

function normalizeLoadedConfig(raw) {
  return resolveComposedConfig(raw).config;
}

let loadSeq = 0;

function stripJsComments(text) {
  let out = "";
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < text.length) {
        out += next;
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 1;
      while (i + 1 < text.length && text[i + 1] !== "\n" && text[i + 1] !== "\r") {
        i += 1;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 1;
      let newlines = "";
      while (i + 1 < text.length) {
        i += 1;
        if (text[i] === "\n") newlines += "\n";
        if (text[i] === "*" && text[i + 1] === "/") {
          i += 1;
          break;
        }
      }
      out += newlines || " ";
      continue;
    }
    out += ch;
  }
  return out;
}

const KNOWN_CONFIG_KEYS = new Set([
  "extends",
  "__preset",
  "kind",
  "stack",
  "ci",
  "lint",
  "agents",
  "tools",
  "burnIn",
  "strictReact",
  "strict",
  "explanatoryComments",
  "multiProduct",
  "compactAgents",
  "uiDir",
  "cppDir",
  "lintCmd",
  "ignores",
  "dirs",
  "electronLayout",
  "verify",
  "integrity",
  "openwrt",
]);

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function findClosestKey(key) {
  let best = null;
  let bestDist = Infinity;
  const lower = key.toLowerCase();
  for (const candidate of KNOWN_CONFIG_KEYS) {
    if (candidate === "__preset") continue;
    const dist = levenshtein(lower, candidate.toLowerCase());
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best && bestDist <= 3 ? best : null;
}

const NESTED_KNOWN_KEYS = {
  lint: new Set(["level", "rules", "ignores", "cmd"]),
  verify: new Set(["cmd", "url", "screenshot", "evidenceDir", "evidence", "doctorCmd", "run", "features", "screenshotCmd", "buildDir", "clangTidy", "testCmd"]),
  integrity: new Set(["base", "strictCi"]),
  agents: new Set(["tools", "compact"]),
};

function findClosestInSet(key, candidates) {
  let best = null;
  let bestDist = Infinity;
  const lower = key.toLowerCase();
  for (const candidate of candidates) {
    if (candidate === "__preset") continue;
    const dist = levenshtein(lower, candidate.toLowerCase());
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best && bestDist <= 3 ? best : null;
}

export function collectUnknownKeyWarnings(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const warnings = [];
  for (const key of Object.keys(raw)) {
    if (!KNOWN_CONFIG_KEYS.has(key)) {
      const suggestion = findClosestKey(key);
      warnings.push(
        suggestion
          ? `unknown config key '${key}' (did you mean '${suggestion}'?)`
          : `unknown config key '${key}'`,
      );
      continue;
    }
    const nested = NESTED_KNOWN_KEYS[key];
    if (nested && raw[key] && typeof raw[key] === "object" && !Array.isArray(raw[key])) {
      for (const subKey of Object.keys(raw[key])) {
        if (!nested.has(subKey)) {
          const suggestion = findClosestInSet(subKey, nested);
          warnings.push(
            suggestion
              ? `unknown config key '${key}.${subKey}' (did you mean '${key}.${suggestion}'?)`
              : `unknown config key '${key}.${subKey}'`,
          );
        }
      }
    }
  }
  if (raw.kind !== undefined && (typeof raw.kind !== "string" || !VALID_KINDS.has(raw.kind.toLowerCase()))) {
    warnings.push(`invalid kind '${String(raw.kind)}' (expected: ui, cpp, fullstack)`);
  }
  if (raw.ci !== undefined && (typeof raw.ci !== "string" || !VALID_CI_MODES.has(raw.ci.toLowerCase()))) {
    warnings.push(`invalid ci '${String(raw.ci)}' (expected: github, none)`);
  }
  if (raw.lint && typeof raw.lint === "object") {
    if (raw.lint.level !== undefined && (typeof raw.lint.level !== "string" || !VALID_LEVELS.has(raw.lint.level.toLowerCase()))) {
      warnings.push(`invalid lint.level '${String(raw.lint.level)}' (expected: essential, recommended, strict)`);
    }
    if (raw.lint.rules && typeof raw.lint.rules === "object" && !Array.isArray(raw.lint.rules)) {
      for (const ruleId of Object.keys(raw.lint.rules)) {
        if (!isKnownGuardrailsRule(ruleId)) {
          warnings.push(`unknown lint rule '${ruleId}'`);
        }
      }
    }
  }
  return warnings;
}

export async function loadUserConfig(root) {
  const rel = findConfigFile(root);
  if (!rel) return { file: null, config: {}, sources: {}, warnings: [] };
  const abs = path.join(root, rel);
  const stat = fs.statSync(abs);
  loadSeq += 1;
  const url = `${pathToFileURL(abs).href}?t=${stat.mtimeMs}&n=${loadSeq}`;
  let mod;
  try {
    mod = await import(url);
  } catch (err) {
    if (rel.endsWith(".ts") && err?.code === "ERR_UNKNOWN_FILE_EXTENSION") {
      throw new Error(
        `Loading ${rel} requires Node.js >= 22.18 (native TypeScript execution) or rename it to guard.config.mjs.`,
      );
    }
    throw err;
  }
  const raw = mod.default ?? mod;
  const { config, sources } = resolveComposedConfig(raw);
  return { file: rel, config, sources, warnings: collectUnknownKeyWarnings(raw) };
}

function parseQuotedString(token) {
  if (!token || token.length < 2) return null;
  if (token[0] === '"') {
    try {
      return JSON.parse(token);
    } catch {
      return token.slice(1, -1).replace(/\\(["\\])/g, "$1");
    }
  }
  if (token[0] === "'") {
    return token.slice(1, -1).replace(/\\(['\\])/g, "$1");
  }
  return null;
}

const STRING_LITERAL_SRC = `(?:"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*')`;

function readStringProp(text, key) {
  const m = text.match(new RegExp(`["']?${key}["']?\\s*:\\s*(${STRING_LITERAL_SRC})`));
  return m ? parseQuotedString(m[1]) : null;
}

function readStringArrayProp(text, key) {
  const m = text.match(new RegExp(`["']?${key}["']?\\s*:\\s*\\[([^\\]]*)\\]`));
  if (!m) return null;
  const items = [];
  for (const hit of m[1].matchAll(new RegExp(STRING_LITERAL_SRC, "g"))) {
    const parsed = parseQuotedString(hit[0]);
    if (parsed !== null) items.push(parsed);
  }
  return items;
}

/** @deprecated Prefer async loadUserConfig(root). */
export function readConfigSync(root) {
  const rel = findConfigFile(root);
  if (!rel) return { file: null, config: {} };
  const text = stripJsComments(fs.readFileSync(path.join(root, rel), "utf8"));
  const cfg = {};

  const kindM = text.match(/["']?kind["']?\s*:\s*["']([a-z0-9_-]+)["']/i);
  if (kindM && VALID_KINDS.has(kindM[1].toLowerCase())) cfg.kind = kindM[1].toLowerCase();

  const stackM = text.match(/["']?stack["']?\s*:\s*["']([a-z0-9_-]+)["']/i);
  if (stackM) cfg.stack = stackM[1].toLowerCase();

  const burnM = text.match(/["']?burnIn["']?\s*:\s*(true|false)\b/);
  if (burnM) cfg.burnIn = burnM[1] === "true";

  const strictM = text.match(/["']?strictReact["']?\s*:\s*(true|false)\b/);
  if (strictM) cfg.strictReact = strictM[1] === "true";

  const strictPresetM = text.match(/["']?strict["']?\s*:\s*(true|false)\b/);
  if (strictPresetM) cfg.strict = strictPresetM[1] === "true";

  const commentsM = text.match(/["']?explanatoryComments["']?\s*:\s*(true|false)\b/);
  if (commentsM) cfg.explanatoryComments = commentsM[1] === "true";

  const multiM = text.match(/["']?multiProduct["']?\s*:\s*(true|false)\b/);
  if (multiM) cfg.multiProduct = multiM[1] === "true";

  const openwrtM = text.match(/["']?openwrt["']?\s*:\s*(true|false)\b/);
  if (openwrtM) cfg.openwrt = openwrtM[1] === "true";

  const compactM = text.match(/["']?compactAgents["']?\s*:\s*(true|false)\b/);
  if (compactM) cfg.compactAgents = compactM[1] === "true";

  const integrityBlock = text.match(/["']?integrity["']?\s*:\s*\{([\s\S]*?)\}/);
  if (integrityBlock) {
    const ig = {};
    const base = readStringProp(integrityBlock[1], "base");
    const strictCiM = integrityBlock[1].match(/["']?strictCi["']?\s*:\s*(true|false)\b/);
    if (base) ig.base = base;
    if (strictCiM) ig.strictCi = strictCiM[1] === "true";
    if (Object.keys(ig).length) cfg.integrity = ig;
  }

  const uiDir = readStringProp(text, "uiDir");
  if (uiDir) cfg.uiDir = uiDir;

  const cppDir = readStringProp(text, "cppDir");
  if (cppDir) cfg.cppDir = cppDir;

  const lintCmd = readStringProp(text, "lintCmd");
  if (lintCmd) cfg.lintCmd = lintCmd;

  const ignores = readStringArrayProp(text, "ignores");
  if (ignores) cfg.ignores = ignores;

  const dirsBlock = text.match(/["']?dirs["']?\s*:\s*\{([\s\S]*?)\}/);
  if (dirsBlock) {
    cfg.dirs = {};
    for (const key of ["main", "preload", "renderer", "core", "hal", "infra", "platforms", "unitTests", "httpTests"]) {
      const list = readStringArrayProp(dirsBlock[1], key);
      if (list) cfg.dirs[key] = list;
    }
  }

  const electronBlock = text.match(/["']?electronLayout["']?\s*:\s*\{([\s\S]*?)\}/);
  if (electronBlock) {
    cfg.electronLayout = {};
    for (const key of ["main", "preload", "renderer"]) {
      const list = readStringArrayProp(electronBlock[1], key);
      if (list) cfg.electronLayout[key] = list;
    }
  }

  const toolsM = text.match(/["']?tools["']?\s*:\s*\[([^\]]*)\]/);
  if (toolsM) {
    cfg.tools = [...toolsM[1].matchAll(/["']([a-z0-9_-]+)["']/gi)].map((m) => m[1].toLowerCase());
  }

  const verifyBlock = text.match(/["']?verify["']?\s*:\s*\{([\s\S]*?)\}/);
  if (verifyBlock) {
    const v = {};
    const cmd = readStringProp(verifyBlock[1], "cmd");
    const url = readStringProp(verifyBlock[1], "url");
    const shotM = verifyBlock[1].match(/["']?screenshot["']?\s*:\s*(true|false)\b/);
    const evDir = readStringProp(verifyBlock[1], "evidenceDir");
    const docCmd = readStringProp(verifyBlock[1], "doctorCmd");
    const shotCmd = readStringProp(verifyBlock[1], "screenshotCmd");
    const buildDir = readStringProp(verifyBlock[1], "buildDir");
    const tidyM = verifyBlock[1].match(/["']?clangTidy["']?\s*:\s*(true|false)\b/);
    const testCmd = readStringProp(verifyBlock[1], "testCmd");
    if (cmd) v.cmd = cmd;
    if (url) v.url = url;
    if (shotM) v.screenshot = shotM[1] === "true";
    if (evDir) v.evidenceDir = evDir;
    if (docCmd) v.doctorCmd = docCmd;
    if (shotCmd) v.screenshotCmd = shotCmd;
    if (buildDir) v.buildDir = buildDir;
    if (tidyM) v.clangTidy = tidyM[1] === "true";
    if (testCmd) v.testCmd = testCmd;
    if (Object.keys(v).length) cfg.verify = v;
  }

  return { file: rel, config: cfg };
}

function formatDirsLines(dirs) {
  const entries = Object.entries(dirs).filter(([, value]) => Array.isArray(value) && value.length);
  if (!entries.length) return "";
  return [
    "  dirs: {",
    ...entries.map(([key, value]) => `    ${key}: ${JSON.stringify(value)},`),
    "  },",
  ].join("\n");
}

function formatVerifyLines(verifyEntries) {
  return [
    "  verify: {",
    ...verifyEntries.map(([key, value]) => `    ${key}: ${JSON.stringify(value)},`),
    "  },",
  ].join("\n");
}

export function renderConfigSource({
  kind,
  stack,
  tools,
  burnIn,
  strictReact,
  explanatoryComments,
  multiProduct,
  level,
  uiDir,
  cppDir,
  dirs,
  electronLayout,
  ignores,
  lintCmd,
  compactAgents,
  devCmd,
  devUrl,
  verify,
}) {
  const resolvedKind =
    typeof kind === "string" && VALID_KINDS.has(kind)
      ? kind
      : stack === "drogon" && strictReact === undefined
        ? "cpp"
        : "ui";
  const toolsJson = JSON.stringify(tools);
  const resolvedUrl = verify?.url || devUrl || "http://127.0.0.1:5173";
  const commonExtras = [];
  if (level === "essential" || level === "strict") commonExtras.push(`  lint: { level: ${JSON.stringify(level)} },`);
  if (Array.isArray(ignores) && ignores.length) commonExtras.push(`  ignores: ${JSON.stringify(ignores)},`);
  if (lintCmd) commonExtras.push(`  lintCmd: ${JSON.stringify(lintCmd)},`);
  if (compactAgents) commonExtras.push(`  compactAgents: true,`);
  const electronBlock =
    electronLayout && typeof electronLayout === "object"
      ? formatDirsLines(electronLayout).replace(/^  dirs:/, "  electronLayout:")
      : "";

  if (resolvedKind === "cpp") {
    const verifyEntries = [["clangTidy", verify?.clangTidy ?? true]];
    if (verify?.buildDir) verifyEntries.push(["buildDir", verify.buildDir]);
    if (verify?.testCmd) verifyEntries.push(["testCmd", verify.testCmd]);
    const dirsBlock = dirs && typeof dirs === "object" ? formatDirsLines(dirs) : "";
    return `/** @type {import("guard-ai").DrogonGuardConfig} */
export default {
  kind: "cpp",
  stack: ${JSON.stringify(stack)},
  tools: ${toolsJson},
  burnIn: ${Boolean(burnIn)},
  multiProduct: ${Boolean(multiProduct)},
${commonExtras.length ? commonExtras.join("\n") + "\n" : ""}${dirsBlock ? dirsBlock + "\n" : ""}${formatVerifyLines(verifyEntries)}
};
`;
  }

  if (resolvedKind === "fullstack") {
    const fullExtras = [];
    if (uiDir && uiDir !== ".") fullExtras.push(`  uiDir: ${JSON.stringify(uiDir)},`);
    if (cppDir && cppDir !== ".") fullExtras.push(`  cppDir: ${JSON.stringify(cppDir)},`);
    const verifyEntries = [
      ["cmd", verify?.cmd || devCmd || "pnpm dev"],
      ["url", resolvedUrl],
      ["screenshot", verify?.screenshot ?? true],
      ["clangTidy", verify?.clangTidy ?? true],
    ];
    if (verify?.evidenceDir) verifyEntries.push(["evidenceDir", verify.evidenceDir]);
    if (verify?.doctorCmd) verifyEntries.push(["doctorCmd", verify.doctorCmd]);
    if (verify?.screenshotCmd) verifyEntries.push(["screenshotCmd", verify.screenshotCmd]);
    if (verify?.buildDir) verifyEntries.push(["buildDir", verify.buildDir]);
    if (verify?.testCmd) verifyEntries.push(["testCmd", verify.testCmd]);
    const dirsBlock = dirs && typeof dirs === "object" ? formatDirsLines(dirs) : "";
    return `/** @type {import("guard-ai").FullstackGuardConfig} */
export default {
  kind: "fullstack",
  stack: ${JSON.stringify(stack)},
  tools: ${toolsJson},
  burnIn: ${Boolean(burnIn)},
  strictReact: ${Boolean(strictReact)},
  explanatoryComments: ${Boolean(explanatoryComments)},
  multiProduct: ${Boolean(multiProduct)},
${fullExtras.length ? fullExtras.join("\n") + "\n" : ""}${commonExtras.length ? commonExtras.join("\n") + "\n" : ""}${electronBlock ? electronBlock + "\n" : ""}${dirsBlock ? dirsBlock + "\n" : ""}${formatVerifyLines(verifyEntries)}
};
`;
  }

  const verifyEntries = [
    ["cmd", verify?.cmd || devCmd || "pnpm dev"],
    ["url", resolvedUrl],
    ["screenshot", verify?.screenshot ?? true],
  ];
  if (verify?.evidenceDir) verifyEntries.push(["evidenceDir", verify.evidenceDir]);
  if (verify?.doctorCmd) verifyEntries.push(["doctorCmd", verify.doctorCmd]);
  if (verify?.screenshotCmd) verifyEntries.push(["screenshotCmd", verify.screenshotCmd]);
  const dirsBlock = dirs && typeof dirs === "object" ? formatDirsLines(dirs) : "";
  return `/** @type {import("guard-ai").UiGuardConfig} */
export default {
  kind: "ui",
  stack: ${JSON.stringify(stack)},
  tools: ${toolsJson},
  burnIn: ${Boolean(burnIn)},
  strictReact: ${Boolean(strictReact)},
  explanatoryComments: ${Boolean(explanatoryComments)},
${commonExtras.length ? commonExtras.join("\n") + "\n" : ""}${electronBlock ? electronBlock + "\n" : ""}${dirsBlock ? dirsBlock + "\n" : ""}${formatVerifyLines(verifyEntries)}
};
`;
}

function findExportObjectOpenBrace(text) {
  let quote = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (quote) {
      if (ch === "\\" && i + 1 < text.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 1;
      while (i + 1 < text.length && text[i + 1] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 1;
      while (i + 1 < text.length) {
        i += 1;
        if (text[i] === "*" && text[i + 1] === "/") {
          i += 1;
          break;
        }
      }
      continue;
    }
    if (ch === "e" && text.slice(i, i + 6) === "export" && (i === 0 || !/[A-Za-z0-9_$]/.test(text[i - 1]))) {
      const slice = text.slice(i);
      const m = slice.match(/^export\s+default\s+(?:defineConfig\s*\(\s*)?\{/);
      if (m) return i + m[0].length - 1;
    }
  }
  return -1;
}

function findTopLevelBooleanValueSpan(text, openBraceIdx, key) {
  let depth = 0;
  let quote = null;
  for (let i = openBraceIdx; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (quote) {
      if (ch === "\\" && i + 1 < text.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 1;
      while (i + 1 < text.length && text[i + 1] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 1;
      while (i + 1 < text.length) {
        i += 1;
        if (text[i] === "*" && text[i + 1] === "/") {
          i += 1;
          break;
        }
      }
      continue;
    }
    if (ch === "{") {
      depth += 1;
      continue;
    }
    if (ch === "}") {
      depth -= 1;
      if (depth <= 0) return null;
      continue;
    }
    if (depth === 1) {
      if (ch === "'" || ch === '"') {
        let j = i + 1;
        let rawKey = "";
        while (j < text.length && text[j] !== ch) {
          if (text[j] === "\\" && j + 1 < text.length) j += 1;
          rawKey += text[j];
          j += 1;
        }
        if (j < text.length && text[j] === ch && rawKey === key) {
          const rest = text.slice(j + 1);
          const m = rest.match(/^(\s*:\s*)(true|false)\b/);
          if (m) return { start: j + 1 + m[1].length, end: j + 1 + m[1].length + m[2].length };
        }
        i = j;
        continue;
      }
      if (/[A-Za-z_$]/.test(ch) && (i === openBraceIdx + 1 || !/[A-Za-z0-9_$]/.test(text[i - 1]))) {
        let j = i;
        while (j < text.length && /[A-Za-z0-9_$]/.test(text[j])) j += 1;
        const ident = text.slice(i, j);
        if (ident === key) {
          const rest = text.slice(j);
          const m = rest.match(/^(\s*:\s*)(true|false)\b/);
          if (m) return { start: j + m[1].length, end: j + m[1].length + m[2].length };
        }
        i = j - 1;
        continue;
      }
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
    }
  }
  return null;
}

export function patchConfigBooleans(text, updates) {
  let next = text;
  const changed = [];
  for (const [key, value] of Object.entries(updates)) {
    if (typeof value !== "boolean") continue;
    const openBrace = findExportObjectOpenBrace(next);
    if (openBrace < 0) {
      return { ok: false, text, changed: [], failedKey: key };
    }
    const span = findTopLevelBooleanValueSpan(next, openBrace, key);
    if (span) {
      const currentVal = next.slice(span.start, span.end);
      if (currentVal !== String(value)) {
        next = next.slice(0, span.start) + String(value) + next.slice(span.end);
        changed.push(key);
      }
      continue;
    }
    next = next.slice(0, openBrace + 1) + `\n  ${key}: ${value},` + next.slice(openBrace + 1);
    changed.push(key);
  }
  return { ok: true, text: next, changed };
}

export function patchConfigLintLevel(text, level) {
  if (!VALID_LEVELS.has(level)) return { ok: false, text, changed: false };
  const openBrace = findExportObjectOpenBrace(text);
  if (openBrace < 0) return { ok: false, text, changed: false };
  const levelRe = /(\blint\s*:\s*\{[^}]*?\blevel\s*:\s*)(["'])(?:essential|recommended|strict)\2/;
  if (levelRe.test(text.slice(openBrace))) {
    const head = text.slice(0, openBrace);
    const tail = text.slice(openBrace);
    const nextTail = tail.replace(levelRe, `$1${JSON.stringify(level)}`);
    return { ok: true, text: head + nextTail, changed: nextTail !== tail };
  }
  const lintObjRe = /(\blint\s*:\s*\{)/;
  if (lintObjRe.test(text.slice(openBrace))) {
    const head = text.slice(0, openBrace);
    const tail = text.slice(openBrace);
    const nextTail = tail.replace(lintObjRe, `$1 level: ${JSON.stringify(level)},`);
    return { ok: true, text: head + nextTail, changed: true };
  }
  const next = text.slice(0, openBrace + 1) + `\n  lint: { level: ${JSON.stringify(level)} },` + text.slice(openBrace + 1);
  return { ok: true, text: next, changed: true };
}

export function updateConfigBurnIn(root, enabled) {
  const rel = findConfigFile(root);
  if (!rel) return false;
  const abs = path.join(root, rel);
  const text = fs.readFileSync(abs, "utf8");
  const patched = patchConfigBooleans(text, { burnIn: Boolean(enabled) });
  if (!patched.ok) return false;
  if (patched.text !== text) fs.writeFileSync(abs, patched.text);
  return true;
}
