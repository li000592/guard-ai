function toDirList(value) {
  if (typeof value === "string" && value.trim()) return [value.trim()];
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  return undefined;
}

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
