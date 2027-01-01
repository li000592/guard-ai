# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
While the major version is `0`, user-facing features bump the minor version and fixes bump the patch version.

## [Unreleased]

## [0.13.2] - 2027-01-01

### Fixed
- **Tighten secret scan, `no-hot-path-allocations`, `perf` zero-baseline, and `TEMPLATE_DIR_SKIP`**:
  - Test `SECRET_PLACEHOLDER_RE` against the matched secret token (not the whole line) and scan `.json`/`.yaml`/`.yml`/`.toml`/`.env` config files in `src/integrity.mjs` (still skipping `.guardrails/`, `node_modules/`, lockfiles, `*.md`, and tests).
  - Allow cold-path `throw new Error(...)` inside `*.hot.*` files in `ui-guardrails/no-hot-path-allocations` (`src/eslint-plugin.mjs`).
  - Fail `evaluatePerfMetrics()` when a metric regresses from baseline `0` to `> 0` without an explicit `budget.max` (`src/perf.mjs`).
  - Match monorepo-prefixed template dirs (e.g. `apps/web/components/ui/`) in `findStaleDocPaths()` (`src/doctor.mjs`).

## [0.13.1] - 2027-01-01

### Added
- **Drogon-style commented optional examples in generated `guard.config.mjs` (`src/config.mjs`, `src/eslint-plugin.mjs`)**: `renderConfigSource()` now appends `//`-commented optional examples tailored to `ui`, `cpp`, or `fullstack` (`lint.rules`, `customRules`, `boundaries`) verified to work end-to-end when uncommented (including `#include "hal/..."` and avoiding duplicate `lint:` keys when `level` is set); `ui-guardrails/no-explanatory-comments` skips `guard.config.*` / `guardrails.config.*` while keeping `no-suppression-comments` and `integrity` active.
- **Contract test recipes (`docs/recipes-contract-tests.md`)**: copy-pasteable recipes for generated-file edit guards, Electron IPC + `forbidTypeImports`, Zod ↔ generated type contract tests, and C++/Fullstack `core-no-hal` boundaries, linked from `README.md`.

## [0.13.0] - 2027-01-01

### Added
- **Docs, commands, and `verify.*` compatibility checks in `gai doctor` / `gai check`**: expand `findStaleDocPaths()` (C++/Python/Go/CMake/shell/Windows extensions, directory refs, excluding third-party header prefixes and template dirs), scan `CLAUDE.md` / `.github/copilot-instructions.md` / `.guardrails/principles.md` / `.cursor/rules/*.mdc`, add `findStaleCommandRefs()` / `findStaleDocCommands()`, and validate `verify.cmd` (`WARN`) plus `verify.doctorCmd` / `screenshotCmd` / `fuzzCmd` / `perfCmd` / `formalCmd` / `testCmd` (`FAIL`).
- **Zero-LLM continual learning (`gai learn`, `gai learn --capture`, and `learn` skill)**: add `src/learn.mjs` keeping session-end capture separate from Git pre-push `gai hook install|uninstall|status`; append `source: "hook"` records to `.guardrails/log.jsonl` (deduplicated per session, always exit `0`), print digest with `>=2x` rule promotion candidates, support `gai learn --add` into an isolated 12-bullet-capped `<!-- guard-ai:learned:start/end -->` block, and warn in `gai doctor` on overflow.
- **Dual Cursor + Claude Code plugin distribution (`.cursor-plugin/` + `.claude-plugin/`)**: add `scripts/sync-plugin.mjs` (`npm run plugin:sync`) generating manifests, per-editor hook configs, and YAML-quoted `skills/<id>/SKILL.md` from `package.json` + `src/prompts.mjs`; wire drift checks into `scripts/release-check.mjs` and auto-sync into `scripts/prepare-release.mjs`.
- **Interactive UI verification (`--snapshot`, `--aria-click`)**: add Playwright accessibility-tree snapshots and strict single-match semantic clicking (with optional chained `--snapshot` / `--out` PNG) to `scripts/verify.mjs`.
- **Architecture & hot-path lint rules**: add opt-in `forbidTypeImports: true` to `ui-guardrails/electron-boundary` (threaded through `mergeUiDirs`, `normalizeLayout`, `CONFIG_SCHEMA`, `SYNC_NESTED_SPECS`, and Oxlint), and add `ui-guardrails/no-hot-path-allocations` scoped strictly to `*.hot.{ts,tsx,js,jsx,mjs,cjs}`.
- **Performance baseline gate (`gai perf`)**: add `src/perf.mjs`, `.guardrails/perf-baseline.json`, `verify.perfCmd`, and `verify.perfBudgets` to flag metric regressions and budget violations with `--update` and `--json`.
- **Secret diff scan & optional `verify.formalCmd`**: flag newly added high-confidence private keys/API tokens in `gai integrity` (redacted, skipping placeholders and tests), and check/run optional `verify.formalCmd` in `gai doctor` / `gai check`.

### Fixed
- **Prevent nested keys from hoisting in `readConfigSync` (`src/config.mjs`)**: switch all top-level and nested reads to lexical object scanning (`findExportObjectOpenBrace` + `findObjectProperty`) driven by `CONFIG_SCHEMA` and `SYNC_NESTED_SPECS`, removing dead regex helpers (`stripJsComments`, `readStringProp`, `readStringArrayProp`, `readBooleanProp`) so nested `lint.ignores` or `verify.ci` never leak to the top level.
- **Harden Windows `tsc` argument quoting (`src/lint-gate.mjs`)**: export `quoteWinArg` and quote/escape `cmd.exe` metacharacters (`&`, `()`, `^`, `|`, `<`, `>`, `!`, `;`, `,`, `=`, `%`, `"`) in addition to whitespace.

### Changed
- **Agent-friendly CLI (`src/cli-help.mjs`, `src/cli-args.mjs`, `bin/guard-ai.mjs`)**: add layered `gai <command> --help` with copy-pasteable `Examples:` for all 12 commands (plus top-level `Examples:` and `log`/`hook` option docs); add closest-command suggestions and command list to `Unknown command`, allowed values/examples to missing flag errors (`--level`, `--tools`, `--stack`, `--event`, `--target`, `--msg`); and support `--dry-run` on `burn-in reset` / `hook uninstall` plus `--json` on `hook status|uninstall` and `burn-in status|reset|on|off`.
- **Remove dead `src/changed-files.mjs` shim**: delete the 1-line re-export wrapper, import `collectChangedFiles` directly from `src/git-workspace.mjs` in tests, and sync `AGENTS.md`.

## [0.12.3] - 2027-01-01

### Changed
- **Single-source config schema (`src/config.mjs`)**: introduce `CONFIG_SCHEMA` to drive `KNOWN_CONFIG_KEYS`, `NESTED_KNOWN_KEYS`, and `readConfigSync` top-level/nested extraction, closing drift such as missing `dirs.uciWriter` and adding lexical top-level `ci` / `typecheck` reads.
- **Canonical finding & JSON result adapter (`src/diagnostics.mjs`)**: move `normalizeFinding`, `formatJsonResult`, and `integrityFindingsToRules` into `src/diagnostics.mjs`; reuse `normalizeSeverity` in `src/telemetry.mjs`, remove duplicated integrity remaps across `bin/guard-ai.mjs` and `src/doctor.mjs`, import `collectChangedFiles` directly from `src/git-workspace.mjs`, and return `{ rules, ...scanMeta }` consistently on `runLint` early error paths.

