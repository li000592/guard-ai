import fs from "node:fs";
import path from "node:path";
import { loadGitignoreGlobs, parseGitignoreToGlobs } from "./path-match.mjs";

export { loadGitignoreGlobs, parseGitignoreToGlobs };

export const GUARDRAILS_IGNORES = [
  "**/node_modules/**",
  "**/dist/**",
  "**/dist-*/**",
  "**/out/**",
  "**/build/**",
  "**/coverage/**",
  "**/.worktrees/**",
  ".guardrails/**",
  "**/src/generated/**",
  "**/src-tauri/target/**",
  "**/src-tauri/gen/**",
];

export function loadGitignoreDirNames(root) {
  const exactPaths = new Set();
  const anyNames = new Set();
  try {
    const abs = path.join(root, ".gitignore");
    if (!fs.existsSync(abs)) return { exactPaths, anyNames };
    const text = fs.readFileSync(abs, "utf8");
    for (const rawLine of text.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("!")) continue;
      const anchored = trimmed.startsWith("/");
      const body = trimmed.replace(/^\/+/, "").replace(/\/+$/, "");
      if (!body || /[*?[\]]/.test(body)) continue;
      if (anchored || body.includes("/")) exactPaths.add(body);
      else anyNames.add(body);
    }
  } catch {
    return { exactPaths, anyNames };
  }
  return { exactPaths, anyNames };
}

export function buildEffectiveIgnores(root, extraIgnores = []) {
  const out = [];
  const seen = new Set();
  const add = (g) => {
    if (typeof g === "string" && g.trim() && !seen.has(g.trim())) {
      const v = g.trim();
      seen.add(v);
      out.push(v);
    }
  };
  for (const g of GUARDRAILS_IGNORES) add(g);
  if (root) {
    for (const g of loadGitignoreGlobs(root)) add(g);
  }
  if (Array.isArray(extraIgnores)) {
    for (const g of extraIgnores) add(g);
  }
  return out;
}

export const ESSENTIAL_RULES = {
  "no-eval": "error",
  "ui-guardrails/no-implied-eval": "error",
  "ui-guardrails/no-suppression-comments": "error",
};

export const DEFAULT_RULES = {
  ...ESSENTIAL_RULES,
  "no-empty": ["error", { allowEmptyCatch: false }],
  "ui-guardrails/ui-layer-boundary": "error",
  "ui-guardrails/no-danger": "error",
  "ui-guardrails/no-sync-ipc-and-exec": "error",
  "ui-guardrails/no-hot-path-allocations": "error",
};

export const STRICT_BANLIST_RULES = {
  "ui-guardrails/no-unsafe-type-escape": "error",
  "ui-guardrails/no-math-random": "error",
  "ui-guardrails/no-raw-timers": "error",
  "ui-guardrails/no-raw-json-parse": "error",
  "ui-guardrails/no-raw-local-storage": "error",
  "ui-guardrails/no-raw-fetch": "error",
  "ui-guardrails/no-bare-date": "error",
  "ui-guardrails/no-array-index-key": "error",
};

export const TS_SAFETY_RULES = {
  "ui-guardrails/no-explicit-any": "error",
  "ui-guardrails/no-unsafe-cast": "error",
};

const CORE_GUARDRAILS_RULES = new Set(["no-eval", "no-empty", "no-implied-eval"]);

const PLUGIN_RULE_NAMES = new Set([
  "no-explanatory-comments",
  "no-suppression-comments",
  "no-excuse-comments",
  "electron-boundary",
  "no-exposed-ipc-renderer",
  "no-raw-ipc-channel",
  "ui-layer-boundary",
  "no-product-use-effect",
  "no-danger",
  "no-implied-eval",
  "no-math-random",
  "no-unsafe-type-escape",
  "no-explicit-any",
  "no-unsafe-cast",
  "no-sync-ipc-and-exec",
  "no-hot-path-allocations",
  "no-raw-timers",
  "no-raw-json-parse",
  "no-raw-local-storage",
  "no-raw-fetch",
  "no-bare-date",
  "no-array-index-key",
]);

