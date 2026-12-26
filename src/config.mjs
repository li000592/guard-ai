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

function normalizeLoadedConfig(raw) {
  if (!raw || typeof raw !== "object") return {};
  const cfg = {};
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
    cfg.verify = {};
    if (typeof raw.verify.cmd === "string") cfg.verify.cmd = raw.verify.cmd;
    if (typeof raw.verify.url === "string") cfg.verify.url = raw.verify.url;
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
    const cmdM = verifyBlock[1].match(/["']?cmd["']?\s*:\s*["']([^"']+)["']/);
    const urlM = verifyBlock[1].match(/["']?url["']?\s*:\s*["']([^"']+)["']/);
    if (cmdM || urlM) {
      cfg.verify = {};
      if (cmdM) cfg.verify.cmd = cmdM[1];
      if (urlM) cfg.verify.url = urlM[1];
    }
  }

  return { file: rel, config: cfg };
}

export function renderConfigSource({ stack, tools, burnIn, strictReact, explanatoryComments, multiProduct, dirs, devCmd }) {
  const toolsJson = JSON.stringify(tools);
  const extra = [];
  if (stack === "drogon") extra.push(`  multiProduct: ${Boolean(multiProduct)},`);
  if (dirs && typeof dirs === "object" && Object.keys(dirs).length) {
    extra.push(`  dirs: ${JSON.stringify(dirs)},`);
  }
  return `/** @type {import("guard-ai").GuardConfig} */
export default {
  stack: ${JSON.stringify(stack)},
  tools: ${toolsJson},
  burnIn: ${Boolean(burnIn)},
  strictReact: ${Boolean(strictReact)},
  explanatoryComments: ${Boolean(explanatoryComments)},
${extra.length ? extra.join("\n") + "\n" : ""}  verify: {
    cmd: ${JSON.stringify(devCmd || "pnpm dev")},
    url: "http://127.0.0.1:5173",
  },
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
