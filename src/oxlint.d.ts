import type {
  GuardLintConfig,
  GuardLintLevel,
  GuardPresetEntry,
  GuardRuleEntry,
  UiDirsConfig,
  UiStack,
} from "./index.js";

export interface OxlintPresetOptions {
  /** Composable presets from `guard-ai/presets` (when passing a `guard.config` object directly). */
  extends?: GuardPresetEntry[];
  /** Target UI stack preset (default: `"web"`). */
  stack?: UiStack;
  /** Directory layout overrides for Electron boundary / React hook rules. */
  layout?: UiDirsConfig;
  /** Alias for `layout` matching `guard.config.mjs`. */
  dirs?: UiDirsConfig;
  /** Explicit Electron layout matching `guard.config.mjs` (takes precedence over `dirs`/`layout`). */
  electronLayout?: UiDirsConfig;
  /** Grouped lint config (`level`, `plugins`, `rules`, `ignores`, `cmd`) matching `guard.config.mjs`. */
  lint?: GuardLintConfig;
  /** Extra Oxlint JS plugins appended to `jsPlugins`. */
  plugins?: Record<string, unknown> | string[];
  /** Alias for string-array `plugins` appended to `jsPlugins`. */
  jsPlugins?: string[];
  /** Rule strictness tier (`"essential"` | `"recommended"` | `"strict"`). */
  level?: GuardLintLevel;
  /** Per-rule severity or option overrides. */
  ruleOverrides?: Record<string, GuardRuleEntry>;
  /** Ban `useEffect`/`useLayoutEffect` in UI product code (default: `false`). */
  strictReact?: boolean;
  /** Enable full strict API banlist preset (default: `false`). */
  strict?: boolean;
  /** Enforce `no-explanatory-comments` (default: `false`; also enabled by `strict` or `strictReact`). */
  explanatoryComments?: boolean;
  /** Allow ticket ids such as `PROJ-1234` as suppression provenance (default: `false`). */
  allowTicketId?: boolean;
  /** Optional allowlist prefixes for `ui-guardrails/no-product-use-effect`. */
  allowUseEffect?: string[];
  /** Extra ignore globs matching `guard.config.mjs` (appended to `GUARDRAILS_IGNORES`). */
  ignores?: string[];
  /** Custom ignore patterns (replaces `GUARDRAILS_IGNORES`). */
  ignorePatterns?: string[];
}

export interface OxlintPresetConfig {
  ignorePatterns: string[];
  jsPlugins: string[];
  rules: Record<string, GuardRuleEntry>;
}

export declare const ESSENTIAL_RULES: Record<string, string>;
export declare const GUARDRAILS_IGNORES: string[];
export declare const DEFAULT_RULES: Record<string, string | [string, Record<string, unknown>]>;
export declare const STRICT_BANLIST_RULES: Record<string, string | [string, Record<string, unknown>]>;
export declare const TS_SAFETY_RULES: Record<string, string>;
export declare function createOxlintConfig(options?: OxlintPresetOptions): OxlintPresetConfig;
