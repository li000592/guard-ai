# AGENTS.md — guard-ai (`gai`)

## Where the Code Lives
- `bin/guard-ai.mjs` & `src/cli-args.mjs` — unified `gai` CLI (`init`, `upgrade`, `hook`, `check`, `lint`, `baseline`, `integrity`, `verify-deps`, `doctor`, `learn`, `perf`, `burn-in`, `log`, `report`)
- `src/index.mjs`, `src/index.d.ts`, `src/presets.mjs`, `src/presets.d.ts`, `src/config.mjs` — public entry, types, orthogonal `extends` presets, config loader/renderer, and `burnIn` patchers
- `src/doctor.mjs`, `src/lint-gate.mjs`, `src/hooks.mjs` — health/`check` orchestration, unified lint/parity/ratchet/typecheck gate, stale doc checker, and pre-push hook manager (native `.vite-hooks/pre-push` or `.git/hooks/`)
- `src/integrity.mjs`, `src/git-workspace.mjs`, `src/committed-tree.mjs` — `git diff` test-tampering/suppression detector, git/exclude/managed-block/changed-files helpers, and `git archive HEAD` runner
- `src/baseline.mjs` & `src/diagnostics.mjs` — ratchet baseline snapshots and normalized ESLint/Oxlint diagnostics
- `src/eslint-plugin.mjs`, `src/eslint-config.mjs`, `src/rules-preset.mjs`, `src/oxlint.mjs`, `src/oxlint.d.ts`, `src/oxlint-gate.mjs` — built-in JS/TS/React/Electron rules, ESLint flat config, and Oxlint / Vite+ parity gate
- `src/path-match.mjs`, `src/custom-rules.mjs`, `src/cpp-scan.mjs`, `src/drogon-lint.mjs`, `src/openwrt-lint.mjs` — acyclic glob/ignore/gitignore matcher, declarative `customRules`/`boundaries`, C++ lexer & `scanCppNolint`, Drogon/OpenWrt lexical checks
- `src/verify-deps.mjs`, `src/verify-harness.mjs`, `src/verify-template.mjs` — npm registry verifier and verification harness resolver/template
- `src/init.mjs`, `src/detect.mjs`, `src/wizard.mjs`, `src/ui.mjs`, `src/electron-instructions.mjs` — scaffolding, repo/stack/tool detection, interactive wizard, styling, and Electron instruction templates
- `src/telemetry.mjs`, `src/learn.mjs` & `src/perf.mjs` — burn-in JSONL logger, zero-LLM session-end capture (`gai learn --capture`), capped `guard-ai:learned` notes, and `.guardrails/perf-baseline.json` gate (`gai perf`)
- `src/agents-template.md`, `src/background-template.md`, `src/prompts.mjs`, `src/templates/` — target-repo AGENTS.md / BACKGROUND.md templates, 8 workflow skills, and Drogon/multi-product blocks
- `CHANGELOG.md`, `RELEASING.md`, `docs/migration-v1.md` — release notes, publish ritual, and `0.x → 1.0` migration guide
- `scripts/run-tests.mjs`, `scripts/release-check.mjs`, `scripts/prepare-release.mjs`, `scripts/types/node-globals.d.ts` — test runner, release metadata/link gates, local release bump, and `checkJs` Node declarations

## Rules for Changing This Repo
0. **Sync first**: Before reading or editing code, run `git fetch origin --tags && git status -sb` to confirm `main` matches `origin/main` (avoid building on a stale local tag).
1. **Intent first**: For non-trivial changes, restate `Goal`, `Root Problem`, `Scope & Non-goals`, and `Verification Plan` before editing.
2. **Prove every check**: Every new rule, detector, or doctor check must include a test in `test/*.test.mjs` proving it fails on a bad input and passes on a valid input.
3. **Keep templates lean**: Keep `src/agents-template.md` concise; put long explanations and case studies in `src/background-template.md`.
4. **Stay idempotent**: `init` must never overwrite user-edited managed files unless `--force` is passed.
5. **Default to `vp lint`** when a target repo uses `vite-plus` / `oxlint`.
6. **Release only through `RELEASING.md`**: keep `package.json` at the last published version during development; record notable changes under `CHANGELOG.md` `[Unreleased]`; bump, tag, and publish only with `npm run release:prepare`. Never tag a mismatched version, dump commit logs into a GitHub Release, or republish an existing npm version.

## Verification
```bash
npm test
npm run typecheck
npm run release:check
node bin/guard-ai.mjs --help
```

Commit only after `npm test` passes and include the observed output as Evidence (for passing commands, omit raw `exit 0` and report meaningful output; include exit codes only on failure).

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues (`gh` CLI). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five canonical labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` + `docs/adr/`). See `docs/agents/domain.md`.
