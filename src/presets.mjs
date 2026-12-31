import { TS_SAFETY_RULES } from "./rules-preset.mjs";

function toDirList(value) {
  if (typeof value === "string" && value.trim()) return [value.trim()];
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  return undefined;
}

/**
 * Canonical orthogonal composable preset names accepted in `extends`.
 */
export const PRESET_NAMES = ["react", "electron", "tauri", "web", "cpp", "drogon", "openwrt"];

/**
 * Electron desktop preset. Configures `kind: "ui"`, `stack: "electron"`,
 * and optional `main` / `preload` / `renderer` process directory boundaries.
 *
 * @param {import("./presets.d.ts").ElectronPresetOptions} [options]
 */
export function electron(options = {}) {
  const layout = {};
  const main = toDirList(options.main);
  const preload = toDirList(options.preload);
  const renderer = toDirList(options.renderer);
  if (main) layout.main = main;
  if (preload) layout.preload = preload;
  if (renderer) layout.renderer = renderer;

  const preset = {
    __preset: "electron",
    kind: "ui",
    stack: "electron",
  };
  if (Object.keys(layout).length) {
    preset.electronLayout = layout;
  }
  return preset;
}

/**
 * React UI preset. Set `{ effects: "ban" }` to forbid `useEffect`/`useLayoutEffect`
 * in product code outside custom hooks and tests.
 *
 * @param {import("./presets.d.ts").ReactPresetOptions} [options]
 */
export function react(options = {}) {
  const preset = {
    __preset: "react",
    kind: "ui",
  };
  if (options.effects === "ban") preset.strictReact = true;
  else if (options.effects === "allow") preset.strictReact = false;
  return preset;
}

/**
 * Tauri v2 desktop preset.
 */
export function tauri() {
  return {
    __preset: "tauri",
    kind: "ui",
    stack: "tauri",
  };
}

/**
 * Web UI (Vite / React / SPA) preset.
 */
export function web() {
  return {
    __preset: "web",
    kind: "ui",
    stack: "web",
  };
}

/**
 * C++20/23 base preset. Compose with `drogon()` or `openwrt()`, or with UI presets
 * such as `react()` / `web()` / `electron()` / `tauri()` instead of `kind: "fullstack"`.
 *
 * @param {import("./presets.d.ts").CppPresetOptions} [options]
 */
export function cpp(options = {}) {
  const preset = {
    __preset: "cpp",
    kind: "cpp",
  };
  if (typeof options.multiProduct === "boolean") preset.multiProduct = options.multiProduct;
  if (typeof options.openwrt === "boolean") preset.openwrt = options.openwrt;
  if (options.dirs && typeof options.dirs === "object") preset.dirs = options.dirs;
  return preset;
}

/**
 * Drogon C++20/23 backend preset.
 *
 * @param {import("./presets.d.ts").DrogonPresetOptions} [options]
 */
export function drogon(options = {}) {
  const preset = {
    __preset: "drogon",
    kind: "cpp",
    stack: "drogon",
  };
  if (typeof options.multiProduct === "boolean") preset.multiProduct = options.multiProduct;
  if (typeof options.openwrt === "boolean") preset.openwrt = options.openwrt;
  if (options.dirs && typeof options.dirs === "object") preset.dirs = options.dirs;
  return preset;
}

/**
 * OpenWrt C/C++ preset. Enables OpenWrt safety checks alongside C++ rules.
 *
 * @param {import("./presets.d.ts").OpenWrtPresetOptions} [options]
 */
export function openwrt(options = {}) {
  const preset = {
    __preset: "openwrt",
    kind: "cpp",
    openwrt: options.enabled !== undefined ? Boolean(options.enabled) : true,
  };
  if (options.dirs && typeof options.dirs === "object") preset.dirs = options.dirs;
  return preset;
}

/**
 * TypeScript safety rules preset (`no-explicit-any`, `no-unsafe-cast`).
 * Pass `{ typecheck: true }` (or `{ typecheck: { cmd, tsconfig } }`) to also run `tsc --noEmit` during `gai check`.
 *
 * @param {{ typecheck?: boolean | { enabled?: boolean; cmd?: string; tsconfig?: string } }} [options]
 */
export function typescript(options = {}) {
  const preset = {
    __preset: "typescript",
    lint: { rules: { ...TS_SAFETY_RULES } },
  };
  if (options?.typecheck !== undefined) preset.typecheck = options.typecheck;
  return preset;
}

const PRESET_FACTORIES = {
  react,
  electron,
  tauri,
  web,
  cpp,
  drogon,
  openwrt,
};

/**
 * Backwards-compatible internal aliases for legacy `kind` values (`ui`, `cpp`, `fullstack`).
 */
export const LEGACY_KIND_ALIASES = {
  ui: () => ({ __preset: "ui", kind: "ui" }),
  cpp,
  fullstack: () => ({ __preset: "fullstack", kind: "fullstack" }),
};

/**
 * Resolve a built-in preset name or legacy kind alias string to a preset object.
 * Returns `null` for unknown names.
 *
 * @param {string} name
 */
export function resolvePreset(name) {
  if (typeof name !== "string") return null;
  const key = name.trim().toLowerCase();
  if (!key) return null;
  if (Object.prototype.hasOwnProperty.call(PRESET_FACTORIES, key)) {
    return PRESET_FACTORIES[key]();
  }
  if (Object.prototype.hasOwnProperty.call(LEGACY_KIND_ALIASES, key)) {
    return LEGACY_KIND_ALIASES[key]();
  }
  return null;
}