### Fixed
- **Managed-block CRLF & leading blank line (`src/git-workspace.mjs`)**: preserve CRLF line endings and drop the replacement newline when removing a block at file start or end.
- **Brace-glob ignore patterns (`src/path-match.mjs`)**: treat `{` and `}` as glob metacharacters in `matchesIgnorePattern` so patterns like `src/gen/{a,b}.cpp` expand properly.
- **Missing flag value message & Windows `tsc` quoting (`src/cli-args.mjs`, `src/lint-gate.mjs`)**: report `<flag> requires a value` instead of `Unknown argument` when a value flag omits its argument, and quote Windows `.cmd`/`.bat` `tsc` executable/args containing whitespace when `shell: true`.

## [0.12.2] - 2027-01-01

### Changed
- **Deepen JS/TS lint execution & ratchet gate (`src/lint-gate.mjs`)**: consolidate `probeOxlintParity` (previously duplicated across `doctor.mjs` ×3 and `init.mjs`), `runEslintAdapter`, `evaluateRatchet`, compact diagnostic spilling, `runLint`, `runBaseline`, `isTypecheckEnabled`, and `runTypecheck` into one module. `src/doctor.mjs` shrinks by 567 lines while re-exporting compatibility helpers, and `bin/guard-ai.mjs` imports `runLint`/`runBaseline`/`isTypecheckEnabled` directly from `src/lint-gate.mjs`.
- **Extract `src/git-workspace.mjs` & `src/path-match.mjs`**: move git exclude/subproject-prefix/tracked-files, `collectChangedFiles`, and full-line-anchored `$`-safe managed-block helpers into `src/git-workspace.mjs` (removing reverse imports from `doctor.mjs` and `hooks.mjs` into `init.mjs` and preventing root/subproject exclude-marker prefix collisions); move glob, ignore-pattern, and gitignore parsing into acyclic `src/path-match.mjs` (breaking the `custom-rules.mjs` ↔ `cpp-scan.mjs` import cycle).
- **Consolidate CLI arg defaults & config closest-key lookup**: unify bare/normal default options in `src/cli-args.mjs` (fixing missing `hook: false` on bare args), table-drive boolean/value flags, share positional mode parsing between `burn-in` and `hook`, extract `extractScanMeta` in `bin/guard-ai.mjs`, and delegate `findClosestKey` to `findClosestInSet` in `src/config.mjs`.

## [0.12.1] - 2027-01-01

### Fixed
- **Protect real security/boundary/integrity rule IDs in `gai report`**: align `INVARIANT_RULE_RE` in `src/telemetry.mjs` with actual emitted IDs (`openwrt/no-system-or-popen`, `openwrt/no-direct-uci-write-outside-writer`, `cpp/*` integrity/shell rules, `drogon/*` boundary/sync/test-integrity rules, and unprefixed `src/integrity.mjs` kinds including `skipped-or-focused-test`, `lowered-coverage`, `rule-removed`, `rule-disabled`, `rule-downgraded`, `config-file-deleted`, and `weakened-assertions`), removing dead patterns (`drogon/no-system`, `skip-test`, `only-test`, `coverage-lowered`).
- **Eliminate false `auto-catch` and baseline-noise hints in `src/telemetry.mjs`**: block cross-command false catches (`gai check` → `gai lint` on `tsc/*`, `clang-tidy/*`, `verify/*`, and integrity findings), respect `skipped` phases, `rulesTruncated`, and `committed` mode; update `prev.baselineCount` when a baseline is created while raw hits remain; avoid flagging legacy passing-baselined runs as noise; show manual `catch` counts in `High-value`; keep manual-caught invariants out of `noisyInvariants`; and only show the generic remove/tighten FP hint for non-invariant or untagged false positives.
- **Harden `src/hooks.mjs` pre-push hook manager**: anchor managed `# guard-ai:start` / `# guard-ai:end` regexes to full lines so root hooks cannot collide with subproject hooks; use a replacer function to avoid `$` expansion; detect preceding stdin-reading hooks so appended blocks do not silently exit `0` on EOF; resolve hoisted `$GAI_REPO_ROOT/node_modules/.bin/gai`; handle 64-hex SHA-256 zero refs; and expand leading `~` in `core.hooksPath`.
- **Align `gai init --hook` and `check --committed` CLI behavior**: forward wizard-resolved `force`, `skip`, `base`, and `--dry-run` preview in `init --hook`, exit non-zero when hook installation fails, remove redundant dynamic `doctor.mjs` imports, pre-collect `changedFiles` under `--committed` when `userConfig.scope === "changed"`, and record `committed`/`skipped` metadata in auto-telemetry.
- **Run real `oxlint` dual-engine parity test in release verification**: install `oxlint` and set `OXLINT_BIN` inside `.github/workflows/release.yml`'s `verify` matrix (matching `.github/workflows/ci.yml`).
- **Sync CLI help, workflow prompts, and migration docs**: regroup `--burn-in`/`--json`/`--offline` and document `--all` for `verify-deps` in `gai --help`; expand `no-comments` suppression examples and reference `gai lint` in `src/prompts.mjs`; fix non-interactive refusal exit code (`2`) and `--json` command list in `docs/migration-v1.md`.

## [0.12.0] - 2026-12-31

### Added
- **Non-destructive `pre-push` hook manager (`gai hook install|uninstall|status` & `gai init --hook`)**: installs a managed `# guard-ai:start` / `# guard-ai:end` block running `gai check --committed` against the pushed remote base ref (skipping delete-only pushes, preserving existing user hooks, natively targeting `.vite-hooks/pre-push` on Vite+ repos where `core.hooksPath` ends in `.vite-hooks/_`, and warning instead of overwriting external `core.hooksPath` managers such as Husky).
- **Automatic `auto-catch` & `baseline-silenced` telemetry**: derive fail→fix (`auto`) and baseline-absorbed (`sil`) counts directly from `.guardrails/log.jsonl` without manual `gai log`, guarding against false positives from `--changed` skipped files, deleted files, and baseline increases.
- **Signal-vs-noise pruning recommendations in `gai report`**: highlight high-value rules (`auto > 0` or manual `catch`), flag high-hit / zero-catch / baselined / FP rules as downgrade/disable candidates, and protect security/boundary invariant rules from removal hints.

## [0.11.1] - 2026-12-31

### Fixed
- **Clarify `eslint.config.guardrails.mjs` dry-run plan when Oxlint / Vite+ is present**: keep `--dry-run` free of spawning `oxlint`/`vp`, and annotate the plan line with `skipped if <vp lint|oxlint> parity gate passes (not spawned during --dry-run)` instead of a bare `create`.
- **Report actual runner in 0-changed-files `SKIP` line**: use `findOxlintRunner(root)?.label ?? "eslint"` in `src/doctor.mjs` so `gai lint --changed` prints `vp lint` or `oxlint` instead of always saying `eslint`.