export const KNOWN_GUARDRAILS_RULES = new Set([
  ...CORE_GUARDRAILS_RULES,
  ...[...PLUGIN_RULE_NAMES].map((name) => `ui-guardrails/${name}`),
]);

export function normalizeRuleId(ruleId) {
  const id = String(ruleId ?? "").trim();
  if (!id) return "";
  if (KNOWN_GUARDRAILS_RULES.has(id)) return id;
  if (!id.includes("/") && PLUGIN_RULE_NAMES.has(id)) {
    return `ui-guardrails/${id}`;
  }
  return id;
}

export function isKnownGuardrailsRule(ruleId) {
  return KNOWN_GUARDRAILS_RULES.has(normalizeRuleId(ruleId));
}

export function commentsRuleEnabled(strictReact, strict, explanatoryComments = false) {
  return Boolean(strictReact || strict || explanatoryComments);
}

export function normalizeLayout(dirs = {}) {
  const layout = {
    main: Array.isArray(dirs.main) ? dirs.main : [],
    preload: Array.isArray(dirs.preload) ? dirs.preload : [],
    renderer: Array.isArray(dirs.renderer) ? dirs.renderer : ["src"],
  };
  if (dirs.forbidTypeImports === true) {
    /** @type {any} */ (layout).forbidTypeImports = true;
  }
  return layout;
}

export function buildGuardrailsRules({
  stackKind = "web",
  dirs = {},
  level = undefined,
  strictReact = false,
  strict = false,
  explanatoryComments = false,
  allowUseEffect = [],
  ruleOverrides = undefined,
  allowTicketId = false,
  plugins = undefined,
} = {}) {
  const layout = normalizeLayout(dirs);
  const effectiveLevel =
    level === "essential" || level === "recommended" || level === "strict"
      ? level
      : strict
        ? "strict"
        : "recommended";
  const effectiveStrict = effectiveLevel === "strict" || Boolean(strict);

  const rules =
    effectiveLevel === "essential"
      ? { ...ESSENTIAL_RULES }
      : {
          ...DEFAULT_RULES,
          ...(effectiveStrict ? STRICT_BANLIST_RULES : {}),
        };

  if (effectiveLevel !== "essential" && stackKind === "electron") {
    rules["ui-guardrails/electron-boundary"] = ["error", layout];
  }
  if (commentsRuleEnabled(strictReact, effectiveStrict, explanatoryComments)) {
    rules["ui-guardrails/no-explanatory-comments"] = "error";
  }
  if (strictReact || effectiveStrict) {
    rules["ui-guardrails/no-product-use-effect"] = [
      "error",
      { ...layout, allow: Array.isArray(allowUseEffect) ? allowUseEffect : [] },
    ];
  }
  if (allowTicketId) {
    /** @type {Record<string, any>} */ (rules)["ui-guardrails/no-suppression-comments"] = ["error", { allowTicketId: true }];
  }
  if (ruleOverrides && typeof ruleOverrides === "object") {
    const hasThirdPartyPlugins =
      (Array.isArray(plugins) && plugins.length > 0) ||
      Boolean(plugins && typeof plugins === "object" && !Array.isArray(plugins) && Object.keys(plugins).length > 0);
    for (const [ruleId, spec] of Object.entries(ruleOverrides)) {
      if (spec === undefined) continue;
      const norm = normalizeRuleId(ruleId);
      if (norm.startsWith("ui-guardrails/")) {
        if (!isKnownGuardrailsRule(norm)) continue;
        rules[norm] = spec;
        continue;
      }
      if (isKnownGuardrailsRule(norm) || norm.includes("/") || hasThirdPartyPlugins) {
        rules[norm] = spec;
      }
    }
  }
  return rules;
}
