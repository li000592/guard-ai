import { resolveComposedConfig } from "./config.mjs";
import { mergeUiDirs } from "./detect.mjs";
import { ESSENTIAL_RULES, GUARDRAILS_IGNORES, buildGuardrailsRules } from "./rules-preset.mjs";

/**
 * Create an Oxlint / Vite+ `lint` config object backed by `guard-ai/eslint-plugin`.
 * Accepts either explicit Oxlint preset options or a composed `guard.config` object directly
 * (honoring `extends`, `lint.level`, `lint.plugins`, `lint.rules`, `electronLayout`, `dirs`, `ignores`, `stack`, `strictReact`, `strict`, and `explanatoryComments`).
 *
 * @param {import("./oxlint.d.ts").OxlintPresetOptions} [options]
 * @returns {import("./oxlint.d.ts").OxlintPresetConfig}
 */
export function createOxlintConfig(options = {}) {
  const resolved = options?.extends ? resolveComposedConfig(options).config : options;
  const dirs = mergeUiDirs(options.layout ?? resolved.dirs ?? {}, resolved);
  const rawPlugins = resolved.lint?.plugins ?? options.plugins ?? options.jsPlugins;
  const extraJsPlugins = Array.isArray(rawPlugins)
    ? rawPlugins.filter((p) => typeof p === "string" && p.trim()).map((p) => p.trim())
    : [];
  const jsPlugins = [...new Set(["guard-ai/eslint-plugin", ...extraJsPlugins])];
  const rules = buildGuardrailsRules({
    stackKind: resolved.stack ?? "web",
    dirs,
    level: resolved.lint?.level ?? options.level,
    strictReact: Boolean(resolved.strictReact),
    strict: Boolean(resolved.strict),
    explanatoryComments: Boolean(resolved.explanatoryComments),
    allowUseEffect: options.allowUseEffect ?? [],
    ruleOverrides: resolved.lint?.rules ?? options.ruleOverrides,
    allowTicketId: Boolean(resolved.allowTicketId ?? options.allowTicketId),
    plugins: rawPlugins,
  });
  const extraIgnores = resolved.ignores ?? options.ignores;
  const ignorePatterns = Array.isArray(options.ignorePatterns)
    ? [...options.ignorePatterns]
    : Array.isArray(extraIgnores) && extraIgnores.length
      ? [...new Set([...GUARDRAILS_IGNORES, ...extraIgnores])]
      : [...GUARDRAILS_IGNORES];
  return {
    ignorePatterns,
    jsPlugins,
    rules: /** @type {any} */ (rules),
  };
}

export {
  ESSENTIAL_RULES,
  GUARDRAILS_IGNORES,
  DEFAULT_RULES,
  STRICT_BANLIST_RULES,
  TS_SAFETY_RULES,
} from "./rules-preset.mjs";
