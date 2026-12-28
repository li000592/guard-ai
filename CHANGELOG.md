# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
While the major version is `0`, user-facing features bump the minor version and fixes bump the patch version.

## [Unreleased]

### Fixed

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
