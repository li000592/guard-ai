import fs from "node:fs";
import Module from "node:module";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import plugin from "./eslint-plugin.mjs";
import {
  DEFAULT_RULES,
  GUARDRAILS_IGNORES,
  STRICT_BANLIST_RULES,
  TS_SAFETY_RULES,
  buildEffectiveIgnores,
  buildGuardrailsRules,
  commentsRuleEnabled,
} from "./rules-preset.mjs";

export { DEFAULT_RULES, GUARDRAILS_IGNORES, STRICT_BANLIST_RULES, TS_SAFETY_RULES, buildEffectiveIgnores, commentsRuleEnabled };

const require = createRequire(import.meta.url);
const packageRoot = fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));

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

export function resolveSupportedTypescriptPath(cwd = null) {
  const nested = path.join(packageRoot, "node_modules", "typescript", "package.json");
  const sibling = path.join(packageRoot, "..", "typescript", "package.json");
  const candidates = [
    pathToFileURL(path.join(packageRoot, "package.json")),
    import.meta.url,
  ];
  if (fs.existsSync(nested)) candidates.unshift(pathToFileURL(nested));
  if (fs.existsSync(sibling)) candidates.unshift(pathToFileURL(sibling));
  if (cwd) {
    const hostPkg = path.join(cwd, "package.json");
    if (fs.existsSync(hostPkg)) candidates.push(pathToFileURL(hostPkg));
  }

  for (const fromFile of candidates) {
    const resolved = tryResolveTypescript(fromFile);
    if (resolved) return resolved;
  }
  throw new Error(
    "TypeScript parser needs typescript >=5 <7 installed (optional peer). Install `npm i -D eslint @typescript-eslint/parser \"typescript@<7\"` or use Oxlint via `guard-ai/oxlint`.",
  );
}

const TS_EXT_RE = /\.(?:[cm]?ts|tsx)$/i;
const TS_SCAN_SKIP = new Set(["node_modules", ".git", "dist", "build", "coverage", ".next", ".nuxt", "out"]);

function hasTypeScriptFiles(root, maxVisited = 2000) {
  if (!root || !fs.existsSync(root)) return false;
  const stack = [root];
  let visited = 0;
  while (stack.length > 0 && visited < maxVisited) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      visited += 1;
      if (entry.isDirectory()) {
        if (!TS_SCAN_SKIP.has(entry.name)) stack.push(path.join(dir, entry.name));
      } else if (entry.isFile() && TS_EXT_RE.test(entry.name)) {
        return true;
      }
      if (visited >= maxVisited) break;
    }
  }
  return false;
}

export function resolveBundledTsParser(cwd = null, options = {}) {
  let tsPath;
  try {
    tsPath = resolveSupportedTypescriptPath(cwd);
  } catch (err) {
    if (options?.optional) return null;
    throw err;
  }
  const originalResolve = Module._resolveFilename;
  Module._resolveFilename = function resolveTypescriptForParser(request, parent, isMain, options) {
    if (request === "typescript") return tsPath;
    return originalResolve.call(this, request, parent, isMain, options);
  };
  try {
    try {
      return require("@typescript-eslint/parser");
    } catch (firstErr) {
      if (cwd && fs.existsSync(path.join(cwd, "package.json"))) {
        return createRequire(path.join(cwd, "package.json"))("@typescript-eslint/parser");
      }
      throw firstErr;
    }
  } catch (err) {
    if (options?.optional) return null;
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to load @typescript-eslint/parser: ${message}. Install optional peers with \`npm i -D eslint @typescript-eslint/parser "typescript@<7"\` or use Oxlint via \`guard-ai/oxlint\`.`,
    );
  } finally {
    Module._resolveFilename = originalResolve;
  }
}

export function buildEslintConfigObject(
  info,
  strictReact,
  pluginImpl = plugin,
  strict = false,
  explanatoryComments = false,
  extraIgnores = [],
  { level = undefined, ruleOverrides = undefined, allowTicketId = false, plugins = undefined } = {},
) {
  const extraPlugins =
    plugins && typeof plugins === "object" && !Array.isArray(plugins) ? plugins : {};
  const rules = {
    "no-implied-eval": "off",
    ...buildGuardrailsRules({
      stackKind: info.stack.kind,
      dirs: info.dirs,
      level,
      strictReact,
      strict,
      explanatoryComments,
      ruleOverrides,
      allowTicketId,
      plugins: extraPlugins,
    }),
  };
  const ignores = buildEffectiveIgnores(info.root, extraIgnores);
  const tsParser = resolveBundledTsParser(info.root, { optional: true });
  if (tsParser) {
    return {
      files: ["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"],
      ignores,
      languageOptions: {
        parser: tsParser,
        parserOptions: { ecmaFeatures: { jsx: true }, sourceType: "module", ecmaVersion: "latest" },
      },
      plugins: { "ui-guardrails": pluginImpl, ...extraPlugins },
      rules,
    };
  }
  if (info.ts === true || hasTypeScriptFiles(info.root)) {
    resolveBundledTsParser(info.root);
  }
  return {
    files: ["**/*.{js,mjs,cjs,jsx}"],
    ignores,
    languageOptions: {
      parserOptions: { ecmaFeatures: { jsx: true }, sourceType: "module", ecmaVersion: "latest" },
    },
    plugins: { "ui-guardrails": pluginImpl, ...extraPlugins },
    rules,
  };
}

export function renderEslintConfigSource(
  info,
  strictReact,
  strict = false,
  explanatoryComments = false,
  extraIgnores = [],
  allowTicketId = false,
) {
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
  const ignores = JSON.stringify(buildEffectiveIgnores(info.root, extraIgnores));
  return `import guardrails from "guard-ai/eslint-plugin";
import { resolveBundledTsParser } from "guard-ai/eslint-config";

const tsParser = resolveBundledTsParser(null, { optional: true });

${layoutLine}const rules = {
  "no-empty": ["error", { allowEmptyCatch: false }],
  "no-eval": "error",
  "no-implied-eval": "off",
${comments}  "ui-guardrails/no-implied-eval": "error",
  "ui-guardrails/no-suppression-comments": ${
    allowTicketId ? '["error", { allowTicketId: true }]' : '"error"'
  },
  "ui-guardrails/ui-layer-boundary": "error",
  "ui-guardrails/no-danger": "error",
  "ui-guardrails/no-sync-ipc-and-exec": "error",
  "ui-guardrails/no-hot-path-allocations": "error",
${strictLines}${boundary}${effect}};

const config = [
  { ignores: ${ignores} },
  {
    files: ["**/*.{js,mjs,cjs,jsx}"],
    languageOptions: {
      parserOptions: { ecmaFeatures: { jsx: true }, sourceType: "module", ecmaVersion: "latest" },
    },
    plugins: { "ui-guardrails": guardrails },
    rules,
  },
  ...(tsParser
    ? [
        {
          files: ["**/*.{ts,mts,cts,tsx}"],
          languageOptions: {
            parser: tsParser,
            parserOptions: { ecmaFeatures: { jsx: true }, sourceType: "module", ecmaVersion: "latest" },
          },
          plugins: { "ui-guardrails": guardrails },
          rules,
        },
      ]
    : []),
];

export default config;
`;
}
