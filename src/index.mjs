/**
 * Type-safe helper for authoring `guard.config.mjs` (Vite / Vite+ style).
 * @template {import("./index.d.ts").GuardConfig} T
 * @param {T} config
 * @returns {T}
 */
export function defineConfig(config) {
  return config;
}

export { loadUserConfig, readConfigSync, findConfigFile } from "./config.mjs";
export { analyzeDiffIntegrity, runIntegrity } from "./integrity.mjs";
export { extractAddedDepsFromDiff, verifyNpmPackages, runVerifyDeps } from "./verify-deps.mjs";