## [0.11.0] - 2026-12-31

### Added
- **Opt-in `tsc --noEmit` integration (`typecheck`)**: enable via `typecheck: true`, `typecheck: { cmd, tsconfig }`, or `--typecheck` / `--no-typecheck` in `gai check` (skippable via `--skip typecheck`); parses TypeScript errors into normalized `tsc/TSXXXX` findings.
- **Clean committed-tree check mode (`gai check --committed`)**: extracts `HEAD` into a temp directory via `git archive` (`src/committed-tree.mjs`), runs `lint` / `typecheck` / `verify` / `docs` against the committed tree (forwarding `--changed` file lists from the real repo root), runs `integrity` against the real git repo, and removes the temp directory on exit.
- **TypeScript safety rule preset (`TS_SAFETY_RULES` / `typescript()`)**: add granular `ui-guardrails/no-explicit-any` and `ui-guardrails/no-unsafe-cast` (`as unknown as T`, `as never`) rules without turning on the full strict banlist; re-exported from `guard-ai/oxlint`, `guard-ai/eslint-config`, and `guard-ai/presets`.
- **3 new built-in ESLint/Oxlint rules**: `ui-guardrails/no-excuse-comments` (flags hedging/workaround phrases without an `https://` URL), `ui-guardrails/no-exposed-ipc-renderer` (blocks exposing raw `ipcRenderer` or dynamic channel forwarders via `contextBridge.exposeInMainWorld`), and `ui-guardrails/no-raw-ipc-channel` (flags hardcoded IPC channel strings; supports `{ allow: [...] }`).
- **Progressive Oxlint baseline bridge (`lint.changedLevel` / `lint.changedRules`)**: keep whole-repo `vp lint` / `oxlint` green via `createOxlintConfig(cfg)` while enforcing stricter tiers/rules on changed files in `gai lint --changed` and `gai check --changed`, plus an explicit baseline-bridge note from `gai baseline` on Oxlint/Vite+ repos.
- **`customRules` `preserveStrings` & `ignoreMatch`, plus `boundaries.exclude`**: opt in to matching inside string literals (while keeping comments stripped) across both JS/TS and C++ (`scanCpp`), allowlist safe matches via `ignoreMatch`, and exclude paths from boundary rules via `exclude`.
- **Burn-in telemetry polish**: add `gai report --since <date|Nd>`, `gai burn-in [dir] reset`, and pre-fill `--target <top-hit-rule>` in `formatBurnInHint`.

### Changed
- **Relax `peerDependencies.typescript` upper bound**: widen `"typescript"` from `">=5 <7"` to `">=5"` so TypeScript 7+ repos install cleanly while `src/eslint-config.mjs` keeps its runtime `<7` guard for `@typescript-eslint/parser`.
- **Clearer `--changed` scan output & configurable `AGENTS.md` bloat thresholds**: report `SKIP` (with a `--base <ref>` hint) instead of `PASS` when `--changed` scans 0 files, suppress `"improved by -N violation(s)! Run gai baseline"` on partial `--changed` scans, and add optional `agents.maxLines` / `agents.maxBytes` thresholds.

### Fixed
- **Prune absent skipped entries in `gai upgrade`**: exclude `skip-*` plan entries whose files do not exist on disk from `activeRels` in `src/init.mjs` so stale `eslint.config.guardrails.mjs`, `scripts/verify.mjs`, and `.guardrails/instructions/electron-*.md` records are removed from `.guardrails/manifest.json`.
- **Resolve relative & `tsconfig` `paths` imports in `boundaries`**: resolve relative specifiers and `tsconfig.json` `compilerOptions.baseUrl` / `paths` aliases in `src/custom-rules.mjs` (and match barrel directory imports against trailing `/**` globs) so `forbidImportFrom: ["src/router/**"]` catches `../router/a`, `../router`, and `@/router/a`.
- **Ignore managed block for `AGENTS.md` bloat check**: strip `<!-- ui-guardrails:start -->...<!-- ui-guardrails:end -->` before measuring `AGENTS.md` size in `gai doctor`, and stop suggesting `gai init --compact` when compact mode is already active.
- **Reduce `weakened-assertions` false positives**: avoid warning when scattered assertions are replaced by net-new deep/structural assertions (`deepEqual`, `deepStrictEqual`, `toEqual`, `toStrictEqual`, `toMatchObject`, `toMatchSnapshot`, `toMatchInlineSnapshot`) while still catching deletions and commented-out checks.
- **Skip unchanged `verify.doctorCmd` in `gai check --changed`**: only execute `verify.doctorCmd` in `--changed` mode when changed files touch UI files, the configured feature registry, or verify scripts referenced by the command.

## [0.10.0] - 2026-12-31

### Added
- **Incremental `--changed` mode, `scope: "all" | "changed"`, `--skip evidence`, and C++ `3rdparty` / `cfg.ignores` filtering**: add `src/changed-files.mjs` (`collectChangedFiles(root, { base, staged })`), default-ignore `3rdparty` in `src/cpp-scan.mjs`, support `ignores` and explicit `files` whitelists in `runDrogonLint`, `runOpenWrtLint`, `runCustomRules`, and `tryRunOxlintGuardrails`, skip whole-repo `cfg.lintCmd` / `vpr lint` in `--changed` mode, validate `scope` in `src/config.mjs` & `src/index.d.ts`, and gate UI screenshot freshness on changed `UI_FILE_RE` files.

## [0.9.0] - 2026-12-31

### Added
- **Local-only no-commit mode (`--local` / `--no-local`, `local: true`)**: keep `guard-ai` completely out of git commits by excluding generated files and `.guardrails/` via Git's local exclude file (`git rev-parse --git-path info/exclude`, scoped per subproject in monorepos), leaving `package.json`, `.gitignore`, ESLint configs, `.github/workflows/ui-guardrails.yml`, and pre-existing tracked files (`AGENTS.md`, `CLAUDE.md`, `.github/copilot-instructions.md`, config) untouched, and teaching `gai doctor` to treat repo-integration items as optional in local mode.

### Fixed
- **Quote YAML frontmatter `description` in generated `SKILL.md`**: use `JSON.stringify()` in `skillFile()` so descriptions containing `: ` (such as `shift-left`) remain valid YAML frontmatter.

## [0.8.4] - 2026-12-31

