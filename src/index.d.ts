export type GuardStack = "tauri" | "web" | "electron" | "drogon";
export type GuardTool = "antigravity" | "cursor" | "claude" | "copilot";

export interface GuardVerifyConfig {
  /** Command used by `scripts/verify.mjs --launch` (e.g. `"pnpm dev"`). */
  cmd?: string;
  /** Target URL checked during UI verification (e.g. `"http://127.0.0.1:5173"`). */
  url?: string;
}

export interface GuardDirsConfig {
  main?: string[];
  preload?: string[];
  renderer?: string[];
  core?: string[];
  hal?: string[];
  infra?: string[];
  platforms?: string[];
  unitTests?: string[];
  httpTests?: string[];
}

export interface GuardConfig {
  /** Target stack preset (auto-detected if omitted). */
  stack?: GuardStack;
  /** AI coding tool adapters to scaffold (defaults to `["cursor", "claude", "copilot"]`). */
  tools?: GuardTool[];
  /** Enable burn-in telemetry logging to `.guardrails/log.jsonl` (default: `true`). */
  burnIn?: boolean;
  /** Ban `useEffect`/`useLayoutEffect` in UI product code outside `hooks/use*.ts` and tests (default: `false`). */
  strictReact?: boolean;
  /** Enable the full strict API banlist preset (use with `gai baseline` on existing repos). */
  strict?: boolean;
  /** Enforce `no-explanatory-comments` (default: `false`; also enabled by `strict` or `strictReact`). */
  explanatoryComments?: boolean;
  /** Enable Drogon multi-product isolation rules (auto-detected from `platforms/` when omitted). */
  multiProduct?: boolean;
  /** Optional custom directory layout overrides (Electron roles or Drogon `core` / `hal` / `platforms` / `unitTests`). */
  dirs?: GuardDirsConfig;
  /** Verification harness settings consumed by `scripts/verify.mjs`. */
  verify?: GuardVerifyConfig;
}

/** Alias kept for backward compatibility. */
export type GuardrailsConfig = GuardConfig;

export declare function defineConfig(config: GuardConfig): GuardConfig;
