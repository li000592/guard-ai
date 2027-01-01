export type UiStack = "tauri" | "web" | "electron";
export type CppStack = "cpp" | "drogon" | "openwrt";
export type GuardStack = UiStack | CppStack;
export type BuiltinPresetName = "react" | "electron" | "tauri" | "web" | "cpp" | "drogon" | "openwrt";
/** Legacy category alias kept for backwards compatibility. Prefer composable `extends` presets. */
export type GuardKind = "ui" | "cpp" | "fullstack";
export type GuardTool = "antigravity" | "cursor" | "claude" | "copilot";

export type GuardLintLevel = "essential" | "recommended" | "strict";
export type GuardCiMode = "github" | "none";
export type GuardRuleEntry = "off" | "warn" | "error" | 0 | 1 | 2 | [string | number, ...unknown[]];

export interface GuardLintConfig {
  /** Rule strictness tier: `"essential"` (minimal), `"recommended"` (default), or `"strict"` (full banlist + comments + useEffect). */
  level?: GuardLintLevel;
  /** Third-party ESLint flat-config plugins map (`{ foo: plugin }`) or Oxlint `jsPlugins` array (`["eslint-plugin-foo"]`). */
  plugins?: Record<string, unknown> | string[];
  /** Per-rule severity or option overrides applied on top of the selected preset (supports built-in and third-party ESLint/Oxlint rules). */
  rules?: Record<string, GuardRuleEntry>;
  /** Stricter rule tier enforced only on changed files during `gai lint --changed` / `gai check --changed` (keeps whole-repo `vp lint` green on legacy code). */
  changedLevel?: GuardLintLevel;
  /** Extra rule overrides enforced only on changed files during `gai lint --changed` / `gai check --changed`. */
  changedRules?: Record<string, GuardRuleEntry>;
  /** Extra ignore globs appended to default and `.gitignore` patterns. */
  ignores?: string[];
  /** Custom lint command run by `gai lint` / `gai check` instead of raw `vp lint`. */
  cmd?: string;
}

export interface GuardAgentsConfig {
  /** AI coding tool adapters to scaffold (defaults to detected tools, or `["antigravity"]`). */
  tools?: GuardTool[];
  /** Inject compact `AGENTS.md` block (enforcement matrix + CLI commands only). */
  compact?: boolean;
  /** Relative POSIX path for Copilot skill files (e.g. `".agents/skills"` or `".github/skills"`). */
  skillsDir?: string;
  /** Maximum non-managed line count in `AGENTS.md` before `gai doctor` warns (default: `160`). */
  maxLines?: number;
  /** Maximum non-managed byte size in `AGENTS.md` before `gai doctor` warns (default: `8192`). */
  maxBytes?: number;
}

export interface UiVerifyConfig {
  /** Command used by `scripts/verify.mjs --launch` (e.g. `"pnpm dev"`). */
  cmd?: string;
  /** Target URL checked during UI verification (e.g. `"http://127.0.0.1:5173"`). */
  url?: string;
  /** Require fresh image evidence when UI files are modified (default: `true`). */
  screenshot?: boolean;
  /** Directory scanned for verification evidence artifacts (default: `".guardrails/evidence"`). */
  evidenceDir?: string;
  /** Alias for `evidenceDir` (e.g. `"artifacts"`). */
  evidence?: string;
  /** Custom verify doctor command overriding `node scripts/verify.mjs --doctor` (e.g. `"npm run verify -- --doctor"`). */
  doctorCmd?: string;
  /** Alias for `doctorCmd` (e.g. `"npm run verify"`). */
  run?: string;
  /** Path to feature map or feature registry file (default: `"docs/feature-map.md"`). */
  features?: string;
  /** Custom offline/Vitest-Browser/Playwright command run by `scripts/verify.mjs --screenshot` that writes PNGs into `.guardrails/evidence/`. */
  screenshotCmd?: string;
  /** Optional external exploratory fuzzing / property-testing command run by `scripts/verify.mjs --fuzz` (e.g. Bombadil). */
  fuzzCmd?: string;
  /** Optional benchmark command printing a JSON object of numeric metrics, checked by `gai perf`. */
  perfCmd?: string;
  /** Optional per-metric absolute budgets and regression thresholds for `gai perf`. */
  perfBudgets?: Record<string, { max?: number; maxRegressionPct?: number }>;
  /** Optional formal verification command (e.g. TLC / Lean `lake build`) checked by `gai doctor` and run by `gai check`. */
  formalCmd?: string;
  /** Fail `scripts/verify.mjs --screenshot` on Playwright `pageerror`, `console.error`, or blank screen (default: `true`). */
  failOnConsoleError?: boolean;
}