### Fixed
- **Cross-platform `npm test` on Windows Node 20**: expand `test/*.test.mjs` inside `scripts/run-tests.mjs` instead of relying on shell/Node-21+ glob expansion, fixing `Could not find 'D:\a\guard-ai\guard-ai\test\*.test.mjs'` on `windows-latest` Node 20 CI.
- **Pure JS/JSX optional TypeScript parser & `init`/`upgrade` symmetry**: add `resolveBundledTsParser(cwd, { optional: true })` and fall back to ESLint's Espree parser when no TS files or optional TS peers are present, split JS/JSX and TS blocks in `renderEslintConfigSource()`, skip regenerating `.guardrails/instructions/electron-*.md` when all enabled tool-scoped Electron instructions already exist, and skip creating `eslint.config.guardrails.mjs` when an existing oxlint/vite config passes the parity gate (never spawning `vp`/`oxlint` during `--dry-run`).
- **Windows 8.3 short-path normalization**: use `fs.realpathSync.native()` in `realPath()` so short temp paths (`RUNNER~1`) match Git's canonical paths (`runneradmin`) when checking `root !== gitRoot` across `detectExistingTools`, CI workflow skipping, and Copilot placement warnings.
- **Windows CRLF template substitution & shell shims**: match `\r?\n` for `{{MULTI_PRODUCT_RULES}}` in `renderDrogonRules()`, run `npm` via `shell: process.platform === "win32"` in `scripts/prepare-release.mjs`, and execute `.cmd`/`.bat` wrappers (`clang-tidy`, `oxlint`, `vp`, `vpr`) via `shell` on Windows.

## [0.8.3] - 2026-12-30

### Added
- **`verify.fuzzCmd` & `scripts/verify.mjs --fuzz` hook**: optional thin wrapper passing `VERIFY_URL` and `VERIFY_EVIDENCE_DIR` to external exploratory UI fuzzers (e.g. Bombadil), with `verify.fuzzCmd` surfaced in `gai doctor`, config validation, and `UiVerifyConfig` types.
- **Playwright invariant gate & trace JSON in `scripts/verify.mjs --screenshot`**: fail by default on `pageerror`, `console.error`, and blank screens (`body` empty without `canvas`/`svg`/`img`/`video`/`iframe`) after saving both the screenshot PNG and a companion `.trace.json`; opt out via `--allow-console-errors` or `verify.failOnConsoleError: false`.
- **`gai integrity` weak/empty test warnings**: warn with `empty-test` when a diff adds JS/TS/Python test blocks (`it(`, `test(`, `def test_`) with zero assertion changes, and with `weak-assertion` when all added assertions are weak/tautological (`toBeDefined()`, `toBeTruthy()`, `toBeFalsy()`, `not.toThrow()`, `assert True`, `assert 1 == 1`, or literal self-comparisons).
- **Minimal `.guardrails/principles.md` anchor template & doc bloat warnings**: `gai init` scaffolds a concise 3-anchor `.guardrails/principles.md` (`Design Principles`, `Project Goals`, `Empirical Research`), and `gai doctor` warns when `AGENTS.md` (>160 lines / >8 KB) or `.guardrails/principles.md` (>80 lines / >4 KB) bloats.
- **Zero-build `checkJs` typechecking**: add `tsconfig.json` (`allowJs`, `checkJs`, `noEmit`), minimal ambient Node declarations in `scripts/types/node-globals.d.ts` (excluded from npm package), `npm run typecheck`, and a CI `Run typecheck` step.
- **`gai verify-deps --offline` & `verifyDeps.offline` config**: skip npm registry requests immediately via `--offline` or `verifyDeps: { offline: true }` in `guard.config.mjs` (warning with `exitCode: 0`), and classify `ENOTFOUND`/`ECONNREFUSED`/`TimeoutError`/etc. as unreachable `WARN` with a hint to pass `--offline` while still failing `404`.
- **`windows-latest` CI matrix**: run `ci.yml` on both `ubuntu-latest` and `windows-latest` across Node 20 & 22 with `shell: bash`, cross-platform `OXLINT_BIN` detection (`.cmd` vs binary), and `.cmd`/`.bat` shim support in `test/oxlint-parity.test.mjs`.

### Changed
- **Slim runtime `dependencies` via optional `peerDependencies`**: keep only `@clack/prompts` in `dependencies` and move `eslint`, `@typescript-eslint/parser`, and `typescript` to `devDependencies` + optional `peerDependencies` (`peerDependenciesMeta.optional: true`). `src/eslint-config.mjs` and `src/doctor.mjs` now fall back to resolving from the target host repo and print actionable install / `guard-ai/oxlint` hints when missing.
- **Compact `AGENTS.md` by default**: `gai init` now defaults `compactAgents` to `true` across all repos (`--no-compact` retains the full template). The compact block keeps tool-unenforceable workflow rules (`Intent first`, `Evidence`, `Shift-Left`), workflow links, stack-specific checks, and pointers to `.guardrails/BACKGROUND.md` and `.guardrails/principles.md`.
- **`ui-guardrails/no-raw-timers` global-object coverage**: reuse `matchGlobalOrBareCallee()` so `window.`, `globalThis.`, and `self.` timer calls are caught alongside bare `setTimeout` / `setInterval`.

### Fixed
- **`src/index.d.ts` JSDoc syntax errors**: escape `*/` inside glob examples (`src/**\/*.{ts,tsx}`, `core/**\/*.cpp`) so JSDoc comments do not close prematurely under TypeScript.
- **Windows backslash relative paths**: anchor `isTestFile` and `isHookFile` with `(?:^|/)` and normalize `allow` patterns in `src/eslint-plugin.mjs`, and replace `split(path.sep)` with `.replace(/\\/g, "/")` in `src/diagnostics.mjs`, `src/telemetry.mjs`, and `src/integrity.mjs`.
- **`gai integrity` skips `node_modules/`**: ignore `node_modules/` in `isDocOrConfigIgnored()` and untracked file scanning so fresh repos without a `.gitignore` do not fail on third-party dependencies.

## [0.8.2] - 2026-12-30

### Changed
- **Unified `--json` finding schema & exit code 2 on non-TTY**: add `normalizeFinding()` so `lint`, `check`, `integrity`, `doctor`, and `verify-deps` emit `{ ruleId, severity: "error" | "warn", file, line?, message? }` with zero ANSI/banner output under `--json`; return exit code `2` (`CliUsageError`) when non-TTY `gai init` / `gai upgrade` runs without `--yes`.
- **Packaging & README link checks**: include `docs` and `RELEASING.md` in `package.json` `files`, and add `checkReadmeLinks()` to `scripts/release-check.mjs` to ensure all local relative links in `README.md` exist and are packaged.
- **`gai doctor` polish**: report `PASS` when `eslint.config.guardrails.mjs` is absent but local `vp`/`oxlint` passes the parity gate; accept tool-scoped Electron instructions (`copilot`, `cursor`, `claude`) without requiring duplicate `.guardrails/instructions/` copies.

### Fixed
- **Prune nested `.github/workflows/ui-guardrails.yml` in `gai upgrade`**: exclude skipped CI entries from `activeRels`, deduplicate `skip-existing` plan rows via `dropSkipExisting()`, remove unmodified nested workflows (and empty `.github/workflows` / `.github` dirs), and warn while preserving user-modified files.

## [0.8.1] - 2026-12-30

