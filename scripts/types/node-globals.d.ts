// Minimal Node.js declarations for internal `tsc --noEmit` (checkJs) checks.
// Kept under scripts/types/ so it is not published in the npm package.

declare var process: any;
declare var Buffer: any;

declare module "node:path" {
  const path: any;
  export default path;
  export const join: any;
  export const resolve: any;
  export const dirname: any;
  export const basename: any;
  export const extname: any;
  export const relative: any;
  export const isAbsolute: any;
  export const sep: any;
}

declare module "node:fs" {
  const fs: any;
  export default fs;
}

declare module "node:url" {
  export const fileURLToPath: any;
  export const pathToFileURL: any;
}

declare module "node:child_process" {
  export const spawn: any;
  export const spawnSync: any;
  export const execFileSync: any;
}

declare module "node:module" {
  export const createRequire: any;
  export let _resolveFilename: any;
}

declare module "node:crypto" {
  const crypto: any;
  export default crypto;
  export const createHash: any;
}

declare module "node:os" {
  const os: any;
  export default os;
}
