# guard-ai (`gai`)

> **Unified AI engineering guardrails** — one short `gai` CLI and a single `guard.config.mjs` to keep AI coding agents deterministic, self-verifying, and continuously calibrated across **Web, Electron, Tauri, and C++**.

![CI](https://github.com/li000592/guard-ai/actions/workflows/ci.yml/badge.svg)
[![npm version](https://img.shields.io/npm/v/guard-ai?color=cb3837&logo=npm)](https://www.npmjs.com/package/guard-ai)
![CLI](https://img.shields.io/badge/CLI-gai_%283_chars%29-7C3AED)
![Node](https://img.shields.io/badge/Node-%E2%89%A520.19-339933?logo=nodedotjs&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-blue)

---

## Quick Start

```bash
# 1. Install locally (pinned for CI and npm scripts)
pnpm add -D guard-ai        # or: npm i -D guard-ai

# 2. Initialize (wizard in TTY; add --yes in CI / agent shells, --dry-run to preview)
pnpm exec gai init          # or: npx gai init

# 3. Run the all-in-one check
pnpm exec gai check         # or: npm run guardrails:check
```

Want to preview without installing first? Run `npx guard-ai@latest init . --dry-run`.

### Install with AI

Paste into Cursor, Claude Code, Copilot, or Antigravity inside your target repo:

```text
Install and calibrate guard-ai for this repository:
1. Inspect the repo first (stack, package manager, linter, layout, tests, existing CI/hooks) without editing files.
2. Add it as a dev dependency (`pnpm add -D guard-ai` or `npm i -D guard-ai`).
3. Run `pnpm exec gai init --dry-run` (or `npx gai init --dry-run`) with flags matching what you found (`--stack`, `--tools`, `--local` to try untracked, or `--hook` for pre-push), show me the plan, and wait for confirmation before running `--yes`.
4. Tune `guard.config.mjs` (layout, `verify.*`, initial `boundaries` / `customRules` if obvious) and populate `docs/feature-map.md` (or `verify.features`) with real dev/build commands, routes, and core flows. For UI repos, capture one real artifact via `node scripts/verify.mjs --screenshot` (or `--snapshot`).
5. Run the initial burn-in calibration pass:
   - Run `pnpm exec gai doctor` and `pnpm exec gai check` (use `pnpm exec gai baseline` if legacy violations exist so only new regressions fail).
   - If any check is noisy or misses a real repo rule, log it with `gai log --event false-positive|catch --target <rule> --msg "<reason>"` and check `gai report`.
   - Report the observed output as Evidence and propose the smallest next adjustment.
```

---

## Why `guard-ai`?

Giant markdown rule files drift and get ignored. `guard-ai` shifts constraints into deterministic tools:

1. **Architecture & static rules first** — Boundaries, `*.hot.*` allocation bans, teaching-style lints (`vp lint` / Oxlint / ESLint / `clang-tidy`), and `gai integrity` (blocking `.skip`/`.only`, lowered coverage, bare suppressions, and newly added secrets).
2. **Real runtime & perf checks** — Interactive Playwright `--snapshot` / `--aria-click`, screenshot freshness, `gai perf` regression/budget gates, and optional `verify.formalCmd`.
3. **Zero-LLM continual learning** — Burn-in telemetry + `gai learn --capture` turn real catches into permanent rules instead of bloated prose.

![help agents write good code: low trust vs high trust feedback loop](docs/assets/trust_loop.svg)

---

## Supported Stacks

| Stack | Status | Key Guardrails |
| --- | --- | --- |
| **Web (React / Vite)** | Ready | `ui-layer-boundary`, optional `strictReact` (`useEffect` ban), `*.hot.*` allocation ban |
| **Electron** | Ready | `main` / `preload` / `renderer` isolation (opt-in `forbidTypeImports`), path-scoped instructions |
| **Tauri v2** | Ready | Auto-detected; defaults to `vp lint` (`oxlint`) when `vite-plus` is present |
| **OpenWrt C++** | Ready | CMake `-Werror`, `.clang-tidy`, `system()`/`popen()` ban, UCI single-writer & `retained=false` |
| **Drogon C++** | Phase 1.5 | Lexical lint for `NOLINT`, DrogonTest/GTest integrity, FastDbClient/sync API checks, multi-product boundaries |
| **Python / Go / Monorepos** | Planned | Plug-in presets & language-specific checks |

---

## Commands

Run with `pnpm exec gai`, `npx gai`, or `./node_modules/.bin/gai` when not on your `PATH`.

| Command | Purpose |
| --- | --- |
| `gai init [dir] [--yes] [--dry-run]` | Scaffold `guard.config.mjs`, `AGENTS.md`, rules, tool adapters, CI, and verify harness |
| `gai upgrade [dir] [--yes] [--dry-run]` | Refresh managed templates safely (preserves user-edited files) |
| `gai check [--base <ref>] [--changed] [--json]` | All-in-one gate: lint, integrity + secrets, doc/command refs, `verify --doctor`, optional `verify.formalCmd` |
| `gai lint [--changed]` | Run `vp lint` / Oxlint parity gate, `guard-ai` ESLint rules, C++/Drogon/OpenWrt checks, and `customRules` |
| `gai integrity [--base <ref> \| --staged]` | Catch `.skip`/`.only`, lowered coverage, bare suppressions, and newly added secrets (redacted) |
| `gai doctor` | Check install health, config keys, Electron layout, stale doc/command/`verify.*` refs, and `learned` cap |
| `gai baseline` | Snapshot legacy violations into `.guardrails/baseline.json` (ratchet mode) |
| `gai verify-deps [--offline]` | Block hallucinated (404), deprecated, or `<7d`-old npm packages |
| `gai perf [--input <file.json>] [--update]` | Compare benchmark JSON metrics against `.guardrails/perf-baseline.json` and `verify.perfBudgets` |
| `gai hook [install \| status \| uninstall]` | Manage Git `pre-push` hook (native `.vite-hooks/pre-push` or `.git/hooks/`) |
| `gai learn [--capture \| --add "<rule>"]` | Summarize telemetry, receive zero-LLM session-end hooks, or append capped notes to `AGENTS.md` |
| `gai burn-in [on \| off \| status \| reset]` | Toggle, inspect, or reset local-only telemetry (`.guardrails/log.jsonl`) |
| `gai log --event <type> [--target <rule>]` | Record `catch`, `false-positive`, `override`, `skill`, or `note` |
| `gai report [--since <date\|Nd>]` | Summarize rule signal-vs-noise and promotion candidates |

---

## Configuration (`guard.config.ts` / `guard.config.mjs`)

Compose orthogonal presets via `extends` (strings like `["react", "drogon"]` or helpers from **`guard-ai/presets`**: `react`, `electron`, `tauri`, `web`, `cpp`, `drogon`, `openwrt`):

```js
import { defineConfig } from "guard-ai";
import { electron, react } from "guard-ai/presets";

export default defineConfig({
  extends: [
    electron({
      main: "src/electron",
      preload: "src/electron/preload.ts",
      renderer: "src/renderer",
      forbidTypeImports: true, // optional: block cross-process `import type`
    }),
    react({ effects: "ban" }),
  ],
  lint: {
    level: "recommended", // "essential" | "recommended" | "strict"
    rules: { "ui-guardrails/no-product-use-effect": "warn" },
  },
  verify: {
    doctorCmd: "npm run verify -- --doctor",
    features: "features.yaml",
    evidenceDir: "artifacts",
    perfCmd: "node scripts/bench.mjs",
    perfBudgets: { typingP90Ms: { max: 16.6 }, coldLaunchMs: { maxRegressionPct: 5 } },
    formalCmd: "tlc specs/auth.tla", // optional: run in `gai check`
  },
  integrity: { base: "origin/main", strictCi: true },
  agents: { tools: ["cursor", "claude"], compact: true },
  ci: "github",
});
```

### Vite+ / Oxlint

```ts
import { defineConfig } from "vite-plus";
import { createOxlintConfig } from "guard-ai/oxlint";
import guardConfig from "./guard.config.mjs";

export default defineConfig({
  lint: createOxlintConfig(guardConfig),
});
```

### Custom Rules & Boundaries

```js
export default defineConfig({
  lint: { plugins: ["eslint-plugin-import"], rules: { "import/no-cycle": "error" } },
  customRules: [
    { id: "no-raw-sql", files: ["src/**/*.ts"], match: "db\\.query\\(", message: "Use parameterized queries." },
    { id: "no-raw-new", files: ["src/**/*.cpp"], match: "\\bnew\\s+\\w+", message: "Use std::make_unique." },
  ],
  boundaries: [
    { id: "ui-no-db", from: "src/ui/**", forbidImportFrom: ["src/db/**"], message: "UI cannot import DB layer." },
    { id: "core-no-hal", from: "src/core/**", forbidImportFrom: ["src/hal/**"], message: "Core cannot include HAL headers." },
  ],
});
```

*(Native `guard.config.ts` works on Node ≥ 22.18. Precedence: **CLI flags > `guard.config` > `.guardrails/manifest.json` > auto-detect**.)*

---

## Plugins, Continual Learning & Outer Loop

- **Dual Cursor + Claude Code plugins**: ships `.cursor-plugin/plugin.json` (`hooks/cursor-hooks.json`), `.claude-plugin/plugin.json` (`hooks/hooks.json`), and shared `skills/<id>/SKILL.md` generated from `src/prompts.mjs` (`npm run plugin:sync`; drift-checked by `npm run release:check`). Plugins distribute the **agent layer** (9 skills + zero-LLM stop capture hook); `gai init` owns repo-level lint, CI, and `guard.config.mjs`.
- **Continual learning (zero LLM)**: `gai learn --capture --event stop` records session-end captures and recent failed runs to `.guardrails/log.jsonl` (always exits `0`; distinct from Git pre-push `gai hook`). Review promotion candidates with `gai learn`, or append durable judgment to the isolated, 12-bullet-capped `<!-- guard-ai:learned:start/end -->` block with `gai learn --add "<rule>"`.
- **Inner loop vs outer loop**: `guard-ai` owns the **inner loop** (rules, integrity + secret diff scan, runtime/perf/formal verification, normalized `--json` with exit codes `0 / 1 / 2`). External outer-loop systems (CI, Linear/Slack/Sentry bots) call `gai check --json` rather than embedding bot logic in this CLI.

---

## What Gets Installed

| Path | Purpose |
| --- | --- |
| `guard.config.mjs` / `.ts` | Single source of configuration |
| `AGENTS.md` | Compact hard rules, Enforcement Matrix, and Pre-Delivery Checklist (skip with `--no-agent`) |
| `.guardrails/BACKGROUND.md` | Inverse pyramid rationale, verification skills, and case studies |
| `.guardrails/principles.md` | Short design-principle, project-goal, and empirical-research anchors |
| `eslint.config.guardrails.mjs` | Flat ESLint config loading `guard-ai/eslint-plugin` (skipped when Oxlint parity gate is active) |
| `.clang-tidy` / `.clang-format` / `.editorconfig` | C++20/23 baseline defaults (C/C++ repos only) |
| `scripts/verify.mjs` | `--doctor`, `--launch`, `--screenshot`, `--snapshot`, `--aria-click`, `--fuzz`, `--evidence`, `--cleanup` |
| `docs/feature-map.md` (or `verify.features`) | Feature/contract registry template |
| `.agents/`, `.cursor/`, `.claude/`, `.github/skills/` | Multi-tool adapters + 9 workflow skills (including `learn`) |
| `.github/workflows/ui-guardrails.yml` | CI running pinned local `gai check` (skipped on non-GitHub remotes, subdirs, or `--no-ci`) |

---

## How It Works

![how guard-ai builds trust: the inverted pyramid](docs/assets/trust_pyramid.svg)

1. **Shift left after every correction** — Fix the defect, then push prevention up: **architecture/types** → **lint/test** → **script/skill** → **prose** (last resort).
2. **Prove every check** — Confirm new checks fail on a real bad input and pass after fixing.
3. **Require Evidence** — Run the real artifact (CLI/API/UI) before claiming done.
4. **Calibrate with `gai report` / `gai learn`** — Promote recurring catches to rules; prune noisy ones.

---

## Development

```bash
npm test
npm run typecheck
npm run release:check
node scripts/sync-plugin.mjs --check
```

- Changes live in [`CHANGELOG.md`](CHANGELOG.md)
- Contract test recipes (`customRules` / `boundaries` / Zod ↔ generated types): [`docs/recipes-contract-tests.md`](docs/recipes-contract-tests.md)
- Upgrading from `0.x` to `1.0`: [`docs/migration-v1.md`](docs/migration-v1.md)
- Maintainer release flow: [`RELEASING.md`](RELEASING.md)

## License

MIT