### Added
- **Unified exit codes & `--json` output**: add `CliUsageError` (`exitCode = 2` for invalid flags, missing values, unknown commands, and missing `--event`; `0` pass, `1` guardrail failure) and document exit codes in `--help`. `gai lint --json`, `gai check --json`, and `gai integrity --json` now emit `{ command, ok, exitCode, summary: { fail, warn, baselined? }, findings }`.
- **CI dual-engine `oxlint` parity**: install `oxlint` into `$RUNNER_TEMP/oxlint` in `.github/workflows/ci.yml` and pass `OXLINT_BIN` so the dual-engine parity test runs on Node 20 & 22 without modifying repo dependencies.
- **v1.0 migration guide**: add `docs/migration-v1.md` covering `0.x → 1.0` config updates, exit codes/`--json`, `gai upgrade`, and common `gai doctor` warnings; link from `README.md`.

### Changed
- **Monorepo Copilot hint & burn-in baseline status**: `gai doctor` warns (`Copilot placement`) when `copilot` is enabled below git root; `formatBurnInHint()` reports `burn-in: clean (N baselined)` when a ratchet passes without new failures.
- **Type definitions**: add `CppDirsConfig.uciWriter?: string` and document `lint.plugins` in `src/index.d.ts`.

### Fixed
- **CLI `--burn-in` / `--no-burn-in` overrides**: pass `opts.burnIn` to `isBurnInEnabled(root, userConfig, cliOverride)` across `lint`, `integrity`, `verify-deps`, `doctor`, `check`, `burn-in`, and `log` so CLI flags override `guard.config`, manifest, and default `true` (avoiding creating `.guardrails/log.jsonl` when `--no-burn-in` is passed).

## [0.8.0] - 2026-12-29

### Added
- **Stale managed file pruning in `gai upgrade`**: compare `.guardrails/manifest.json` against the current plan to automatically remove unmodified obsolete managed files (including legacy `.guardrails/eslint-plugin-ui-guardrails.mjs` and nested `.github/workflows/ui-guardrails.yml`) while preserving user-edited files with a `WARN`.
- **`.npmrc` registry & `--base` support in `gai verify-deps`**: read `registry=` and `@scope:registry=` from `gitRoot`/`root` `.npmrc` (intentionally ignoring auth/token lines) and diff against `--base <ref>` via `git merge-base`.

### Fixed
- **Node 20 CI green**: skip the native `guard.config.ts` execution test on Node `< 22.18` in `test/composable-060.test.mjs`.
- **Hardened `src/custom-rules.mjs`**: skip regex literals inside `stripJsCode()`, cap `expandBraces()` at 128 patterns, and warn in `validateCustomRuleSchemas()` on regexes longer than 512 chars or containing nested quantifiers (ReDoS guard).
- **Clearer `gai doctor` upgrade hints**: warn on nested `.github/workflows/ui-guardrails.yml` below `gitRoot`, and unify upgrade hints to `run gai upgrade`.

## [0.7.3] - 2026-12-29

### Added
- **Decoupled Copilot `skillsDir`**: add `agents.skillsDir` option, `normalizeSkillsDir()` (rejects absolute paths, Windows drive paths, and `..` traversal), and `resolveCopilotSkillsDir()` so Copilot-only repos can reuse `.agents/skills` without enabling Antigravity, while preserving `.github/skills` defaults, `antigravity + copilot` sharing, and legacy `.github/prompts`. Update `detectExistingTools()` and wizard copy.

### Fixed
- **Aligned Node engine requirement**: update `engines.node` in `package.json` (and README badge) from `>=18` to `>=20.19.0` to match locked dependencies and CI matrix (`[20, 22]`).
- **Hardened `integrity` one-way ratchet**: fail when entire guardrail config files are deleted (`+++ /dev/null`), detect multiline standalone `severity` downgrades/disables in config files, and remove the overly broad `/(?:RegExp|SUPPRESSION)/` substring exemption on bare suppression checks.
- **Cycle-safe `extends` flattening**: guard `flattenExtends()` with a `WeakSet` to prevent stack overflow on self-referencing config objects.
- **Atomic burn-in log rotation**: write rotated `.guardrails/log.jsonl` via temp file + `fs.renameSync` to avoid truncation under concurrent CLI runs.

## [0.7.2] - 2026-12-29

### Fixed
- **Node 18 CLI startup crash**: lazy-load `src/wizard.mjs` only when `mode === "wizard"` so `--help`, `--version`, `init --yes --dry-run`, `doctor`, and `integrity` work on Node 18.
- **Orthogonal preset wiring**: add `parseStackPresets()` in `src/detect.mjs` to support `--stack react,drogon`, `openwrt`, `cpp`, and legacy aliases; forward wizard `presets` into `buildPlan()` and `runInit()`.
- **Zero-dependency JSDoc `extends` config output**: `renderConfigSource()` now emits JSDoc-typed `export default { extends: [...] }` instead of a runtime `import { defineConfig } from "guard-ai"`, avoiding `ERR_MODULE_NOT_FOUND` on pure C++/Drogon and `npx` repos while preserving IDE types.
- **Onboarding & burn-in clarity**: clarify `--tools` fallback (`detected, or antigravity`), note that `burnIn` is local-only (`.guardrails/log.jsonl`, no upload) with `--no-burn-in` hint, update `formatPlan()` to show `presets:`, update oxlint hint to `createOxlintConfig(guardConfig)`, and document `.editorconfig` in `README.md`.
- **Plain Drogon noise reduction**: only emit `dirs` when directories exist or `multiProduct` is enabled, and omit UCI key prompts in `feature-map.md` and `gai doctor`/`gai check` when OpenWrt is not enabled.

## [0.7.1] - 2026-12-29

### Changed
- **Orthogonal `extends` presets**: added `cpp` and `openwrt` presets, `PRESET_NAMES` (`react`, `electron`, `tauri`, `web`, `cpp`, `drogon`, `openwrt`), `LEGACY_KIND_ALIASES` (`ui`, `cpp`, `fullstack`), and `resolvePreset(name)`; `extends` now accepts string names with helpful warnings for unknown presets and combines UI + C++ into internal `kind: "fullstack"`. Updated `gai init` wizard from single-select `ui/cpp/fullstack` to multi-select orthogonal presets.

## [0.7.0] - 2026-12-29

### Added
- **Extensible rule framework**:
  - Third-party plugin pass-through (`lint.plugins` and third-party `lint.rules`) for both ESLint flat config and Oxlint `jsPlugins`, including `extends` merging.
  - Declarative cross-language `customRules` and `boundaries` scanner (`src/custom-rules.mjs`) enforcing regex/glob conventions and JS/TS `import` / C++ `#include` boundaries inside `gai lint` and `gai check`.
  - One-way **integrity ratchet** in `gai integrity` blocking rule deletions, disables, and downgrades (including `customRules`/`boundaries` entries) in config files unless justified by an `https://` URL (or ticket id when `allowTicketId: true`). Core rules disabled alongside a namespaced replacement (such as `ui-guardrails/no-implied-eval`) remain allowed.
  - Burn-in `catch` promotion suggestions in `gai log --event catch`, `gai report`, and `gai` burn-in hints when targets recur.