export interface CppVerifyConfig {
  /** CMake build directory containing `compile_commands.json` (auto-detected if omitted). */
  buildDir?: string;
  /** Run `clang-tidy` during `gai check` when `compile_commands.json` is available (default: `true`). */
  clangTidy?: boolean;
  /** Optional C++ test command (e.g. `"ctest --test-dir build --output-on-failure"`). */
  testCmd?: string;
  /** Optional formal verification command (e.g. TLC / Lean `lake build`) checked by `gai doctor` and run by `gai check`. */
  formalCmd?: string;
}

export interface UiDirsConfig {
  main?: string[];
  preload?: string[];
  renderer?: string[];
  /** When true, `ui-guardrails/electron-boundary` also forbids `import type` / `export type` across processes. */
  forbidTypeImports?: boolean;
}

export interface CppDirsConfig {
  core?: string[];
  hal?: string[];
  infra?: string[];
  platforms?: string[];
  unitTests?: string[];
  httpTests?: string[];
  uciWriter?: string;
}

export type GuardDirsConfig = UiDirsConfig & CppDirsConfig;

export interface GuardCustomRule {
  /** Unique rule identifier (used in diagnostics and burn-in telemetry). */
  id: string;
  /** File glob or list of globs to scan (e.g. `"src/**\/*.{ts,tsx}"`, `"core/**\/*.cpp"`). */
  files: string | string[];
  /** Optional glob or list of globs to exclude. */
  exclude?: string | string[];
  /** Regex pattern or string matched against comment/string-stripped code. */
  match: RegExp | string;
  /** Optional regex flags when `match` is a string (e.g. `"i"`, `"m"`). */
  flags?: string;
  /** Human-readable violation message. */
  message: string;
  /** Violation severity (default: `"error"`). */
  severity?: "error" | "warn";
  /** Language scanner mode (inferred from extension if omitted). */
  lang?: "js" | "cpp" | "any";
  /** Preserve string literal contents when matching `match` (comments remain stripped; default: `false`). */
  preserveStrings?: boolean;
  /** Allowlist pattern(s) skipped when matching the captured snippet or source line. */
  ignoreMatch?: RegExp | string | Array<RegExp | string>;
}

export interface GuardBoundaryRule {
  /** Unique boundary rule identifier. */
  id: string;
  /** Source file glob or list of globs (e.g. `"core/**\/*.cpp"`, `"src/domain/**\/*.ts"`). */
  from: string | string[];
  /** Optional glob or list of globs excluded from this boundary rule. */
  exclude?: string | string[];
  /** Forbidden import / `#include` target (string, glob, RegExp, or array). */
  forbidImportFrom: string | RegExp | Array<string | RegExp>;
  /** Human-readable violation message. */
  message: string;
  /** Violation severity (default: `"error"`). */
  severity?: "error" | "warn";
}

export interface GuardTypecheckConfig {
  /** Enable running `tsc --noEmit` inside `gai check` (default: `false`). */
  enabled?: boolean;
  /** Custom typecheck command overriding local `tsc --noEmit`. */
  cmd?: string;
  /** Explicit tsconfig path passed via `-p <tsconfig>`. */
  tsconfig?: string;
}

export interface GuardIntegrityConfig {
  /** Base git ref compared via `git merge-base` (e.g. `"origin/main"`). */
  base?: string;
  /** When true, fail `gai integrity` in CI if no base commit can be resolved (default: `false`, warns). */
  strictCi?: boolean;
}

export interface GuardVerifyDepsConfig {
  /** When true, `gai verify-deps` skips npm registry requests and warns with exit code `0` (for offline/intranet CI). */
  offline?: boolean;
}

export type GuardPresetEntry =
  | GuardConfig
  | BuiltinPresetName
  | GuardKind
  | false
  | null
  | undefined
  | GuardPresetEntry[];

