import type { UiDirsConfig, UiStack } from "./index.js";

export interface OxlintPresetOptions {
  /** Target UI stack preset (default: `"web"`). */
  stack?: UiStack;
  /** Directory layout overrides for Electron boundary / React hook rules. */
  layout?: UiDirsConfig;
  /** Alias for `layout` matching `guard.config.mjs`. */
  dirs?: UiDirsConfig;
  /** Ban `useEffect`/`useLayoutEffect` in UI product code (default: `false`). */
  strictReact?: boolean;
  /** Enable full strict API banlist preset (default: `false`). */
  strict?: boolean;
  /** Enforce `no-explanatory-comments` (default: `false`; also enabled by `strict` or `strictReact`). */
  explanatoryComments?: boolean;
  /** Optional allowlist prefixes for `ui-guardrails/no-product-use-effect`. */
  allowUseEffect?: string[];
  /** Custom ignore patterns (defaults to `GUARDRAILS_IGNORES`). */
  ignorePatterns?: string[];
}

export interface OxlintPresetConfig {
  ignorePatterns: string[];
  jsPlugins: string[];
  rules: Record<string, string | [string, Record<string, unknown>]>;
}

export declare const GUARDRAILS_IGNORES: string[];
export declare const DEFAULT_RULES: Record<string, string | [string, Record<string, unknown>]>;
export declare const STRICT_BANLIST_RULES: Record<string, string | [string, Record<string, unknown>]>;
export declare function createOxlintConfig(options?: OxlintPresetOptions): OxlintPresetConfig;
