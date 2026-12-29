import { mergeUiDirs } from "./detect.mjs";
import { GUARDRAILS_IGNORES, buildGuardrailsRules } from "./rules-preset.mjs";

/**
 * Create an Oxlint / Vite+ `lint` config object backed by `guard-ai/eslint-plugin`.
 * Accepts either explicit Oxlint preset options or a `guard.config.mjs` object directly
 * (honoring `electronLayout`, `dirs`, `ignores`, `stack`, `strictReact`, `strict`, and `explanatoryComments`).
 *
 * @param {import("./oxlint.d.ts").OxlintPresetOptions} [options]
 * @returns {import("./oxlint.d.ts").OxlintPresetConfig}
 */
export function createOxlintConfig(options = {}) {
  const dirs = mergeUiDirs(options.layout ?? options.dirs ?? {}, options);
  const rules = buildGuardrailsRules({
    stackKind: options.stack ?? "web",
    dirs,
    strictReact: Boolean(options.strictReact),
    strict: Boolean(options.strict),
    explanatoryComments: Boolean(options.explanatoryComments),
    allowUseEffect: options.allowUseEffect ?? [],
  });
  const ignorePatterns = Array.isArray(options.ignorePatterns)
    ? [...options.ignorePatterns]
    : Array.isArray(options.ignores) && options.ignores.length
      ? [...new Set([...GUARDRAILS_IGNORES, ...options.ignores])]
      : [...GUARDRAILS_IGNORES];
  return {
    ignorePatterns,
    jsPlugins: ["guard-ai/eslint-plugin"],
    rules,
  };
}

export { GUARDRAILS_IGNORES, DEFAULT_RULES, STRICT_BANLIST_RULES } from "./rules-preset.mjs";
