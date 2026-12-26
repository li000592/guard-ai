/**
 * Type-safe helper for authoring `guardrails.config.mjs` (Vite-style).
 * @template {import("./index.d.ts").GuardrailsConfig} T
 * @param {T} config
 * @returns {T}
 */
export function defineConfig(config) {
  return config;
}

export { loadUserConfig, readConfigSync, findConfigFile } from "./config.mjs";
