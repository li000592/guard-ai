import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isKnownGuardrailsRule, normalizeRuleId } from "./rules-preset.mjs";
import { validateCustomRuleSchemas } from "./custom-rules.mjs";
import { PRESET_NAMES, resolvePreset } from "./presets.mjs";
import { exists, findGitRoot, realPath } from "./detect.mjs";
import { SKILL_IDS } from "./prompts.mjs";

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

export function normalizeSkillsDir(value) {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw) return null;
  if (path.isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw)) {
    throw new Error(`Invalid agents.skillsDir '${raw}': must be a relative path inside the repository.`);
  }
  const norm = raw.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
  if (!norm || norm === ".") {
    throw new Error(`Invalid agents.skillsDir '${raw}': must point to a subdirectory inside the repository.`);
  }
  const parts = norm.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) {
    throw new Error(`Invalid agents.skillsDir '${raw}': path traversal ('..') is not allowed.`);
  }
  return norm;
}

function hasDirInRepoOrGitRoot(root, rel) {
  const start = realPath(root);
  if (exists(path.join(start, rel))) return true;
  const gitRoot = findGitRoot(start);
  if (gitRoot && gitRoot !== start && exists(path.join(gitRoot, rel))) return true;
  return false;
}

export function resolveCopilotSkillsDir(root, cfg = {}, tools = []) {
  const explicit = normalizeSkillsDir(cfg?.agents?.skillsDir);
  if (explicit) return explicit;
  if (Array.isArray(tools) && tools.includes("antigravity")) return ".agents/skills";
  if (hasDirInRepoOrGitRoot(root, ".agents/skills")) {
    const githubHasGuardSkills = SKILL_IDS.some((id) =>
      exists(path.join(root, ".github/skills", id, "SKILL.md")),
    );
    if (!githubHasGuardSkills) return ".agents/skills";
  }
  return ".github/skills";
}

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