- **`execute` and `quality` skills**: scoped implementation (subtract-before-add, boundary validation, no unsolicited commit) and an evidence-based accept/reject review gate.
- **Path-scoped Electron instructions**: `gai init` writes main / preload / renderer contracts under `.guardrails/instructions/` and tool adapters (Copilot `applyTo`, Cursor `globs`, Claude `paths`) from `electronLayout`.
- **`allowTicketId`**: optional suppression provenance for ticket ids such as `PROJ-1234`, in addition to `https://` URLs, across ESLint, oxlint, and `gai integrity`.
- **Scoped verification table** in generated `AGENTS.md`, matching local checks to the diff and reusing unchanged evidence.
- **Lean Evidence reporting rule** in `AGENTS.md` and `src/agents-template.md`: omit raw `exit 0` for passing commands and report outcome + key output; include exit codes only on failure.

### Fixed
- **Custom verify harness drift**: generated `AGENTS.md`, `create-verification-skill`, doctor/check, and config writeback now honor `verify.run` / `verify.features` instead of always pointing at `scripts/verify.mjs` and `docs/feature-map.md`.
- **Copilot duplicate workflows**: when Antigravity and Copilot are both selected, Copilot reuses `.agents/skills/` instead of also writing `.github/prompts/`. Copilot-only installs write `.github/skills/`.
- **macOS git root realpath**: `gai init` no longer treats a repo under `/var/folders` as a nested subdirectory of itself when Git reports `/private/var/folders`.
- **Config patch lexer & header comments**: `patchConfigBooleans()` and `patchConfigLintLevel()` skip comments, strings, template literals, and regexes, preserve trailing header comments when inserting missing keys (`insertPropertyAtObjectStart`), and only rewrite real object keys. `gai init --level` now persists `lint.level` into an existing config.

## [0.6.2] - 2026-12-29

### Fixed
- **Scoped `drogon/no-stdout-logging`**: skip non-Drogon CMake subprojects (e.g. standalone OpenWrt daemons without Drogon/Trantor headers or dependencies) when running `gai lint` from a shared `services/` directory.
- **Burn-in hint severity icon**: show `⚠️ burn-in: warn` instead of `❌ burn-in: hit` when all findings are warnings.
- **Short `lint.rules` names & unknown rule warnings**: accept short `ui-guardrails` names (e.g. `"no-raw-timers"`) in `lint.rules` and warn on unrecognized rule IDs.
- **Nested config & enum validation**: warn on misspelled keys inside `lint`, `verify`, `integrity`, and `agents`, plus invalid `kind`, `ci`, and `lint.level` values.
- **`verify.run` with `{feature}`**: keep parameterized `verify.run` separate from `verify.doctorCmd` and emit a `WARN` instead of passing literal `{feature}` to the shell.
- **`--skip` validation**: reject unknown `--skip` check names with the list of allowed values (`integrity, lint, verify, docs`), and support skipping `lint`, `verify`, and `docs` in `gai check`.
- **Persist `init --level` & `verify.features` in `AGENTS.md`**: persist `--level` into existing `guard.config.*` files, and reference configured `verify.features` instead of hardcoded `docs/feature-map.md`.

## [0.6.1] - 2026-12-29

### Added
- **`gai check --skip <list>` & `gai integrity --staged`**: explicitly skip checks (e.g. `--skip integrity`) with visible `SKIP` output for single-commit staged exports, and run `gai integrity --staged` in pre-commit hooks to inspect only staged index changes even when `integrity.base` is configured.

### Fixed
- **`gai check` evidence git-call storm**: `inspectEvidence()` now runs one `git ls-files` and at most one batched `git log` for the evidence directory instead of spawning `git log` per evidence file (0 `git log` calls for ignored evidence directories).
- **Idempotent formatted `.guardrails/manifest.json`**: `applyPlan()` skips rewriting `manifest.json` when semantically unchanged and always formats it when written, even if no other generated files changed.

## [0.6.0] - 2026-12-29

### Added
- **Composable presets (`guard-ai/presets`) & `extends`**: export `electron()`, `react()`, `tauri()`, `web()`, and `drogon()` preset factories; `guard.config` now supports `extends` (flattening nested arrays, skipping falsy entries, right-to-left merging with root overrides, appending `ignores`, tracking config provenance `sources`, and auto-promoting combined UI + C++ presets to `kind: "fullstack"`).
- **Grouped config schema**: support `lint: { level, rules, ignores, cmd }`, `agents: { tools, compact }`, `ci: "github" | "none"`, and `verify: { run, evidence, features }` aliases alongside full backward compatibility with flat keys.
- **Three strictness tiers (`lint.level`) & per-rule overrides (`lint.rules`)**: choose `"essential"`, `"recommended"` (default), or `"strict"` and override individual rules across both ESLint and `createOxlintConfig()`.
- **Native `guard.config.ts` support**: load TypeScript config files natively on Node >= 22.18 (with a clear fallback message on older runtimes).
- **`gai upgrade` & opt-out flags**: added `gai upgrade` for safe template refreshes (preserving user-edited files), plus `--no-agent`, `--no-verify`, and `--level <essential|recommended|strict>`.

### Changed
- **First-run clean repo check**: `gai check` now reports `TODO` (exit 0) for untouched template `docs/feature-map.md` placeholders and initial missing evidence when no UI files have changed, while continuing to `FAIL` when UI files are modified without fresh evidence.
- **Redesigned interactive wizard**: displays detected stack/layout/linter/CI/tools with their sources, asks strictness level instead of single-rule or burn-in jargon, and previews exact file create/update counts before applying.

### Fixed
- **Lexical top-level config patching**: `patchConfigBooleans()` now skips JS comments and string literals and restricts matches to top-level properties of the exported config object, preventing accidental edits to commented-out or nested keys.
- **Modified UI with zero evidence**: `inspectEvidence()` now checks changed UI files before returning `status: "missing"`, so editing a UI file without any screenshot always fails with `missing-image`.

## [0.5.2] - 2026-12-29

### Added

- `integrity.base` and `integrity.strictCi` in `guard.config.mjs`: configure a default base branch for `gai integrity`/`gai check`, and optionally fail (instead of warn) when CI has no detectable base commit.
- `createOxlintConfig()` now accepts a `guard.config.mjs` object directly, honoring `electronLayout` and `ignores` without duplicating layout paths.

### Fixed

- Fixed `fullstack` deep-`uiDir` `gai init` crashing with `ENOENT` on `eslint.config.js` when `eslint.config.*` and `package.json` live under a nested UI directory (e.g. `src/assets/vite/`), computing relative import paths cleanly.
- `inspectEvidence()` / `gai check --base` now checks committed UI changes against the base ref and uses git commit timestamps for committed files so stale screenshots are caught even after commit or CI mtime resets.
- Oxlint parity gate (`evaluateOxlintConfig`), `gai doctor`, and `gai lint` now compare `ui-guardrails/electron-boundary` layout options and fail when explicitly configured Electron layout paths match no files on disk.
- `gai init` now persists explicit CLI boolean overrides (e.g. `--strict-react`, `--multi-product`, `--compact`, `--burn-in`) into an existing `guard.config.mjs` (or fails clearly if the file cannot be safely patched).
- `openwrt: false` is now preserved by `loadUserConfig()`, `readConfigSync()`, and `src/index.d.ts`, allowing OpenWrt checks to be disabled via config.
- Excluded `.guardrails/**` in `analyzeDiffIntegrity()` as well as untracked file scans.

