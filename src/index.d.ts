export type GuardrailsStack = "tauri" | "web" | "electron";
export type GuardrailsTool = "cursor" | "claude" | "copilot";

export interface GuardrailsVerifyConfig {
  /** Command used by `scripts/verify.mjs --launch` (e.g. `"pnpm dev"`). */
  cmd?: string;
  /** Target URL checked during UI verification (e.g. `"http://127.0.0.1:5173"`). */
  url?: string;
}

export interface GuardrailsDirsConfig {
  main?: string[];
  preload?: string[];
  renderer?: string[];
}

export interface GuardrailsConfig {
  /** Target stack preset (auto-detected if omitted). */
  stack?: GuardrailsStack;
  /** AI coding tool adapters to scaffold (defaults to `["cursor", "claude", "copilot"]`). */
  tools?: GuardrailsTool[];
  /** Enable burn-in telemetry logging to `.guardrails/log.jsonl` (default: `true`). */
  burnIn?: boolean;
  /** Ban `useEffect` in UI product code outside `hooks/use*.ts` and tests (default: `false`). */
  strictReact?: boolean;
  /** Optional custom directory layout overrides (primarily for Electron). */
  dirs?: GuardrailsDirsConfig;
  /** Verification harness settings consumed by `scripts/verify.mjs`. */
  verify?: GuardrailsVerifyConfig;
}

export declare function defineConfig(config: GuardrailsConfig): GuardrailsConfig;
