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
  if (raw.dirs && typeof raw.dirs === "object") cfg.dirs = raw.dirs;
  if (raw.verify && typeof raw.verify === "object") {
    const v = {};
    if (typeof raw.verify.cmd === "string") v.cmd = raw.verify.cmd;
    if (typeof raw.verify.url === "string") v.url = raw.verify.url;
    if (typeof raw.verify.screenshot === "boolean") v.screenshot = raw.verify.screenshot;
    if (typeof raw.verify.buildDir === "string") v.buildDir = raw.verify.buildDir;
    if (typeof raw.verify.clangTidy === "boolean") v.clangTidy = raw.verify.clangTidy;
    if (typeof raw.verify.testCmd === "string") v.testCmd = raw.verify.testCmd;
    if (Object.keys(v).length) cfg.verify = v;
  }
  return cfg;
}

export async function loadUserConfig(root) {
  const rel = findConfigFile(root);
  if (!rel) return { file: null, config: {} };
  const abs = path.join(root, rel);
  const stat = fs.statSync(abs);
  const url = `${pathToFileURL(abs).href}?t=${stat.mtimeMs}`;
  const mod = await import(url);
  return { file: rel, config: normalizeLoadedConfig(mod.default ?? mod) };
}

export function readConfigSync(root) {
  const rel = findConfigFile(root);
  if (!rel) return { file: null, config: {} };
  const text = fs.readFileSync(path.join(root, rel), "utf8");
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

  const dirsBlock = text.match(/["']?dirs["']?\s*:\s*\{([\s\S]*?)\}/);
  if (dirsBlock) {
    cfg.dirs = {};
    for (const key of ["main", "preload", "renderer", "core", "hal", "infra", "platforms", "unitTests", "httpTests"]) {
      const listM = dirsBlock[1].match(new RegExp(`["']?${key}["']?\\s*:\\s*\\[([^\\]]*)\\]`));
      if (listM) cfg.dirs[key] = [...listM[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);
    }
  }

  const toolsM = text.match(/["']?tools["']?\s*:\s*\[([^\]]*)\]/);
  if (toolsM) {
    cfg.tools = [...toolsM[1].matchAll(/["']([a-z0-9_-]+)["']/gi)].map((m) => m[1].toLowerCase());
  }

  const verifyBlock = text.match(/["']?verify["']?\s*:\s*\{([\s\S]*?)\}/);
  if (verifyBlock) {
    const v = {};
    const cmdM = verifyBlock[1].match(/["']?cmd["']?\s*:\s*["']([^"']+)["']/);
    const urlM = verifyBlock[1].match(/["']?url["']?\s*:\s*["']([^"']+)["']/);
    const shotM = verifyBlock[1].match(/["']?screenshot["']?\s*:\s*(true|false)\b/);
    const buildM = verifyBlock[1].match(/["']?buildDir["']?\s*:\s*["']([^"']+)["']/);
    const tidyM = verifyBlock[1].match(/["']?clangTidy["']?\s*:\s*(true|false)\b/);
    const testM = verifyBlock[1].match(/["']?testCmd["']?\s*:\s*["']([^"']+)["']/);
    if (cmdM) v.cmd = cmdM[1];
    if (urlM) v.url = urlM[1];
    if (shotM) v.screenshot = shotM[1] === "true";
    if (buildM) v.buildDir = buildM[1];
    if (tidyM) v.clangTidy = tidyM[1] === "true";
    if (testM) v.testCmd = testM[1];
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
  dirs,
  devCmd,
  verify,
}) {
  const resolvedKind =
    typeof kind === "string" && VALID_KINDS.has(kind)
      ? kind
      : stack === "drogon" && strictReact === undefined
        ? "cpp"
        : "ui";
  const toolsJson = JSON.stringify(tools);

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
${dirsBlock ? dirsBlock + "\n" : ""}${formatVerifyLines(verifyEntries)}
};
`;
  }

  if (resolvedKind === "fullstack") {
    const verifyEntries = [
      ["cmd", verify?.cmd || devCmd || "pnpm dev"],
      ["url", verify?.url || "http://127.0.0.1:5173"],
      ["screenshot", verify?.screenshot ?? true],
      ["clangTidy", verify?.clangTidy ?? true],
    ];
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
${dirsBlock ? dirsBlock + "\n" : ""}${formatVerifyLines(verifyEntries)}
};
`;
  }

  const verifyEntries = [
    ["cmd", verify?.cmd || devCmd || "pnpm dev"],
    ["url", verify?.url || "http://127.0.0.1:5173"],
    ["screenshot", verify?.screenshot ?? true],
  ];
  const dirsBlock = dirs && typeof dirs === "object" ? formatDirsLines(dirs) : "";
  return `/** @type {import("guard-ai").UiGuardConfig} */
export default {
  kind: "ui",
  stack: ${JSON.stringify(stack)},
  tools: ${toolsJson},
  burnIn: ${Boolean(burnIn)},
  strictReact: ${Boolean(strictReact)},
  explanatoryComments: ${Boolean(explanatoryComments)},
${dirsBlock ? dirsBlock + "\n" : ""}${formatVerifyLines(verifyEntries)}
};
`;
}

export function updateConfigBurnIn(root, enabled) {
  const rel = findConfigFile(root);
  if (!rel) return false;
  const abs = path.join(root, rel);
  const text = fs.readFileSync(abs, "utf8");
  if (/["']?burnIn["']?\s*:\s*(?:true|false)\b/.test(text)) {
    const next = text.replace(/(["']?burnIn["']?\s*:\s*)(?:true|false)\b/, `$1${Boolean(enabled)}`);
    fs.writeFileSync(abs, next);
    return true;
  }
  if (/export\s+default\s+(?:defineConfig\s*\(\s*)?\{/.test(text)) {
    const next = text.replace(
      /(export\s+default\s+(?:defineConfig\s*\(\s*)?\{)/,
      `$1\n  burnIn: ${Boolean(enabled)},`,
    );
    fs.writeFileSync(abs, next);
    return true;
  }
  return false;
}