## [0.5.1] - 2026-12-29

### Fixed

- Stopped copying unused `.guardrails/eslint-plugin-ui-guardrails.mjs` during `gai init` (Bug 14) and excluded `.guardrails/**` from `gai integrity` untracked file scanning, fixing the `0.5.0` self-fail regression on fresh installs.
- `gai integrity` now emits a non-failing `WARN` when a CI environment (e.g. `CI=true`, Bamboo, Jenkins, Bitbucket, GitLab, Buildkite, Azure) is detected with no base commit, prompting `--base origin/<branch>`.
- `gai init` now sets `package.json` `verify:doctor` to `verify.doctorCmd` when configured instead of pointing to a skipped `scripts/verify.mjs` (Bug 11).
- `loadUserConfig()` and `gai doctor` now warn on unknown top-level `guard.config.mjs` keys with closest-match suggestions (e.g. `stirct` → `strict`) (Bug 8).
- `gai baseline` now respects the repo's configured `strict` setting instead of hardcoding `strict: true` (Bug 15).

## [0.5.0] - 2026-12-29

### Added

- `gai integrity --base <ref>` and `gai check --base <ref>` comparing against `git merge-base <ref> HEAD`, with workspace-guarded CI base auto-detection (`GITHUB_ACTIONS`, `GITLAB_CI`, Azure Pipelines, Bitbucket Pipelines, Buildkite).
- Generated GitHub Actions workflows now include `fetch-depth: 0` on `actions/checkout@v4` so `merge-base` integrity checks have history.
- Extracted CLI argument parsing and safe init mode resolution into `src/cli-args.mjs`; exported `buildWizardDefaults` and `detectCiBaseRef`.
- Per-kind `docs/feature-map.md` templates: `feature-map-cpp-template.md` for `kind: "cpp"` (build/test commands, `compile_commands.json`, HTTP/MQTT/UCI contracts, filters, event-loop/daemon gotchas), `feature-map-template.md` for `kind: "ui"`, and combined `feature-map-fullstack-template.md` for `kind: "fullstack"`.
- `detectExistingTools()` now walks from `root` up to `git rev-parse --show-toplevel` (also checking `.github/instructions/`) so monorepo subdirectories inherit repo-level AI tool adapters.
- Smart CI scaffolding: `gai init` skips `.github/workflows/ui-guardrails.yml` with an explanation when `--no-ci` is passed, when `root !== gitRoot`, or when `remote.origin.url` is not GitHub.
- Offline / Vitest-Browser screenshot support via `verify.screenshotCmd` in `guard.config.mjs` and `scripts/verify.mjs --screenshot`.
- Deep subdirectory `fullstack` layout: explicit `uiDir` / `cppDir` in `FullstackGuardConfig` plus automatic nested `package.json` discovery up to depth 3 (e.g. `src/assets/vite/`).

### Fixed

- `gai lint`, `gai check`, `gai baseline`, and `scripts/verify.mjs` now load `guard.config.mjs` via dynamic `import()` (with monotonic cache-busting query params) so imported/spread configs work instead of being ignored by regex parsing (Bug 1).
- Deprecated `readConfigSync()` now strips `//` and `/* */` comments outside quoted strings so commented-out options like `// strict: true` never activate rules, while preserving URLs inside strings; fixed `userConfig` fallthrough when `{}` is passed explicitly (Bug 2).
- `gai integrity` now scans untracked non-ignored files (tests, source, coverage configs, and C++ `NOLINT` checks) while skipping binary, empty, and oversized files (Bug 4).
- `gai integrity` now fails loudly instead of silently passing when `git diff`, `git ls-files`, base ref lookup, or `git merge-base` fails (including shallow clones) (Bug 16).
- Bare `gai` prints help in non-interactive shells without writing any files, and `gai init` refuses to write non-interactively unless `--yes` is passed (Bug 5).
- In interactive terminals, CLI flags pre-fill wizard prompts instead of skipping confirmation; only `--yes` skips the wizard (Bug 6).
- Standalone ESLint runs in `gai lint` / `gai baseline` now filter out `Definition for rule '...' was not found` errors caused by legacy disable comments referencing plugins from the repo's own ESLint config, while keeping `ui-guardrails/no-suppression-comments` active.

## [0.4.1] - 2026-12-29

### Added

- `gai init` records `cliVersion` in `.guardrails/manifest.json` and runs the repo's local formatter (`vp fmt --write` or configured `prettier --write`) solely on files it created or modified (skipped in `--dry-run`), tracking `formattedHash` to keep `init` idempotent and preserve user-edit detection.
- `gai doctor` emits a non-failing `WARN` when `.guardrails/manifest.json` is from an older/unknown `guard-ai` version (suggesting `gai init . --yes`) or when legacy `.clang-tidy`/`.clang-format` files linger in a non-C/C++ repo.

### Fixed

- `ui-guardrails/electron-boundary` now skips pure TypeScript type-only imports/exports (including inline `import { type Foo }`, `export type`, and `export type *`) while keeping runtime imports strict, and skips test files by default (`allowTests: true`).

## [0.4.0] - 2026-12-29

### Added

