# AGENTS.md — guardrails-for-ai

This repository is the **AI-first guardrails CLI** (`guardrails-for-ai`) that scaffolds rules, background rationale, workflows, ESLint rules, and verification harnesses into UI repositories (Tauri, Web/React/Vite, Electron).

## Where the Generated Instructions Live
- `src/index.mjs` & `src/index.d.ts` — package entry exporting `defineConfig` and TypeScript `GuardrailsConfig` types
- `src/config.mjs` — Vite-style `guardrails.config.mjs` loader, renderer, and `burnIn` updater
- `src/agents-template.md` — compact hard rules installed as `AGENTS.md` in target repos
- `src/background-template.md` — inverse-pyramid model, verification skill guide, anti-prose rationale, and case studies (installed as `.guardrails/BACKGROUND.md`)
- `src/prompts.mjs` — 6 reusable workflow prompts (`no-prose`, `no-comments`, `create-verification-skill`, `shift-left`, `intent-compete`, `statechart`)
- `src/init.mjs` — generates Cursor (`.cursor/`), Claude Code (`CLAUDE.md`, `.claude/`), and GitHub Copilot (`.github/copilot-instructions.md`, `.github/prompts/`) adapters
- `src/wizard.mjs` — `@clack/prompts` interactive setup wizard (bypassed with `--yes` or explicit flags)
- `src/doctor.mjs` — installation health & stale doc path checker (`findStaleDocPaths`)
- `src/telemetry.mjs` — burn-in mode JSONL logger & report (`.guardrails/log.jsonl`)

## Rules for Changing This Repo
1. **Intent first**: For non-trivial changes, restate `Goal`, `Root Problem`, `Scope & Non-goals`, and `Verification Plan` before editing.
2. **Prove every check**: Every new rule, detector, or doctor check must include a test in `test/kit.test.mjs` proving it fails on a bad input and passes on a valid input.
3. **Keep templates lean**: Keep `src/agents-template.md` concise; put long explanations and case studies in `src/background-template.md`.
4. **Stay idempotent**: `init` must never overwrite user-edited managed files unless `--force` is passed.
5. **Default to `vp lint`** when a target repo uses `vite-plus` / `oxlint`.

## Verification
```bash
npm test
node bin/ui-guardrails.mjs --help
```

Commit only after `npm test` passes and include the observed output as Evidence.
