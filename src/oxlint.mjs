import { GUARDRAILS_IGNORES, buildGuardrailsRules } from "./rules-preset.mjs";

/**
 * Create an Oxlint / Vite+ `lint` config object backed by `guard-ai/eslint-plugin`.
 * Dynamic directory layouts (`main`/`preload`/`renderer`) and `allow` lists are
 * parameterized here so target repos never copy-paste the full rule table.
 *
 * @param {import("./oxlint.d.ts").OxlintPresetOptions} [options]
 * @returns {import("./oxlint.d.ts").OxlintPresetConfig}
 */
export function createOxlintConfig(options = {}) {
  const dirs = options.layout ?? options.dirs ?? {};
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
    : [...GUARDRAILS_IGNORES];
  return {
    ignorePatterns,
    jsPlugins: ["guard-ai/eslint-plugin"],
    rules,
  };
}

export { GUARDRAILS_IGNORES, DEFAULT_RULES, STRICT_BANLIST_RULES } from "./rules-preset.mjs";