function flattenExtends(entries, out = [], seen = new WeakSet()) {
  if (!entries) return out;
  const list = Array.isArray(entries) ? entries : [entries];
  for (const entry of list) {
    if (!entry) continue;
    if (Array.isArray(entry)) {
      if (seen.has(entry)) continue;
      seen.add(entry);
      flattenExtends(entry, out, seen);
    } else if (typeof entry === "string") {
      const resolved = resolvePreset(entry);
      if (resolved) out.push(resolved);
    } else if (typeof entry === "object") {
      if (seen.has(entry)) continue;
      seen.add(entry);
      if (entry.extends) flattenExtends(entry.extends, out, seen);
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
    if (typeof raw.agents.skillsDir === "string" && raw.agents.skillsDir.trim()) {
      ag.skillsDir = normalizeSkillsDir(raw.agents.skillsDir);
    }
    if (Number.isInteger(raw.agents.maxLines) && raw.agents.maxLines > 0) {
      ag.maxLines = raw.agents.maxLines;
    }
    if (Number.isInteger(raw.agents.maxBytes) && raw.agents.maxBytes > 0) {
      ag.maxBytes = raw.agents.maxBytes;
    }
    if (Object.keys(ag).length) cfg.agents = ag;
    if (ag.tools && !cfg.tools) cfg.tools = ag.tools;
    if (typeof ag.compact === "boolean" && cfg.compactAgents === undefined) cfg.compactAgents = ag.compact;
  }
  if (typeof raw.burnIn === "boolean") cfg.burnIn = raw.burnIn;
  if (typeof raw.local === "boolean") cfg.local = raw.local;
  if (typeof raw.strictReact === "boolean") cfg.strictReact = raw.strictReact;
  if (typeof raw.strict === "boolean") cfg.strict = raw.strict;
  if (typeof raw.explanatoryComments === "boolean") cfg.explanatoryComments = raw.explanatoryComments;
  if (typeof raw.allowTicketId === "boolean") cfg.allowTicketId = raw.allowTicketId;
  if (typeof raw.multiProduct === "boolean") cfg.multiProduct = raw.multiProduct;
  if (typeof raw.openwrt === "boolean") cfg.openwrt = raw.openwrt;
  if (typeof raw.compactAgents === "boolean") cfg.compactAgents = raw.compactAgents;
  if (typeof raw.uiDir === "string" && raw.uiDir.trim()) cfg.uiDir = raw.uiDir.trim();
  if (typeof raw.cppDir === "string" && raw.cppDir.trim()) cfg.cppDir = raw.cppDir.trim();
  if (typeof raw.lintCmd === "string" && raw.lintCmd.trim()) cfg.lintCmd = raw.lintCmd.trim();
  if (Array.isArray(raw.ignores)) cfg.ignores = dedupeStrings(raw.ignores);
  if (raw.scope === "all" || raw.scope === "changed") cfg.scope = raw.scope;
  if (Array.isArray(raw.customRules)) cfg.customRules = raw.customRules.map((r) => (r && typeof r === "object" ? { ...r } : r));
  if (Array.isArray(raw.boundaries)) cfg.boundaries = raw.boundaries.map((b) => (b && typeof b === "object" ? { ...b } : b));
  if (raw.lint && typeof raw.lint === "object") {
    const lt = {};
    if (typeof raw.lint.level === "string" && VALID_LEVELS.has(raw.lint.level.toLowerCase())) {
      lt.level = raw.lint.level.toLowerCase();
    }
    if (Array.isArray(raw.lint.plugins)) {
      lt.plugins = dedupeStrings(raw.lint.plugins);
    } else if (raw.lint.plugins && typeof raw.lint.plugins === "object") {
      lt.plugins = { ...raw.lint.plugins };
    }
    if (raw.lint.rules && typeof raw.lint.rules === "object" && !Array.isArray(raw.lint.rules)) {
      lt.rules = { ...raw.lint.rules };
    }
    if (typeof raw.lint.changedLevel === "string" && VALID_LEVELS.has(raw.lint.changedLevel.toLowerCase())) {
      lt.changedLevel = raw.lint.changedLevel.toLowerCase();
    }
    if (raw.lint.changedRules && typeof raw.lint.changedRules === "object" && !Array.isArray(raw.lint.changedRules)) {
      lt.changedRules = { ...raw.lint.changedRules };
    }
    if (Array.isArray(raw.lint.ignores)) lt.ignores = dedupeStrings(raw.lint.ignores);
    if (typeof raw.lint.cmd === "string" && raw.lint.cmd.trim()) lt.cmd = raw.lint.cmd.trim();
    if (Object.keys(lt).length) cfg.lint = lt;
    if (lt.cmd && !cfg.lintCmd) cfg.lintCmd = lt.cmd;
    if (lt.ignores) cfg.ignores = dedupeStrings([...(cfg.ignores ?? []), ...lt.ignores]);
  }
  if (typeof raw.typecheck === "boolean") {
    cfg.typecheck = raw.typecheck;
  } else if (raw.typecheck && typeof raw.typecheck === "object" && !Array.isArray(raw.typecheck)) {
    const tc = {};
    if (typeof raw.typecheck.enabled === "boolean") tc.enabled = raw.typecheck.enabled;
    if (typeof raw.typecheck.cmd === "string" && raw.typecheck.cmd.trim()) tc.cmd = raw.typecheck.cmd.trim();
    if (typeof raw.typecheck.tsconfig === "string" && raw.typecheck.tsconfig.trim()) {
      tc.tsconfig = raw.typecheck.tsconfig.trim();
    }
    if (Object.keys(tc).length) cfg.typecheck = tc;
  }
  if (raw.dirs && typeof raw.dirs === "object") cfg.dirs = { ...raw.dirs };
  if (raw.electronLayout && typeof raw.electronLayout === "object") cfg.electronLayout = { ...raw.electronLayout };
  if (raw.integrity && typeof raw.integrity === "object") {
    const ig = {};
    if (typeof raw.integrity.base === "string" && raw.integrity.base.trim()) ig.base = raw.integrity.base.trim();
    if (typeof raw.integrity.strictCi === "boolean") ig.strictCi = raw.integrity.strictCi;
    if (Object.keys(ig).length) cfg.integrity = ig;
  }
  if (raw.verifyDeps && typeof raw.verifyDeps === "object") {
    const vd = {};
    if (typeof raw.verifyDeps.offline === "boolean") vd.offline = raw.verifyDeps.offline;
    if (Object.keys(vd).length) cfg.verifyDeps = vd;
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
    if (typeof raw.verify.fuzzCmd === "string" && raw.verify.fuzzCmd.trim()) {
      v.fuzzCmd = raw.verify.fuzzCmd.trim();
    }
    if (typeof raw.verify.failOnConsoleError === "boolean") {
      v.failOnConsoleError = raw.verify.failOnConsoleError;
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
      } else if (key === "customRules" || key === "boundaries") {
        const byId = new Map();
        const anonymous = [];
        for (const item of [...(merged[key] ?? []), ...val]) {
          if (item && typeof item === "object" && typeof item.id === "string" && item.id.trim()) {
            byId.set(item.id.trim(), item);
          } else {
            anonymous.push(item);
          }
        }
        merged[key] = [...byId.values(), ...anonymous];
        sources[key] = label;
      } else if (key === "lint") {
        let mergedPlugins = merged.lint?.plugins;
        if (val.plugins !== undefined) {
          if (Array.isArray(mergedPlugins) && Array.isArray(val.plugins)) {
            mergedPlugins = dedupeStrings([...mergedPlugins, ...val.plugins]);
          } else if (
            mergedPlugins &&
            typeof mergedPlugins === "object" &&
            !Array.isArray(mergedPlugins) &&
            val.plugins &&
            typeof val.plugins === "object" &&
            !Array.isArray(val.plugins)
          ) {
            mergedPlugins = { ...mergedPlugins, ...val.plugins };
          } else {
            mergedPlugins = val.plugins;
          }
        }
        merged.lint = {
          ...(merged.lint ?? {}),
          ...val,
          ...(mergedPlugins !== undefined ? { plugins: mergedPlugins } : {}),
          ...(merged.lint?.rules || val.rules
            ? { rules: { ...(merged.lint?.rules ?? {}), ...(val.rules ?? {}) } }
            : {}),
          ...(merged.lint?.changedRules || val.changedRules
            ? { changedRules: { ...(merged.lint?.changedRules ?? {}), ...(val.changedRules ?? {}) } }
            : {}),
          ...(merged.lint?.ignores || val.ignores
            ? { ignores: dedupeStrings([...(merged.lint?.ignores ?? []), ...(val.ignores ?? [])]) }
            : {}),
        };
        sources.lint = label;
      } else if (key === "typecheck" && val && typeof val === "object" && !Array.isArray(val)) {
        const prev = merged.typecheck && typeof merged.typecheck === "object" ? merged.typecheck : {};
        merged.typecheck = { ...prev, ...val };
        sources.typecheck = label;
      } else if (
        key === "verify" ||
        key === "integrity" ||
        key === "verifyDeps" ||
        key === "agents" ||
        key === "dirs" ||
        key === "electronLayout"
      ) {
        merged[key] = { ...(merged[key] ?? {}), ...val };
        sources[key] = label;
      } else {
        merged[key] = val;
        sources[key] = label;
      }
    }
  }

  // If presets combine UI and C++ (or legacy fullstack alias) and root config did not explicitly specify `kind`, promote to `fullstack`.
  if (
    sources.kind !== "config" &&
    (seenPresetKinds.has("fullstack") || (seenPresetKinds.has("ui") && seenPresetKinds.has("cpp")))
  ) {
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

const VALID_SCOPES = new Set(["all", "changed"]);

export const CONFIG_SCHEMA = Object.freeze({
  top: Object.freeze({
    extends: { type: "other" },
    __preset: { type: "other" },
    kind: { type: "enum", values: VALID_KINDS, lowercase: true },
    stack: { type: "string", pattern: /^[a-z0-9_-]+$/i, lowercase: true },
    ci: { type: "enum", values: VALID_CI_MODES, lowercase: true, lexical: true },
    lint: { type: "object" },
    agents: { type: "object" },
    tools: { type: "stringArrayLower" },
    burnIn: { type: "boolean" },
    local: { type: "boolean" },
    strictReact: { type: "boolean" },
    strict: { type: "boolean" },
    explanatoryComments: { type: "boolean" },
    allowTicketId: { type: "boolean" },
    multiProduct: { type: "boolean" },
    compactAgents: { type: "boolean" },
    uiDir: { type: "string" },
    cppDir: { type: "string" },
    lintCmd: { type: "string" },
    ignores: { type: "stringArray" },
    scope: { type: "enum", values: VALID_SCOPES },
    dirs: { type: "object" },
    electronLayout: { type: "object" },
    customRules: { type: "other" },
    boundaries: { type: "other" },
    verify: { type: "object" },
    integrity: { type: "object" },
    verifyDeps: { type: "object" },
    typecheck: { type: "booleanOrObject", lexical: true },
    openwrt: { type: "boolean" },
  }),
  nested: Object.freeze({
    lint: Object.freeze(["level", "plugins", "rules", "changedLevel", "changedRules", "ignores", "cmd"]),
    verify: Object.freeze(["cmd", "url", "screenshot", "evidenceDir", "evidence", "doctorCmd", "run", "features", "screenshotCmd", "fuzzCmd", "failOnConsoleError", "buildDir", "clangTidy", "testCmd"]),
    integrity: Object.freeze(["base", "strictCi"]),
    verifyDeps: Object.freeze(["offline"]),
    typecheck: Object.freeze(["enabled", "cmd", "tsconfig"]),
    agents: Object.freeze(["tools", "compact", "skillsDir", "maxLines", "maxBytes"]),
    dirs: Object.freeze(["main", "preload", "renderer", "core", "hal", "infra", "platforms", "unitTests", "httpTests", "uciWriter"]),
    electronLayout: Object.freeze(["main", "preload", "renderer"]),
  }),
});

const KNOWN_CONFIG_KEYS = new Set(Object.keys(CONFIG_SCHEMA.top));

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

const NESTED_KNOWN_KEYS = Object.fromEntries(
  Object.entries(CONFIG_SCHEMA.nested).map(([section, keys]) => [section, new Set(keys)]),
);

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
    if (KNOWN_CONFIG_KEYS.has(key)) continue;
    const suggestion = findClosestInSet(key, KNOWN_CONFIG_KEYS);
    warnings.push(
      suggestion
        ? `unknown config key '${key}' (did you mean '${suggestion}'?)`
        : `unknown config key '${key}'`,
    );
  }
  for (const [section, allowed] of Object.entries(NESTED_KNOWN_KEYS)) {
    const obj = raw[section];
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue;
    for (const subKey of Object.keys(obj)) {
      if (!allowed.has(subKey)) {
        const suggestion = findClosestInSet(subKey, allowed);
        warnings.push(
          suggestion
            ? `unknown config key '${section}.${subKey}' (did you mean '${section}.${suggestion}'?)`
            : `unknown config key '${section}.${subKey}'`,
        );
      }
    }
  }
  if (raw.extends !== undefined) {
    const checkExtends = (entries) => {
      const list = Array.isArray(entries) ? entries : [entries];
      for (const entry of list) {
        if (Array.isArray(entry)) checkExtends(entry);
        else if (typeof entry === "string" && !resolvePreset(entry)) {
          warnings.push(`unknown preset '${entry}' in extends (expected: ${PRESET_NAMES.join(", ")})`);
        }
      }
    };
    checkExtends(raw.extends);
  }
  if (raw.kind !== undefined && (typeof raw.kind !== "string" || !VALID_KINDS.has(raw.kind.toLowerCase()))) {
    warnings.push(`invalid kind '${String(raw.kind)}' (expected: ui, cpp, fullstack)`);
  }
  if (raw.ci !== undefined && (typeof raw.ci !== "string" || !VALID_CI_MODES.has(raw.ci.toLowerCase()))) {
    warnings.push(`invalid ci '${String(raw.ci)}' (expected: github, none)`);
  }
  if (raw.scope !== undefined && raw.scope !== "all" && raw.scope !== "changed") {
    warnings.push(`invalid scope '${String(raw.scope)}' (expected: all, changed)`);
  }
  if (raw.lint && typeof raw.lint === "object" && !Array.isArray(raw.lint)) {
    if (raw.lint.level !== undefined && (typeof raw.lint.level !== "string" || !VALID_LEVELS.has(raw.lint.level.toLowerCase()))) {
      warnings.push(`invalid lint.level '${String(raw.lint.level)}' (expected: essential, recommended, strict)`);
    }
    const effectivePlugins = raw.extends ? resolveComposedConfig(raw).config.lint?.plugins : raw.lint.plugins;
    const hasThirdPartyPlugins =
      (Array.isArray(effectivePlugins) && effectivePlugins.length > 0) ||
      Boolean(
        effectivePlugins &&
          typeof effectivePlugins === "object" &&
          !Array.isArray(effectivePlugins) &&
          Object.keys(effectivePlugins).length > 0,
      );
    if (raw.lint.plugins !== undefined && !Array.isArray(raw.lint.plugins) && (!raw.lint.plugins || typeof raw.lint.plugins !== "object")) {
      warnings.push("invalid lint.plugins (expected object map or string array)");
    }
    if (raw.lint.rules && typeof raw.lint.rules === "object" && !Array.isArray(raw.lint.rules)) {
      for (const ruleId of Object.keys(raw.lint.rules)) {
        const norm = normalizeRuleId(ruleId);
        if (isKnownGuardrailsRule(norm)) continue;
        // Allow third-party namespaced rules (e.g. react-hooks/exhaustive-deps) and core rules when plugins are configured.
        if (norm.includes("/") && !norm.startsWith("ui-guardrails/")) continue;
        if (!norm.startsWith("ui-guardrails/") && hasThirdPartyPlugins && /^[a-z0-9._-]+$/i.test(norm)) continue;
        warnings.push(`unknown lint rule '${ruleId}'`);
      }
    }
    if (
      raw.lint.changedLevel !== undefined &&
      (typeof raw.lint.changedLevel !== "string" || !VALID_LEVELS.has(raw.lint.changedLevel.toLowerCase()))
    ) {
      warnings.push(
        `invalid lint.changedLevel '${String(raw.lint.changedLevel)}' (expected: essential, recommended, strict)`,
      );
    }
    if (raw.lint.changedRules && typeof raw.lint.changedRules === "object" && !Array.isArray(raw.lint.changedRules)) {
      for (const ruleId of Object.keys(raw.lint.changedRules)) {
        const norm = normalizeRuleId(ruleId);
        if (isKnownGuardrailsRule(norm)) continue;
        if (norm.includes("/") && !norm.startsWith("ui-guardrails/")) continue;
        if (!norm.startsWith("ui-guardrails/") && hasThirdPartyPlugins && /^[a-z0-9._-]+$/i.test(norm)) continue;
        warnings.push(`unknown lint.changedRules rule '${ruleId}'`);
      }
    }
  }
  if (raw.agents && typeof raw.agents === "object" && !Array.isArray(raw.agents)) {
    for (const key of ["maxLines", "maxBytes"]) {
      const val = raw.agents[key];
      if (val !== undefined && (!Number.isInteger(val) || val <= 0)) {
        warnings.push(`invalid agents.${key} '${String(val)}' (expected a positive integer)`);
      }
    }
  }
  warnings.push(...validateCustomRuleSchemas(raw));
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

function readBooleanProp(text, key) {
  const m = text.match(new RegExp(`["']?${key}["']?\\s*:\\s*(true|false)\\b`));
  return m ? m[1] === "true" : undefined;
}

/** @deprecated Prefer async loadUserConfig(root). */
export function readConfigSync(root) {
  const rel = findConfigFile(root);
  if (!rel) return { file: null, config: {} };
  const raw = fs.readFileSync(path.join(root, rel), "utf8");
  const text = stripJsComments(raw);
  const cfg = {};

  /** @type {Array<[string, { type: string, values?: Set<string>, pattern?: RegExp, lowercase?: boolean, lexical?: boolean }]>} */
  const topEntries = Object.entries(CONFIG_SCHEMA.top);
  for (const [key, spec] of topEntries) {
    if (spec.lexical) continue;
    if (spec.type === "boolean") {
      const val = readBooleanProp(text, key);
      if (val !== undefined) cfg[key] = val;
    } else if (spec.type === "enum") {
      const val = readStringProp(text, key);
      if (val) {
        const norm = spec.lowercase ? val.toLowerCase() : val;
        if (spec.values?.has(norm)) cfg[key] = norm;
      }
    } else if (spec.type === "string") {
      const val = readStringProp(text, key);
      if (val && (!spec.pattern || spec.pattern.test(val))) {
        cfg[key] = spec.lowercase ? val.toLowerCase() : val;
      }
    } else if (spec.type === "stringArray") {
      const list = readStringArrayProp(text, key);
      if (list) cfg[key] = list;
    } else if (spec.type === "stringArrayLower") {
      const list = readStringArrayProp(text, key);
      if (list) cfg[key] = list.map((s) => s.toLowerCase()).filter((s) => /^[a-z0-9_-]+$/.test(s));
    }
  }

  const integrityBlock = text.match(/["']?integrity["']?\s*:\s*\{([\s\S]*?)\}/);
  if (integrityBlock) {
    const ig = {};
    const base = readStringProp(integrityBlock[1], "base");
    const strictCi = readBooleanProp(integrityBlock[1], "strictCi");
    if (base) ig.base = base;
    if (strictCi !== undefined) ig.strictCi = strictCi;
    if (Object.keys(ig).length) cfg.integrity = ig;
  }

  const verifyDepsBlock = text.match(/["']?verifyDeps["']?\s*:\s*\{([\s\S]*?)\}/);
  if (verifyDepsBlock) {
    const offline = readBooleanProp(verifyDepsBlock[1], "offline");
    if (offline !== undefined) cfg.verifyDeps = { offline };
  }

  const dirsBlock = text.match(/["']?dirs["']?\s*:\s*\{([\s\S]*?)\}/);
  if (dirsBlock) {
    cfg.dirs = {};
    for (const key of CONFIG_SCHEMA.nested.dirs) {
      const list = readStringArrayProp(dirsBlock[1], key);
      if (list) cfg.dirs[key] = list;
    }
  }

  const electronBlock = text.match(/["']?electronLayout["']?\s*:\s*\{([\s\S]*?)\}/);
  if (electronBlock) {
    cfg.electronLayout = {};
    for (const key of CONFIG_SCHEMA.nested.electronLayout) {
      const list = readStringArrayProp(electronBlock[1], key);
      if (list) cfg.electronLayout[key] = list;
    }
  }

  const agentsBlock = text.match(/["']?agents["']?\s*:\s*\{([\s\S]*?)\}/);
  if (agentsBlock) {
    const ag = {};
    const agTools = readStringArrayProp(agentsBlock[1], "tools");
    if (agTools) {
      ag.tools = agTools.map((s) => s.toLowerCase()).filter((s) => /^[a-z0-9_-]+$/.test(s));
    }
    const agCompact = readBooleanProp(agentsBlock[1], "compact");
    if (agCompact !== undefined) ag.compact = agCompact;
    const agSkillsDir = readStringProp(agentsBlock[1], "skillsDir");
    if (agSkillsDir) ag.skillsDir = normalizeSkillsDir(agSkillsDir);
    const agMaxLinesM = agentsBlock[1].match(/["']?maxLines["']?\s*:\s*(\d+)\b/);
    if (agMaxLinesM && Number(agMaxLinesM[1]) > 0) ag.maxLines = Number(agMaxLinesM[1]);
    const agMaxBytesM = agentsBlock[1].match(/["']?maxBytes["']?\s*:\s*(\d+)\b/);
    if (agMaxBytesM && Number(agMaxBytesM[1]) > 0) ag.maxBytes = Number(agMaxBytesM[1]);
    if (Object.keys(ag).length) cfg.agents = ag;
    if (ag.tools && !cfg.tools) cfg.tools = ag.tools;
    if (typeof ag.compact === "boolean" && cfg.compactAgents === undefined) cfg.compactAgents = ag.compact;
  }

  const verifyBlock = text.match(/["']?verify["']?\s*:\s*\{([\s\S]*?)\}/);
  if (verifyBlock) {
    const v = {};
    const cmd = readStringProp(verifyBlock[1], "cmd");
    const url = readStringProp(verifyBlock[1], "url");
    const shot = readBooleanProp(verifyBlock[1], "screenshot");
    const evDir = readStringProp(verifyBlock[1], "evidenceDir");
    const docCmd = readStringProp(verifyBlock[1], "doctorCmd") || readStringProp(verifyBlock[1], "run");
    const features = readStringProp(verifyBlock[1], "features");
    const evidenceAlias = readStringProp(verifyBlock[1], "evidence");
    const shotCmd = readStringProp(verifyBlock[1], "screenshotCmd");
    const fuzzCmd = readStringProp(verifyBlock[1], "fuzzCmd");
    const failConsole = readBooleanProp(verifyBlock[1], "failOnConsoleError");
    const buildDir = readStringProp(verifyBlock[1], "buildDir");
    const tidy = readBooleanProp(verifyBlock[1], "clangTidy");
    const testCmd = readStringProp(verifyBlock[1], "testCmd");
    if (cmd) v.cmd = cmd;
    if (url) v.url = url;
    if (shot !== undefined) v.screenshot = shot;
    if (evDir) v.evidenceDir = evDir;
    else if (evidenceAlias) v.evidenceDir = evidenceAlias;
    if (docCmd) v.doctorCmd = docCmd;
    if (features) v.features = features;
    if (shotCmd) v.screenshotCmd = shotCmd;
    if (fuzzCmd) v.fuzzCmd = fuzzCmd;
    if (failConsole !== undefined) v.failOnConsoleError = failConsole;
    if (buildDir) v.buildDir = buildDir;
    if (tidy !== undefined) v.clangTidy = tidy;
    if (testCmd) v.testCmd = testCmd;
    if (Object.keys(v).length) cfg.verify = v;
  }

  const openBrace = findExportObjectOpenBrace(raw);
  if (openBrace >= 0) {
    const ciProp = findObjectProperty(raw, openBrace, "ci");
    if (ciProp) {
      const span = readStringSpan(raw, ciProp.valueStart);
      const val = span ? parseQuotedString(raw.slice(span.start, span.end))?.toLowerCase() : null;
      if (val && VALID_CI_MODES.has(val)) cfg.ci = val;
    }

    const tcProp = findObjectProperty(raw, openBrace, "typecheck");
    if (tcProp) {
      if (raw[tcProp.valueStart] === "{") {
        const tc = {};
        const enabledProp = findObjectProperty(raw, tcProp.valueStart, "enabled");
        if (enabledProp) {
          const lit = raw.slice(enabledProp.valueStart, enabledProp.valueEnd).trim();
          if (lit === "true" || lit === "false") tc.enabled = lit === "true";
        }
        for (const strKey of ["cmd", "tsconfig"]) {
          const sp = findObjectProperty(raw, tcProp.valueStart, strKey);
          const span = sp ? readStringSpan(raw, sp.valueStart) : null;
          const val = span ? parseQuotedString(raw.slice(span.start, span.end)) : null;
          if (val) tc[strKey] = val;
        }
        if (Object.keys(tc).length) cfg.typecheck = tc;
      } else {
        const lit = raw.slice(tcProp.valueStart, tcProp.valueEnd).trim();
        if (lit === "true" || lit === "false") cfg.typecheck = lit === "true";
      }
    }

    const lintProp = findObjectProperty(raw, openBrace, "lint");
    if (lintProp && raw[lintProp.valueStart] === "{") {
      const levelProp = findObjectProperty(raw, lintProp.valueStart, "level");
      const span = levelProp ? readStringSpan(raw, levelProp.valueStart) : null;
      if (span && VALID_LEVELS.has(span.value.toLowerCase())) {
        cfg.lint = { ...(cfg.lint ?? {}), level: span.value.toLowerCase() };
      }
    }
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
  presets,
  openwrt,
  tools,
  burnIn,
  local,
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
  allowTicketId,
  agents,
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
  const resolvedExtends = (() => {
    if (Array.isArray(presets) && presets.length) {
      const normalized = dedupeStrings(presets.map((p) => String(p).trim().toLowerCase()).filter(Boolean));
      if (normalized.length) return normalized;
    }
    if (resolvedKind === "cpp") {
      const out = [stack === "drogon" ? "drogon" : "cpp"];
      if (openwrt) out.push("openwrt");
      return out;
    }
    if (resolvedKind === "fullstack") {
      const uiPreset = stack === "electron" ? "electron" : stack === "tauri" ? "tauri" : "react";
      const out = [uiPreset, "drogon"];
      if (openwrt) out.push("openwrt");
      return out;
    }
    if (stack === "electron") return ["electron"];
    if (stack === "tauri") return ["tauri"];
    if (stack === "react") return ["react"];
    return ["web"];
  })();
  const extendsJson = JSON.stringify(resolvedExtends);
  const toolsJson = JSON.stringify(tools);
  const resolvedUrl = verify?.url || devUrl || "http://127.0.0.1:5173";
  const commonExtras = [];
  if (local) commonExtras.push(`  local: true,`);
  if (level === "essential" || level === "strict") commonExtras.push(`  lint: { level: ${JSON.stringify(level)} },`);
  if (Array.isArray(ignores) && ignores.length) commonExtras.push(`  ignores: ${JSON.stringify(ignores)},`);
  if (lintCmd) commonExtras.push(`  lintCmd: ${JSON.stringify(lintCmd)},`);
  if (compactAgents) commonExtras.push(`  compactAgents: true,`);
  if (allowTicketId) commonExtras.push(`  allowTicketId: true,`);
  if (agents?.skillsDir) commonExtras.push(`  agents: { skillsDir: ${JSON.stringify(agents.skillsDir)} },`);
  const electronBlock =
    electronLayout && typeof electronLayout === "object"
      ? formatDirsLines(electronLayout).replace(/^  dirs:/, "  electronLayout:")
      : "";
  const dirsBlock =
    dirs && typeof dirs === "object" && Object.keys(dirs).length ? formatDirsLines(dirs) : "";

  if (resolvedKind === "cpp") {
    const verifyEntries = [["clangTidy", verify?.clangTidy ?? true]];
    if (verify?.buildDir) verifyEntries.push(["buildDir", verify.buildDir]);
    if (verify?.testCmd) verifyEntries.push(["testCmd", verify.testCmd]);
    return `/** @type {import("guard-ai").DrogonGuardConfig} */
export default {
  extends: ${extendsJson},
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
    if (verify?.features) verifyEntries.push(["features", verify.features]);
    if (verify?.screenshotCmd) verifyEntries.push(["screenshotCmd", verify.screenshotCmd]);
    if (verify?.fuzzCmd) verifyEntries.push(["fuzzCmd", verify.fuzzCmd]);
    if (typeof verify?.failOnConsoleError === "boolean") verifyEntries.push(["failOnConsoleError", verify.failOnConsoleError]);
    if (verify?.buildDir) verifyEntries.push(["buildDir", verify.buildDir]);
    if (verify?.testCmd) verifyEntries.push(["testCmd", verify.testCmd]);
    return `/** @type {import("guard-ai").FullstackGuardConfig} */
export default {
  extends: ${extendsJson},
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
  if (verify?.features) verifyEntries.push(["features", verify.features]);
  if (verify?.screenshotCmd) verifyEntries.push(["screenshotCmd", verify.screenshotCmd]);
  if (verify?.fuzzCmd) verifyEntries.push(["fuzzCmd", verify.fuzzCmd]);
  if (typeof verify?.failOnConsoleError === "boolean") verifyEntries.push(["failOnConsoleError", verify.failOnConsoleError]);
  return `/** @type {import("guard-ai").UiGuardConfig} */
export default {
  extends: ${extendsJson},
  tools: ${toolsJson},
  burnIn: ${Boolean(burnIn)},
  strictReact: ${Boolean(strictReact)},
  explanatoryComments: ${Boolean(explanatoryComments)},
${commonExtras.length ? commonExtras.join("\n") + "\n" : ""}${electronBlock ? electronBlock + "\n" : ""}${dirsBlock ? dirsBlock + "\n" : ""}${formatVerifyLines(verifyEntries)}
};
`;
}

function isIdentStart(ch) {
  return /[A-Za-z_$]/.test(ch);
}

function isIdentPart(ch) {
  return /[A-Za-z0-9_$]/.test(ch);
}

function skipTrivia(text, i) {
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i + 1 < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i = Math.min(text.length, i + 2);
      continue;
    }
    break;
  }
  return i;
}

function scanStringLiteral(text, i) {
  const quote = text[i];
  i += 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (quote === "`" && ch === "$" && text[i + 1] === "{") {
      i += 2;
      let depth = 1;
      let prev = null;
      while (i < text.length && depth > 0) {
        const skipped = skipTrivia(text, i);
        if (skipped !== i) {
          i = skipped;
          continue;
        }
        const c = text[i];
        if (c === "'" || c === '"' || c === "`") {
          i = scanStringLiteral(text, i);
          prev = { type: "string" };
          continue;
        }
        if (c === "/" && canStartRegex(prev)) {
          i = scanRegexLiteral(text, i);
          prev = { type: "regex" };
          continue;
        }
        if (isIdentStart(c)) {
          let j = i + 1;
          while (j < text.length && isIdentPart(text[j])) j += 1;
          prev = { type: "ident", value: text.slice(i, j) };
          i = j;
          continue;
        }
        if (/[0-9]/.test(c)) {
          prev = { type: "number", value: c };
          i += 1;
          continue;
        }
        if (c === "{") depth += 1;
        else if (c === "}") depth -= 1;
        prev = { type: "punct", value: c };
        i += 1;
      }
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return i;
}

function scanRegexLiteral(text, i) {
  i += 1;
  let inClass = false;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") inClass = true;
    else if (ch === "]" && inClass) inClass = false;
    else if (ch === "/" && !inClass) {
      i += 1;
      while (i < text.length && /[A-Za-z]/.test(text[i])) i += 1;
      return i;
    } else if (ch === "\n") {
      return i;
    }
    i += 1;
  }
  return i;
}

function canStartRegex(prev) {
  if (!prev) return true;
  if (prev.type === "ident" || prev.type === "number" || prev.type === "string" || prev.type === "regex") return false;
  return prev.value !== ")" && prev.value !== "]";
}

function parseKeyAt(text, i) {
  i = skipTrivia(text, i);
  if (text[i] === "'" || text[i] === '"') {
    const quote = text[i];
    let j = i + 1;
    let name = "";
    while (j < text.length && text[j] !== quote) {
      if (text[j] === "\\" && j + 1 < text.length) {
        name += text[j + 1];
        j += 2;
        continue;
      }
      name += text[j];
      j += 1;
    }
    if (text[j] !== quote) return null;
    return { name, end: j + 1 };
  }
  if (isIdentStart(text[i])) {
    let j = i + 1;
    while (j < text.length && isIdentPart(text[j])) j += 1;
    return { name: text.slice(i, j), end: j };
  }
  return null;
}

function skipValue(text, i) {
  i = skipTrivia(text, i);
  let brace = 0;
  let bracket = 0;
  let paren = 0;
  let prev = null;
  while (i < text.length) {
    const trivia = skipTrivia(text, i);
    if (trivia !== i) {
      i = trivia;
      continue;
    }
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      i = scanStringLiteral(text, i);
      prev = { type: "string" };
      continue;
    }
    if (ch === "/" && canStartRegex(prev)) {
      i = scanRegexLiteral(text, i);
      prev = { type: "regex" };
      continue;
    }
    if (ch === "{") brace += 1;
    else if (ch === "[") bracket += 1;
    else if (ch === "(") paren += 1;
    else if (ch === "}") {
      if (brace === 0 && bracket === 0 && paren === 0) return i;
      brace -= 1;
    } else if (ch === "]") bracket = Math.max(0, bracket - 1);
    else if (ch === ")") paren = Math.max(0, paren - 1);
    else if (ch === "," && brace === 0 && bracket === 0 && paren === 0) return i;
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < text.length && isIdentPart(text[j])) j += 1;
      prev = { type: "ident", value: text.slice(i, j) };
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      prev = { type: "number", value: ch };
      i += 1;
      continue;
    }
    prev = { type: "punct", value: ch };
    i += 1;
  }
  return i;
}

function findExportObjectOpenBrace(text) {
  let prev = null;
  for (let i = 0; i < text.length; ) {
    const trivia = skipTrivia(text, i);
    if (trivia !== i) {
      i = trivia;
      continue;
    }
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      i = scanStringLiteral(text, i);
      prev = { type: "string" };
      continue;
    }
    if (ch === "/" && canStartRegex(prev)) {
      i = scanRegexLiteral(text, i);
      prev = { type: "regex" };
      continue;
    }
    if (ch === "e" && text.slice(i, i + 6) === "export" && (i === 0 || !isIdentPart(text[i - 1]))) {
      const slice = text.slice(i);
      const m = slice.match(/^export\s+default\s+(?:defineConfig\s*\(\s*)?\{/);
      if (m) return i + m[0].length - 1;
    }
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < text.length && isIdentPart(text[j])) j += 1;
      prev = { type: "ident", value: text.slice(i, j) };
      i = j;
      continue;
    }
    prev = { type: "punct", value: ch };
    i += 1;
  }
  return -1;
}

function findObjectProperty(text, openBraceIdx, key) {
  let i = openBraceIdx + 1;
  while (i < text.length) {
    i = skipTrivia(text, i);
    if (i >= text.length || text[i] === "}") return null;
    if (text[i] === ",") {
      i += 1;
      continue;
    }
    if (text[i] === "." && text[i + 1] === "." && text[i + 2] === ".") {
      i = skipValue(text, i);
      continue;
    }
    const keyInfo = parseKeyAt(text, i);
    if (!keyInfo) return null;
    const colon = skipTrivia(text, keyInfo.end);
    if (text[colon] !== ":") {
      i = skipValue(text, keyInfo.end);
      continue;
    }
    const valueStart = skipTrivia(text, colon + 1);
    const valueEnd = skipValue(text, valueStart);
    if (keyInfo.name === key) return { valueStart, valueEnd };
    i = valueEnd;
  }
  return null;
}

function readBooleanSpan(text, valueStart) {
  const m = text.slice(valueStart).match(/^(true|false)\b/);
  if (!m) return null;
  return { start: valueStart, end: valueStart + m[1].length };
}

function readStringSpan(text, valueStart) {
  const quote = text[valueStart];
  if (quote !== "'" && quote !== '"') return null;
  const end = scanStringLiteral(text, valueStart);
  if (end <= valueStart + 1) return null;
  return { start: valueStart, end, value: text.slice(valueStart + 1, end - 1) };
}

function insertPropertyAtObjectStart(text, openBraceIdx, propText, indent = "  ") {
  let i = openBraceIdx + 1;
  while (i < text.length && (text[i] === " " || text[i] === "\t")) i += 1;
  if (text[i] === "/" && text[i + 1] === "/") {
    const nl = text.indexOf("\n", i);
    if (nl >= 0) {
      return text.slice(0, nl + 1) + `${indent}${propText}\n` + text.slice(nl + 1);
    }
    return text + `\n${indent}${propText}\n`;
  }
  return text.slice(0, openBraceIdx + 1) + `\n${indent}${propText}` + text.slice(openBraceIdx + 1);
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
    const prop = findObjectProperty(next, openBrace, key);
    if (prop) {
      const span = readBooleanSpan(next, prop.valueStart);
      if (!span) {
        return { ok: false, text, changed: [], failedKey: key };
      }
      const currentVal = next.slice(span.start, span.end);
      if (currentVal !== String(value)) {
        next = next.slice(0, span.start) + String(value) + next.slice(span.end);
        changed.push(key);
      }
      continue;
    }
    next = insertPropertyAtObjectStart(next, openBrace, `${key}: ${value},`);
    changed.push(key);
  }
  return { ok: true, text: next, changed };
}

export function patchConfigLintLevel(text, level) {
  const normalized = String(level ?? "").trim().toLowerCase();
  if (!VALID_LEVELS.has(normalized)) {
    return { ok: false, text, changed: [], failedKey: "lint.level" };
  }
  const openBrace = findExportObjectOpenBrace(text);
  if (openBrace < 0) {
    return { ok: false, text, changed: [], failedKey: "lint.level" };
  }
  const lintProp = findObjectProperty(text, openBrace, "lint");
  if (!lintProp) {
    return {
      ok: true,
      text: insertPropertyAtObjectStart(text, openBrace, `lint: { level: ${JSON.stringify(normalized)} },`),
      changed: ["lint.level"],
    };
  }
  if (text[lintProp.valueStart] !== "{") {
    return { ok: false, text, changed: [], failedKey: "lint.level" };
  }
  const levelProp = findObjectProperty(text, lintProp.valueStart, "level");
  if (!levelProp) {
    return {
      ok: true,
      text: insertPropertyAtObjectStart(text, lintProp.valueStart, `level: ${JSON.stringify(normalized)},`, "    "),
      changed: ["lint.level"],
    };
  }
  const span = readStringSpan(text, levelProp.valueStart);
  if (!span) {
    return { ok: false, text, changed: [], failedKey: "lint.level" };
  }
  if (span.value === normalized) {
    return { ok: true, text, changed: [] };
  }
  return {
    ok: true,
    text: text.slice(0, span.start) + JSON.stringify(normalized) + text.slice(span.end),
    changed: ["lint.level"],
  };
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
