import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const CONFIG_FILES = [
  "guard.config.mjs",
  "guard.config.js",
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

function normalizeLoadedConfig(raw) {
  if (!raw || typeof raw !== "object") return {};
  const cfg = {};
  if (typeof raw.kind === "string" && VALID_KINDS.has(raw.kind.toLowerCase())) {
    cfg.kind = raw.kind.toLowerCase();
  }
  if (typeof raw.stack === "string") cfg.stack = raw.stack;
  if (Array.isArray(raw.tools)) cfg.tools = raw.tools.map((t) => String(t).trim().toLowerCase()).filter(Boolean);
  else if (typeof raw.tools === "string") {
    cfg.tools = raw.tools.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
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
  if (Array.isArray(raw.ignores)) cfg.ignores = raw.ignores.map((x) => String(x).trim()).filter(Boolean);
  if (raw.dirs && typeof raw.dirs === "object") cfg.dirs = raw.dirs;
  if (raw.electronLayout && typeof raw.electronLayout === "object") cfg.electronLayout = raw.electronLayout;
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
    if (typeof raw.verify.evidenceDir === "string" && raw.verify.evidenceDir.trim()) v.evidenceDir = raw.verify.evidenceDir.trim();
    if (typeof raw.verify.doctorCmd === "string" && raw.verify.doctorCmd.trim()) v.doctorCmd = raw.verify.doctorCmd.trim();
    if (typeof raw.verify.screenshotCmd === "string" && raw.verify.screenshotCmd.trim()) v.screenshotCmd = raw.verify.screenshotCmd.trim();
    if (typeof raw.verify.buildDir === "string") v.buildDir = raw.verify.buildDir;
    if (typeof raw.verify.clangTidy === "boolean") v.clangTidy = raw.verify.clangTidy;
    if (typeof raw.verify.testCmd === "string") v.testCmd = raw.verify.testCmd;
    if (Object.keys(v).length) cfg.verify = v;
  }
  return cfg;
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
  "kind",
  "stack",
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
    if (KNOWN_CONFIG_KEYS.has(key)) continue;
    const suggestion = findClosestKey(key);
    warnings.push(
      suggestion
        ? `unknown config key '${key}' (did you mean '${suggestion}'?)`
        : `unknown config key '${key}'`,
    );
  }
  return warnings;
}

export async function loadUserConfig(root) {
  const rel = findConfigFile(root);
  if (!rel) return { file: null, config: {}, warnings: [] };
  const abs = path.join(root, rel);
  const stat = fs.statSync(abs);
  loadSeq += 1;
  const url = `${pathToFileURL(abs).href}?t=${stat.mtimeMs}&n=${loadSeq}`;
  const mod = await import(url);
  const raw = mod.default ?? mod;
  return { file: rel, config: normalizeLoadedConfig(raw), warnings: collectUnknownKeyWarnings(raw) };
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

export function patchConfigBooleans(text, updates) {
  let next = text;
  const changed = [];
  for (const [key, value] of Object.entries(updates)) {
    if (typeof value !== "boolean") continue;
    const keyRe = new RegExp(`(["']?${key}["']?\\s*:\\s*)(?:true|false)\\b`);
    if (keyRe.test(next)) {
      const updated = next.replace(keyRe, `$1${value}`);
      if (updated !== next) {
        next = updated;
        changed.push(key);
      }
      continue;
    }
    const exportRe = /(export\s+default\s+(?:defineConfig\s*\(\s*)?\{)/;
    if (exportRe.test(next)) {
      next = next.replace(exportRe, `$1\n  ${key}: ${value},`);
      changed.push(key);
      continue;
    }
    return { ok: false, text, changed: [], failedKey: key };
  }
  return { ok: true, text: next, changed };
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
