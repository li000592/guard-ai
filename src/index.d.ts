export type UiStack = "tauri" | "web" | "electron";
export type CppStack = "drogon";
export type GuardStack = UiStack | CppStack;
export type GuardKind = "ui" | "cpp" | "fullstack";
export type GuardTool = "antigravity" | "cursor" | "claude" | "copilot";

export interface UiVerifyConfig {
  /** Command used by `scripts/verify.mjs --launch` (e.g. `"pnpm dev"`). */
  cmd?: string;
  /** Target URL checked during UI verification (e.g. `"http://127.0.0.1:5173"`). */
  url?: string;
  /** Require fresh image evidence when UI files are modified (default: `true`). */
  screenshot?: boolean;
  /** Directory scanned for verification evidence artifacts (default: `".guardrails/evidence"`). */
  evidenceDir?: string;
  /** Custom verify doctor command overriding `node scripts/verify.mjs --doctor` (e.g. `"npm run verify -- --doctor"`). */
  doctorCmd?: string;
  /** Custom offline/Vitest-Browser/Playwright command run by `scripts/verify.mjs --screenshot` that writes PNGs into `.guardrails/evidence/`. */
  screenshotCmd?: string;
}

export interface CppVerifyConfig {
  /** CMake build directory containing `compile_commands.json` (auto-detected if omitted). */
  buildDir?: string;
  /** Run `clang-tidy` during `gai check` when `compile_commands.json` is available (default: `true`). */
  clangTidy?: boolean;
  /** Optional C++ test command (e.g. `"ctest --test-dir build --output-on-failure"`). */
  testCmd?: string;
}

export interface UiDirsConfig {
  main?: string[];
  preload?: string[];
  renderer?: string[];
}

export interface CppDirsConfig {
  core?: string[];
  hal?: string[];
  infra?: string[];
  platforms?: string[];
  unitTests?: string[];
  httpTests?: string[];
}

export type GuardDirsConfig = UiDirsConfig & CppDirsConfig;

export interface GuardIntegrityConfig {
  /** Base git ref compared via `git merge-base` (e.g. `"origin/main"`). */
  base?: string;
  /** When true, fail `gai integrity` in CI if no base commit can be resolved (default: `false`, warns). */
  strictCi?: boolean;
}

export interface GuardBaseConfig {
  /** Explicit project kind overriding auto-detected JS/C++ capabilities. */
  kind?: GuardKind;
  /** AI coding tool adapters to scaffold (defaults to detected tools, or `["antigravity"]`). */
  tools?: GuardTool[];
  /** Enable burn-in telemetry logging to `.guardrails/log.jsonl` (default: `true`). */
  burnIn?: boolean;
  /** Extra ignore globs appended to default and `.gitignore` patterns. */
  ignores?: string[];
  /** Custom lint command run by `gai lint` / `gai check` instead of raw `vp lint`. */
  lintCmd?: string;
  /** Inject compact `AGENTS.md` block (enforcement matrix + CLI commands only). */
  compactAgents?: boolean;
  /** Git diff integrity settings (base branch and strict CI enforcement). */
  integrity?: GuardIntegrityConfig;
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
