import fs from "node:fs";
import Module from "node:module";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import plugin from "./eslint-plugin.mjs";

const require = createRequire(import.meta.url);
const packageRoot = fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));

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

function typescriptMajor(ts) {
  const raw = ts?.versionMajorMinor ?? ts?.version ?? "0";
  return Number(String(raw).split(".")[0]);
}

function tryResolveTypescript(fromFile) {
  try {
    const req = createRequire(fromFile);
    const resolved = req.resolve("typescript");
    const ts = req(resolved);
    if (typescriptMajor(ts) > 0 && typescriptMajor(ts) < 7) return resolved;
  } catch {
    return null;
  }
  return null;
}

export function resolveSupportedTypescriptPath() {
  const nested = path.join(packageRoot, "node_modules", "typescript", "package.json");
  const sibling = path.join(packageRoot, "..", "typescript", "package.json");
  const candidates = [
    pathToFileURL(path.join(packageRoot, "package.json")),
    import.meta.url,
  ];
  if (fs.existsSync(nested)) candidates.unshift(pathToFileURL(nested));
  if (fs.existsSync(sibling)) candidates.unshift(pathToFileURL(sibling));

  for (const fromFile of candidates) {
    const resolved = tryResolveTypescript(fromFile);
    if (resolved) return resolved;
  }
  throw new Error(
    "TypeScript parser needs typescript <7 bundled with guard-ai; typescript-eslint cannot load the target repo TypeScript 7 API",
  );
}

export function resolveBundledTsParser() {
  const tsPath = resolveSupportedTypescriptPath();
  const originalResolve = Module._resolveFilename;
  Module._resolveFilename = function resolveTypescriptForParser(request, parent, isMain, options) {
    if (request === "typescript") return tsPath;
    return originalResolve.call(this, request, parent, isMain, options);
  };
  try {
    return require("@typescript-eslint/parser");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error("Failed to load @typescript-eslint/parser: " + message);
  } finally {
    Module._resolveFilename = originalResolve;
  }
}

export const DEFAULT_RULES = {
  "no-empty": ["error", { allowEmptyCatch: false }],
  "no-eval": "error",
  "no-implied-eval": "error",
  "ui-guardrails/no-suppression-comments": "error",
  "ui-guardrails/ui-layer-boundary": "error",
  "ui-guardrails/no-danger": "error",
  "ui-guardrails/no-sync-ipc-and-exec": "error",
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

export function commentsRuleEnabled(strictReact, strict, explanatoryComments = false) {
  return Boolean(strictReact || strict || explanatoryComments);
}

export function buildEslintConfigObject(
  info,
  strictReact,
  pluginImpl = plugin,
  strict = false,
  explanatoryComments = false,
) {
  const layout = {
    main: info.dirs.main,
    preload: info.dirs.preload,
    renderer: info.dirs.renderer,
  };
  const rules = {
    ...DEFAULT_RULES,
    ...(strict ? STRICT_BANLIST_RULES : {}),
  };
  if (info.stack.kind === "electron") {
    rules["ui-guardrails/electron-boundary"] = ["error", layout];
  }
  if (commentsRuleEnabled(strictReact, strict, explanatoryComments)) {
    rules["ui-guardrails/no-explanatory-comments"] = "error";
  }
  if (strictReact || strict) {
    rules["ui-guardrails/no-product-use-effect"] = ["error", { ...layout, allow: [] }];
  }
  const tsParser = resolveBundledTsParser();
  return {
    files: ["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"],
    ignores: GUARDRAILS_IGNORES,
    languageOptions: {
      parser: tsParser,
      parserOptions: { ecmaFeatures: { jsx: true }, sourceType: "module", ecmaVersion: "latest" },
    },
    plugins: { "ui-guardrails": pluginImpl },
    rules,
  };
}

export function renderEslintConfigSource(info, strictReact, strict = false, explanatoryComments = false) {
  const layout = {
    main: info.dirs.main,
    preload: info.dirs.preload,
    renderer: info.dirs.renderer,
  };
  const boundary =
    info.stack.kind === "electron"
      ? `      "ui-guardrails/electron-boundary": ["error", layout],\n`
      : "";
  const comments = commentsRuleEnabled(strictReact, strict, explanatoryComments)
    ? `      "ui-guardrails/no-explanatory-comments": "error",\n`
    : "";
  const effect = strictReact || strict
    ? `      "ui-guardrails/no-product-use-effect": ["error", { ...layout, allow: [] }],\n`
    : "";
  const strictLines = strict
    ? Object.keys(STRICT_BANLIST_RULES)
        .map((r) => `      "${r}": "error",\n`)
        .join("")
    : "";
  const needsLayout = info.stack.kind === "electron" || strictReact || strict;
  const layoutLine = needsLayout ? `const layout = ${JSON.stringify(layout)};\n\n` : "";
  const ignores = JSON.stringify(GUARDRAILS_IGNORES);
  return `import guardrails from "guard-ai/eslint-plugin";
import { resolveBundledTsParser } from "guard-ai/eslint-config";

const tsParser = resolveBundledTsParser();

${layoutLine}const config = [
  { ignores: ${ignores} },
  {
    files: ["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"],
    languageOptions: {
      parser: tsParser,
      parserOptions: { ecmaFeatures: { jsx: true }, sourceType: "module", ecmaVersion: "latest" },
    },
    plugins: { "ui-guardrails": guardrails },
    rules: {
      "no-empty": ["error", { allowEmptyCatch: false }],
      "no-eval": "error",
      "no-implied-eval": "error",
${comments}      "ui-guardrails/no-suppression-comments": "error",
      "ui-guardrails/ui-layer-boundary": "error",
      "ui-guardrails/no-danger": "error",
      "ui-guardrails/no-sync-ipc-and-exec": "error",
${strictLines}${boundary}${effect}    },
  },
];

export default config;
`;
}