export interface GuardBaseConfig {
  /** Composable presets from `guard-ai/presets` or shared team objects. Falsy entries are skipped and later entries override earlier ones. */
  extends?: GuardPresetEntry[];
  /** Legacy alias overriding auto-detected JS/C++ capabilities (prefer composable `extends` presets). */
  kind?: GuardKind;
  /** Grouped lint configuration (`level`, `plugins`, `rules`, `changedLevel`, `changedRules`, `ignores`, `cmd`). */
  lint?: GuardLintConfig;
  /** Grouped AI agent adapter configuration (`tools`, `compact`, `skillsDir`, `maxLines`, `maxBytes`). */
  agents?: GuardAgentsConfig;
  /** Run TypeScript `tsc --noEmit` (or custom command) inside `gai check`. */
  typecheck?: boolean | GuardTypecheckConfig;
  /** CI workflow scaffolding mode (`"github"` or `"none"`). */
  ci?: GuardCiMode;
  /** AI coding tool adapters to scaffold (defaults to detected tools, or `["antigravity"]`). */
  tools?: GuardTool[];
  /** Enable burn-in telemetry logging to `.guardrails/log.jsonl` (default: `true`). */
  burnIn?: boolean;
  /** Keep guard-ai local only: skip CI/package.json/.gitignore/eslint config edits and exclude generated files via `.git/info/exclude` (default: `false`). */
  local?: boolean;
  /** Default scan scope for `gai lint` and `gai check`: `"all"` (default) or `"changed"` (incremental git diff + untracked). */
  scope?: "all" | "changed";
  /** Extra ignore globs appended to default and `.gitignore` patterns. */
  ignores?: string[];
  /** Custom lint command run by `gai lint` / `gai check` instead of raw `vp lint`. */
  lintCmd?: string;
  /** Inject compact `AGENTS.md` block (enforcement matrix + CLI commands only). */
  compactAgents?: boolean;
  /** Declarative pattern-based custom rules enforced across JS/TS and C++ files. */
  customRules?: GuardCustomRule[];
  /** Declarative import / `#include` boundary rules enforced across JS/TS and C++ files. */
  boundaries?: GuardBoundaryRule[];
  /** Git diff integrity settings (base branch and strict CI enforcement). */
  integrity?: GuardIntegrityConfig;
  /** Dependency verification settings (e.g. intranet `offline` mode). */
  verifyDeps?: GuardVerifyDepsConfig;
  /** Allow ticket ids such as `PROJ-1234` as suppression provenance in addition to `https://` URLs (default: `false`). */
  allowTicketId?: boolean;
}

export interface UiGuardConfig extends GuardBaseConfig {
  kind?: "ui";
  /** Target UI stack preset (auto-detected if omitted). */
  stack?: UiStack;
  /** Ban `useEffect`/`useLayoutEffect` in UI product code outside `hooks/use*.ts` and tests (default: `false`). */
  strictReact?: boolean;
  /** Enable the full strict API banlist preset (use with `gai baseline` on existing repos). */
  strict?: boolean;
  /** Enforce `no-explanatory-comments` (default: `false`; also enabled by `strict` or `strictReact`). */
  explanatoryComments?: boolean;
  /** Optional custom directory layout overrides (Electron `main` / `preload` / `renderer`). */
  dirs?: UiDirsConfig;
  /** Explicit Electron process layout override (takes precedence over auto-detection and `dirs`). */
  electronLayout?: UiDirsConfig;
  /** UI verification harness settings consumed by `scripts/verify.mjs`, `gai doctor`, and `gai check`. */
  verify?: UiVerifyConfig;
}

export interface DrogonGuardConfig extends GuardBaseConfig {
  kind?: "cpp";
  /** Target C++ stack preset. */
  stack?: CppStack;
  /** Enable Drogon multi-product isolation rules (auto-detected from `platforms/` when omitted). */
  multiProduct?: boolean;
  /** Enable or disable OpenWrt C/C++ checks (default: auto-detected when `true` / omitted; set `false` to disable). */
  openwrt?: boolean;
  /** Optional custom directory layout overrides (`core` / `hal` / `infra` / `platforms` / `unitTests` / `httpTests`). */
  dirs?: CppDirsConfig;
  /** C++ verification settings consumed by `gai doctor` and `gai check`. */
  verify?: CppVerifyConfig;
}

export interface FullstackGuardConfig extends GuardBaseConfig {
  kind?: "fullstack";
  /** Target stack preset (auto-detected if omitted). */
  stack?: GuardStack;
  /** Ban `useEffect`/`useLayoutEffect` in UI product code outside `hooks/use*.ts` and tests (default: `false`). */
  strictReact?: boolean;
  /** Enable the full strict API banlist preset (use with `gai baseline` on existing repos). */
  strict?: boolean;
  /** Enforce `no-explanatory-comments` (default: `false`; also enabled by `strict` or `strictReact`). */
  explanatoryComments?: boolean;
  /** Enable Drogon multi-product isolation rules (auto-detected from `platforms/` when omitted). */
  multiProduct?: boolean;
  /** Enable or disable OpenWrt C/C++ checks (default: auto-detected when `true` / omitted; set `false` to disable). */
  openwrt?: boolean;
  /** Optional custom directory layout overrides for UI and C++ layers. */
  dirs?: GuardDirsConfig;
  /** Explicit Electron process layout override (takes precedence over auto-detection and `dirs`). */
  electronLayout?: UiDirsConfig;
  /** Relative path to the UI package directory containing `package.json` (e.g. `"src/assets/vite"`). */
  uiDir?: string;
  /** Relative path to the C++ / Drogon backend directory (e.g. `"services/drogon-server"`). */
  cppDir?: string;
  /** Combined UI and C++ verification settings. */
  verify?: UiVerifyConfig & CppVerifyConfig;
}

export type GuardConfig = UiGuardConfig | DrogonGuardConfig | FullstackGuardConfig;

/** Alias kept for backward compatibility. */
export type GuardrailsConfig = GuardConfig;

export declare function defineConfig<T extends GuardConfig>(config: T): T;
