# AGENTS.md — guard-ai (`gai`)

This repository is the **unified AI engineering guardrails CLI** (`guard-ai`, short command `gai`) that scaffolds `guard.config.mjs`, compact hard rules, background rationale, workflows, ESLint/oxlint/clang-tidy checks, and verification harnesses into repositories.

## Where the Generated Instructions Live
- `bin/guard-ai.mjs` — unified `gai` CLI (`init`, `check`, `lint`, `integrity`, `verify-deps`, `doctor`, `burn-in`, `log`, `report`)
- `src/integrity.mjs` — `git diff` test-tampering, coverage-threshold, and cross-language bare-suppression detector
- `src/cpp-scan.mjs` — C++ lexer and shared `scanCppNolint` used by lint and integrity
- `src/drogon-lint.mjs` — Phase 1 C++ / Drogon lexical checks for `gai lint`
- `src/verify-deps.mjs` — npm registry verifier catching hallucinated (404), deprecated, or `<7d`-old packages
- `src/index.mjs` & `src/index.d.ts` — package entry exporting `defineConfig` and TypeScript `GuardConfig` types
- `src/config.mjs` — Vite-style `guard.config.mjs` loader, renderer, and `burnIn` updater
- `src/agents-template.md` — compact hard rules installed as `AGENTS.md` in target repos
- `src/templates/drogon-cpp-rules.md` — Drogon AGENTS block for event-loop, infra, and GTest/DrogonTest division rules
- `src/templates/drogon-multi-product.md` — optional multi-product isolation section injected by `--multi-product` or `platforms/` detection
- `src/background-template.md` — inverse-pyramid model, verification skill guide, anti-prose rationale, and case studies (installed as `.guardrails/BACKGROUND.md`)
- `src/prompts.mjs` — 8 reusable workflow prompts (`no-prose`, `no-comments`, `create-verification-skill`, `shift-left`, `intent-compete`, `statechart`, `execute`, `quality`)
- `src/init.mjs` — generates Cursor (`.cursor/`), Claude Code (`CLAUDE.md`, `.claude/`), and GitHub Copilot (`.github/copilot-instructions.md`, `.github/skills/` or shared `.agents/skills/`) adapters
- `src/electron-instructions.mjs` — path-scoped Electron main/preload/renderer instruction templates
- `src/wizard.mjs` — `@clack/prompts` interactive setup wizard (bypassed with `--yes` or explicit flags)
- `src/doctor.mjs` — installation health & stale doc path checker (`findStaleDocPaths`)
- `src/telemetry.mjs` — burn-in mode JSONL logger & report (`.guardrails/log.jsonl`)
- `CHANGELOG.md` & `RELEASING.md` — Keep a Changelog notes and the tag/npm/GitHub release ritual
- `scripts/release-check.mjs` & `scripts/prepare-release.mjs` — version/tag/changelog gates and the local release bump

## Rules for Changing This Repo
1. **Intent first**: For non-trivial changes, restate `Goal`, `Root Problem`, `Scope & Non-goals`, and `Verification Plan` before editing.
2. **Prove every check**: Every new rule, detector, or doctor check must include a test in `test/kit.test.mjs` proving it fails on a bad input and passes on a valid input.
3. **Keep templates lean**: Keep `src/agents-template.md` concise; put long explanations and case studies in `src/background-template.md`.
4. **Stay idempotent**: `init` must never overwrite user-edited managed files unless `--force` is passed.
5. **Default to `vp lint`** when a target repo uses `vite-plus` / `oxlint`.
6. **Release only through `RELEASING.md`**: keep `package.json` at the last published version during development; record notable changes under `CHANGELOG.md` `[Unreleased]`; bump, tag, and publish only with `npm run release:prepare`. Never tag a mismatched version, dump commit logs into a GitHub Release, or republish an existing npm version.

## Verification
```bash
npm test
npm run release:check
node bin/guard-ai.mjs --help
```

Commit only after `npm test` passes and include the observed output as Evidence (for passing commands, omit raw `exit 0` and report meaningful output; include exit codes only on failure).
