import type { CppDirsConfig, GuardConfig } from "./index.d.ts";

export type DirInput = string | string[];

export interface ElectronPresetOptions {
  /** Main-process directory or file path(s), e.g. `"src/electron"` or `["src/main"]`. */
  main?: DirInput;
  /** Preload directory or file path(s), e.g. `"src/electron/preload.ts"`. */
  preload?: DirInput;
  /** Renderer UI directory path(s), e.g. `"src/renderer"`. */
  renderer?: DirInput;
}

export interface ReactPresetOptions {
  /** `"ban"` enables `ui-guardrails/no-product-use-effect`; `"allow"` keeps it off. */
  effects?: "ban" | "allow";
}

export interface CppPresetOptions {
  /** Enable multi-product hardware isolation rules. */
  multiProduct?: boolean;
  /** Enable or disable OpenWrt checks (`false` disables). */
  openwrt?: boolean;
  /** Custom C++ layer directories (`core`, `hal`, `infra`, `platforms`, `unitTests`, `httpTests`). */
  dirs?: CppDirsConfig;
}

export interface DrogonPresetOptions extends CppPresetOptions {}

export interface OpenWrtPresetOptions {
  /** Enable or disable OpenWrt checks (default: `true`). */
  enabled?: boolean;
  /** Custom C++ layer directories (`core`, `hal`, `infra`, `platforms`, `unitTests`, `httpTests`). */
  dirs?: CppDirsConfig;
}

export type BuiltinPresetName = "react" | "electron" | "tauri" | "web" | "cpp" | "drogon" | "openwrt";
export type LegacyKindAlias = "ui" | "cpp" | "fullstack";

export type GuardPreset = GuardConfig & { readonly __preset?: string };

export declare const PRESET_NAMES: readonly BuiltinPresetName[];
export declare const LEGACY_KIND_ALIASES: Record<LegacyKindAlias, () => GuardPreset>;

export declare function electron(options?: ElectronPresetOptions): GuardPreset;
export declare function react(options?: ReactPresetOptions): GuardPreset;
export declare function tauri(): GuardPreset;
export declare function web(): GuardPreset;
export declare function cpp(options?: CppPresetOptions): GuardPreset;
export declare function drogon(options?: DrogonPresetOptions): GuardPreset;
export declare function openwrt(options?: OpenWrtPresetOptions): GuardPreset;
/** Composable TypeScript safety rules preset (`no-explicit-any`, `no-unsafe-cast`). */
export declare function typescript(options?: { typecheck?: boolean | { cmd?: string; tsconfig?: string } }): GuardPreset;
export declare function resolvePreset(name: string): GuardPreset | null;