- Separated `guard.config.mjs` and TypeScript types into `UiGuardConfig` (`kind: "ui"`), `DrogonGuardConfig` (`kind: "cpp"`), and `FullstackGuardConfig` (`kind: "fullstack"`) with dedicated `verify` (`cmd`/`url`/`screenshot` vs `buildDir`/`clangTidy`/`testCmd`) and `dirs` shapes.
- Out-of-the-box `scripts/verify.mjs --screenshot [url] [--out <name.png>] [--wait <ms>] [--timeout <ms>] [--no-full-page] [--no-launch]` supporting Playwright (`waitUntil: "load"`) and system Chrome/Chromium headless fallback.
- UI screenshot freshness gate in `gai check` and `gai doctor`: modified UI files (`.tsx`, `.jsx`, `.vue`, `.svelte`, `.css`, `.scss`, `.sass`, `.less`, `.html`) require a valid image screenshot newer than the latest UI edit (opt out via `verify: { screenshot: false }`).
- Automatic `clang-tidy` integration in `gai check` when `compile_commands.json` and `clang-tidy` are available (plus `findCompileCommandsDir` and `runClangTidyCheck`).
- New `gai lint` rules for Drogon/C++: `drogon/no-blocking-sleep`, `cpp/no-shell-exec`, `cpp/no-detached-thread`, `drogon/no-sync-future-wait`, and `drogon/no-stdout-logging` (warning), plus extended `execSqlAsyncFuture(...).wait*()` detection.
- Pure-AST `ui-guardrails/no-implied-eval` rule covering string/template `setTimeout`/`setInterval`/`execScript` and `new Function()`/`Function()` calls (replacing ESLint built-in `no-implied-eval` so ESLint and Oxlint report identical rule IDs without double-reporting).
- `guard-ai/oxlint` subpath export providing `createOxlintConfig({ stack, layout, strictReact, strict, explanatoryComments, allowUseEffect })` for Vite+ / Oxlint configs (without auto-editing `vite.config.ts`).
- Unified diagnostic normalization (`src/diagnostics.mjs`) shared by `burn-in` telemetry and `baseline` ratchets across ESLint and Oxlint / `vp lint --format=json`.
- Strict Oxlint parity gate (`src/oxlint-gate.mjs`) that only skips the duplicate ESLint pass when `--print-config` verifies `jsPlugins`, all required rules at `error`/`deny`, un-weakened options (`allowEmptyCatch`, `allow`), no `overrides` downgrades, no `.vue`/`.svelte` files, and non-zero linted file count.
- `.gitignore`, `**/.worktrees/**`, `**/dist-*/**`, and configurable `ignores` support in ESLint config generation, C++ source scanning, and Oxlint surface scanning.
- Smarter Electron layout auto-detection (`src/electron/`, `src/electron/preload.ts`, `vite.config.*`, `electron.vite.config.*`, `package.json` `main`), `electronLayout` config override, and `vite.config.*` dev-server port detection.
- Recursive evidence scanning (depth 3) plus configurable `verify.evidenceDir`, `verify.doctorCmd`, and `lintCmd` (with automatic `vpr lint` reuse when `scripts.lint` exists).
- Compact `AGENTS.md` injection (`--compact` / `compactAgents: true`, default when an existing unmanaged `AGENTS.md` is present).
- Compact per-rule/per-directory check summary saved alongside full output in `.guardrails/last-check.log`, plus brownfield `gai baseline` hint on failures.
- OpenWrt C/C++ checks (`src/openwrt-lint.mjs`) catching missing `-Werror`, `system()`/`popen()`, direct `/etc/config` writes, and retained `uci` commands.
- `gai doctor` checks for `package.json` `main` entry existence, Tauri assets, and Tauri major version alignment.

### Changed

- Pure C++ Drogon repos (`kind: "cpp"`) no longer scaffold or require `scripts/verify.mjs`, `docs/feature-map.md`, `package.json`, or UI screenshot evidence during `gai init`, `gai doctor`, and `gai check`.
- Interactive setup wizard asks for `multiProduct` instead of `strictReact` on pure Drogon repos.
- `hasDrogonManifest` scans nested subdirectories up to depth 2 (e.g. `services/drogon-server/CMakeLists.txt`) while ignoring `target/`, `vendor/`, `dist/`, `dist-*/`, `.worktrees/`, and `cmake-build-*`.
- Burn-in summary now shows pass/fail counts with simplified check/cross status icons, and Drogon lint zero-findings output includes the scanned C++ file count.

### Fixed

- `findStaleDocPaths()` now skips bare extension-only tokens without `/` (e.g. `.d.ts`, `.test.ts`, `.test.jsx`, `.test.mjs`).
- Electron boundary `roleOfFile` now checks `preload` → `main` → `renderer` so `src/electron/main.ts` is classified as `main` when `renderer` is `["src"]`.
- `gai doctor` now prints `missing` instead of `present` when `scripts/verify.mjs` does not exist.
- `gai integrity` now ignores commented-out assertions (JS/TS/C++/Rust/Go and Python `#` comments) when counting added assertions, catching commented-out `expect(...)` / `assert` lines as `weakened-assertions`.
- `gai log` now loads `guard.config.mjs` via `loadUserConfig` before checking burn-in mode, matching the other CLI commands.

## [0.3.0] - 2026-12-26

### Added

- Automatic rule-level burn-in telemetry (`{ ruleId, severity, count, file }`, relative POSIX paths only, capped at 200 rules per run with 512KB log rotation) in `gai lint`, `gai integrity`, and `gai check`.
- Upgraded `gai report` rule dashboard separating auto-telemetry (`hits`, `runs`, clean streak, `fp`, `ovr`) from manual `gai log` outcomes (escaped bugs outside linter coverage).
- Compact 1-line (0 findings) or 2-line (hits + feedback command) burn-in summary hint when `burnIn: true`.
- Documented release flow, `CHANGELOG.md`, and CI checks that keep `package.json`, git tags, npm, and GitHub Releases aligned.

## [0.2.5] - 2026-12-26

### Added

- Drogon C++ stack preset with `.clang-tidy`, `.clang-format`, and `.editorconfig`.
- Shared C++ lexer and NOLINT integrity checks.
- Phase 1 `gai lint` rules for Drogon event-loop sync APIs, DrogonTest integrity, and coroutine captures.
- Phase 1.5 GTest / DrogonTest split, GTest integrity gates, and optional multi-product include / ifdef / controller gates.
- Configurable C++ directories in `guard.config.mjs` `dirs`.
- ESLint API banlist rules and `useLayoutEffect` coverage for the product hook rule.
- Strict ESLint rule tier and `gai baseline` ratchet for gradual cleanup.
- Vite+-style TTY banner with emoji and ANSI color.

### Changed

- Explanatory-comment lint is opt-in.
- `gai init` defaults to detected AI tools, or Antigravity only.
- Wizard shows the resolved target path.

### Fixed

- Official Drogon corpus false positives in test-integrity and sync API checks.
- C++ `lineOf` is indexed instead of quadratic.
- TypeScript 7 target repos parse with the bundled TypeScript 6 compiler.

## [0.2.4] - 2026-12-26

### Changed

- Wizard prints the full resolved target path and branded banner.

## [0.2.3] - 2026-12-26

### Added

- TTY emoji and ANSI color output, with plain text in CI or when `NO_COLOR` is set.

## [0.2.2] - 2026-12-26

### Fixed

- Lint TypeScript 7 repositories with the bundled TypeScript 6 compiler.
- npm OIDC trusted publishing no longer inherits a dummy `NODE_AUTH_TOKEN`.

## [0.2.1] - 2026-12-26

### Fixed

- Patch republish after the 0.2.0 tag. npm has no `0.2.0` artifact.

## [0.2.0] - 2026-12-26

### Changed

- Guardrail ESLint rules load from the installed `guard-ai` package.
- `doctor`, `init`, and generated CI require a local `guard-ai` dependency and pinned `gai check`.
- Generated scripts call `gai lint` / `gai check`, upgrade legacy scripts, and fail when verification is unready.

### Fixed

- Custom ESLint rules always run, including in vite-plus repos.
- `doctor` no longer reports a false green on an incomplete install.

## [0.1.1] - 2026-12-25

### Added

- `gai integrity` catches skipped tests, lowered coverage, weakened assertions, and bare suppressions.
- `gai verify-deps` flags hallucinated, deprecated, or newly published npm packages.

## [0.1.0] - 2026-12-25

### Added

- Unified `guard-ai` / `gai` CLI, `guard.config.mjs`, and multi-tool adapters.
