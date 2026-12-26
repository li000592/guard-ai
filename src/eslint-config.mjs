import { createRequire } from "node:module";
import plugin from "./eslint-plugin.mjs";

const require = createRequire(import.meta.url);

export const GUARDRAILS_IGNORES = [
  "**/node_modules/**",
  "**/dist/**",
  "**/out/**",
  "**/build/**",
  "**/coverage/**",
  ".guardrails/**",
  "**/src/generated/**",
  "**/src-tauri/target/**",
  "**/src-tauri/gen/**",
];

export function resolveBundledTsParser() {
  try {
    return require("@typescript-eslint/parser");
  } catch {
    return undefined;
  }
}

export function buildEslintConfigObject(info, strictReact, pluginImpl = plugin) {
  const layout = {
    main: info.dirs.main,
    preload: info.dirs.preload,
    renderer: info.dirs.renderer,
  };
  const rules = {
    "no-empty": ["error", { allowEmptyCatch: false }],
    "no-eval": "error",
    "no-implied-eval": "error",
    "ui-guardrails/no-explanatory-comments": "error",
    "ui-guardrails/no-suppression-comments": "error",
    "ui-guardrails/ui-layer-boundary": "error",
  };
  if (info.stack.kind === "electron") {
    rules["ui-guardrails/electron-boundary"] = ["error", layout];
  }
  if (strictReact) {
    rules["ui-guardrails/no-product-use-effect"] = ["error", { ...layout, allow: [] }];
  }
  const tsParser = resolveBundledTsParser();
  return {
    files: ["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"],
    ignores: GUARDRAILS_IGNORES,
    languageOptions: {
      ...(tsParser ? { parser: tsParser } : {}),
      parserOptions: { ecmaFeatures: { jsx: true }, sourceType: "module", ecmaVersion: "latest" },
    },
    plugins: { "ui-guardrails": pluginImpl },
    rules,
  };
}

export function renderEslintConfigSource(info, strictReact) {
  const layout = {
    main: info.dirs.main,
    preload: info.dirs.preload,
    renderer: info.dirs.renderer,
  };
  const boundary =
    info.stack.kind === "electron"
      ? `      "ui-guardrails/electron-boundary": ["error", layout],\n`
      : "";
  const effect = strictReact
    ? `      "ui-guardrails/no-product-use-effect": ["error", { ...layout, allow: [] }],\n`
    : "";
  const needsLayout = info.stack.kind === "electron" || strictReact;
  const layoutLine = needsLayout ? `const layout = ${JSON.stringify(layout)};\n\n` : "";
  const ignores = JSON.stringify(GUARDRAILS_IGNORES);
  return `import { createRequire } from "node:module";
import guardrails from "guard-ai/eslint-plugin";

const require = createRequire(import.meta.url);
let tsParser;
try {
  tsParser = require("@typescript-eslint/parser");
} catch {
  try {
    tsParser = require(require.resolve("@typescript-eslint/parser", { paths: [require.resolve("guard-ai/package.json")] }));
  } catch {
    tsParser = undefined;
  }
}

${layoutLine}const config = [
  { ignores: ${ignores} },
  {
    files: ["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"],
    languageOptions: {
      ...(tsParser ? { parser: tsParser } : {}),
      parserOptions: { ecmaFeatures: { jsx: true }, sourceType: "module", ecmaVersion: "latest" },
    },
    plugins: { "ui-guardrails": guardrails },
    rules: {
      "no-empty": ["error", { allowEmptyCatch: false }],
      "no-eval": "error",
      "no-implied-eval": "error",
      "ui-guardrails/no-explanatory-comments": "error",
      "ui-guardrails/no-suppression-comments": "error",
      "ui-guardrails/ui-layer-boundary": "error",
${boundary}${effect}    },
  },
];

export default config;
`;
}
