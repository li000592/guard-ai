# 🛡️ guard-ai (`gai`)

> **Unified AI engineering guardrails** — one short `gai` CLI + `guard.config.mjs` (`defineConfig`) to keep AI coding agents deterministic, self-verifying, and continuously calibrated across **Desktop Apps, Web UI, and beyond**.

![CI](https://github.com/li000592/guard-ai/actions/workflows/ci.yml/badge.svg)
[![npm version](https://img.shields.io/npm/v/guard-ai?color=cb3837&logo=npm)](https://www.npmjs.com/package/guard-ai)
![CLI](https://img.shields.io/badge/CLI-gai_%283_chars%29-7C3AED)
![Node](https://img.shields.io/badge/Node-%E2%89%A520.19-339933?logo=nodedotjs&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-blue)

---

## 🎯 Why `guard-ai`?

Most "AI rules" are giant markdown files that drift out of date and get ignored. Inspired by **Vite+** (`vite-plus` → `vp`), **`guard-ai`** pairs an obvious package name with a **3-letter daily command (`gai`)** and a single declarative **`guard.config.mjs`**:

1. **Enforce deterministically** — Move constraints up the inverse pyramid into architecture boundaries, types, teaching-style lints (`vp lint` / ESLint / `clang-tidy`), and runnable verification scripts.
2. **Calibrate with real data** — **Burn-In Mode** logs real catches vs. false positives to `.guardrails/log.jsonl` (toggle anytime with `gai burn-in on|off`).
3. **One command for humans & AI** — `gai check` runs guardrail lint, **diff test-integrity checks** (catching `.skip`/`.only`, lowered coverage, and bare suppressions across TS/Python/Rust/C++), doc path validation, and verification health in milliseconds, plus `gai verify-deps` to block hallucinated (404) npm packages.

### Supported & Planned Stacks

| Stack | Status | Notes |
| --- | --- | --- |
| **Tauri v2** | ✅ Ready | Auto-detected; defaults to `vp lint` (`oxlint`) when `vite-plus` is present |
| **Web (React / Vite)** | ✅ Ready | Auto-detected; `ui-layer-boundary` + optional `strictReact` (`useEffect` ban) and `explanatoryComments` |
| **Electron** | ✅ Ready | Includes `main` / `preload` / `renderer` boundary lint |
| **OpenWrt C++ Apps** | ✅ Ready | CMake `-Werror` check, `.clang-tidy` baseline (`src/templates/clang-tidy.yaml`), `system()`/`popen()` ban, UCI single-writer & `retained=false` enforcement |
| **Drogon Web Server** | ✅ Phase 1.5 | Lexical `gai lint` for NOLINT, DrogonTest/GTest integrity, FastDbClient/sync API checks, and optional multi-product boundaries |
| **Python / Go / Monorepos** | 🗺️ Planned | Plug-in presets & language-specific checks |

---

## 🤖 Install with AI (Copy-Paste Prompt)

Paste this into Cursor, Claude Code, Copilot, or Antigravity opened in your target repo:

```text
Install guard-ai into this repository:
1. Install it as a dev dependency (`pnpm add -D guard-ai` or `npm i -D guard-ai`).
2. Run `./node_modules/.bin/gai init . --dry-run` first and show me the plan.
3. After confirming no unexpected overwrites, run `./node_modules/.bin/gai init . --yes`.
4. Populate the configured feature registry (`docs/feature-map.md` or `verify.features`) with the repo's real dev command, routes, and core user flows, and record at least one real verification artifact in the configured evidence directory.
5. Run `./node_modules/.bin/gai doctor` and `./node_modules/.bin/gai check`, and report the observed output as Evidence.
```

---

## 🚀 Quick Start

```bash
# Official install (required so CI and npm scripts run pinned local `gai`)
pnpm add -D guard-ai              # or: npm i -D guard-ai

# Interactive setup wizard (shows detected stack/layout/CI sources & previews file counts)
./node_modules/.bin/gai init

# Non-interactive scaffold (required in CI / agent shells)
./node_modules/.bin/gai init --yes   # preview first: ./node_modules/.bin/gai init --dry-run
./node_modules/.bin/gai upgrade --yes  # refresh managed templates safely (preserves edited files)

# Unified all-in-one check (lint + diff integrity + doc refs + feature-map + evidence + verify --doctor)
# On a freshly initialized clean repo, untouched placeholders & initial missing evidence report TODO (exit 0).
npm run guardrails:check          # runs local `gai check`

# Individual commands (CI uses ./node_modules/.bin/gai check --base origin/main)
./node_modules/.bin/gai lint         # runs vp lint / oxlint (via parity gate) or guard-ai ESLint rules
./node_modules/.bin/gai integrity --base origin/main  # catch committed .skip/.only, lowered coverage, bare suppressions
./node_modules/.bin/gai integrity --staged            # pre-commit: check only staged index changes
./node_modules/.bin/gai check --skip integrity        # single-commit staged exports (always prints SKIP)
./node_modules/.bin/gai verify-deps  # verifies package.json deps exist on npm (blocks 404 hallucinated packages)
./node_modules/.bin/gai doctor       # checks install health, config keys, Electron layout & stale doc refs
./node_modules/.bin/gai baseline     # snapshots legacy violations at configured strictness level

# 📊 Burn-in calibration mode
./node_modules/.bin/gai burn-in status
./node_modules/.bin/gai burn-in off  # updates `burnIn: false` in guard.config.mjs (or `on`)
./node_modules/.bin/gai log --event catch --target vp-lint --msg "caught forbidden store import in ui/"
./node_modules/.bin/gai report

# Preview-only (does NOT make CI runnable until guard-ai is added to devDependencies)
npx guard-ai@latest init . --dry-run
```

---

## ⚙️ Configuration (`guard.config.ts` / `guard.config.mjs`)

Author configs with orthogonal composable presets in `extends` (strings like `["react", "drogon"]` or helpers from **`guard-ai/presets`**: `react`, `electron`, `tauri`, `web`, `cpp`, `drogon`, `openwrt`), grouped blocks (`lint`, `verify`, `integrity`, `agents`, `ci`), or legacy flat keys (`kind: "ui" | "cpp" | "fullstack"` kept as backwards-compatible aliases):

```js
import { defineConfig } from "guard-ai";
import { electron, react } from "guard-ai/presets";

export default defineConfig({
  extends: [
    electron({
      main: "src/electron",
      preload: "src/electron/preload.ts",
      renderer: "src/renderer",
    }),
    react({ effects: "ban" }),
  ],
  lint: {
    level: "recommended", // "essential" | "recommended" | "strict"
    rules: { "ui-guardrails/no-product-use-effect": "warn" },
  },
  verify: {
    run: "npm run verify -- {feature}",
    features: "features.yaml",
    evidence: "artifacts",
  },
  integrity: {
    base: "origin/main", // default base ref for CI
    strictCi: true,      // fail (not warn) in CI if base ref cannot be resolved
  },
  agents: { tools: ["copilot", "claude"], compact: true },
  ci: "none",
});
```

### Vite+ / Oxlint Integration

Pass the same config object directly to `createOxlintConfig()` from **`guard-ai/oxlint`**:

```ts
import { defineConfig } from "vite-plus";
import { createOxlintConfig } from "guard-ai/oxlint";
import guardConfig from "./guard.config.mjs";

export default defineConfig({
  lint: createOxlintConfig(guardConfig),
});
```

*(Native `guard.config.ts` works on Node ≥ 22.18. Precedence: **CLI flags > `guard.config` > `.guardrails/manifest.json` > auto-detect**.)*

### Custom Rules & Boundaries (`v0.7.0`)

```js
export default defineConfig({
  lint: {
    plugins: ["eslint-plugin-import"],
    rules: { "import/no-cycle": "error" },
  },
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

Promote recurring catches from `gai log --event catch --target <rule> --msg "<fix>"` into permanent `customRules` or `boundaries`; `integrity` locks existing rules one-way so agents cannot weaken them.

---

## 📦 What Gets Installed

| Path | Purpose |
| --- | --- |
| `guard.config.mjs` / `.ts` | Single source of configuration (`extends`, `lint`, `verify`, `integrity`, `agents`, `ci`, plus legacy flat keys) |
| `AGENTS.md` | Compact hard rules + **Enforcement Matrix** + **AI Pre-Delivery Checklist** (skip with `--no-agent`) |
| `.guardrails/BACKGROUND.md` | Inverse pyramid, verification skills, anti-prose rationale & real-world case studies |
| `guard-ai/eslint-plugin` | Teaching-style rules loaded from the installed package (`no-explanatory-comments`, `no-suppression-comments`, `ui-layer-boundary`, `electron-boundary`, `no-product-use-effect`, `no-implied-eval`) |
| `eslint.config.guardrails.mjs` | Flat ESLint config that imports `guard-ai/eslint-plugin` (respects `.gitignore`, `.worktrees/`, `dist-*/`) |
| `.clang-tidy` / `.clang-format` / `.editorconfig` | High-ROI C++20/23 baseline and formatting defaults (only scaffolded when C/C++ sources are detected) |
| `scripts/verify.mjs` | `--doctor` / `--launch` / `--screenshot` (supports offline `verify.screenshotCmd`) / `--evidence` / `--cleanup` (skip with `--no-verify` or `verify.run`) |
| `docs/feature-map.md` or `verify.features` | Sitemap/contract template adapted to selected presets (UI, C++ routes/MQTT/UCI, or combined); honors a configured `features.yaml` |
| `.agents/`, `.cursor/`, `.claude/`, `.github/skills/` | Multi-tool adapters (**Antigravity**, **Cursor**, **Claude Code**, **Copilot**, auto-detected up to git root) + 8 workflows. Copilot reuses `.agents/skills/` when Antigravity is also selected |
| `.github/workflows/ui-guardrails.yml` | CI workflow running repo-local `gai check` (skipped on non-GitHub remotes, nested subdirs, `ci: "none"`, or `--no-ci`) |

---

## 🔁 How Humans & AI Evolve This System

```mermaid
flowchart LR
    A["🚀 gai init\n(guard.config.mjs)"] --> B["🧱 Hard Constraints\n(Types + Lint + Verify)"]
    B --> C["📊 Burn-In Mode\n(.guardrails/log.jsonl)"]
    C --> D["🔁 Shift Left\n(gai check)"]
    D --> B
```

1. **Require Evidence before claiming done** — Run the real artifact and report `Command run`, `Observed result`, and `Before/After or test output`.
2. **Shift left after every correction** — Prefer **1. Architecture / types** → **2. Lint / test** (error message names the fix) → **3. Script / skill** → **4. Prose** (last resort).
3. **Prove every new check fails** — Confirm it fails on a real defect and passes after fixing.
4. **Review burn-in reports** — Run `gai report` periodically and prune rules that only create noise.

---

## 🧪 Development

```bash
npm test
npm run release:check
node bin/guard-ai.mjs --help
```

User-facing changes belong in [`CHANGELOG.md`](CHANGELOG.md). Upgrading from `0.x` to `1.0`? See [`docs/migration-v1.md`](docs/migration-v1.md). Maintainers ship with [`RELEASING.md`](RELEASING.md).

## 📄 License

MIT
