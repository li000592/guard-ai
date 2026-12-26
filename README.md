# 🛡️ guardrails-for-ai

> **An AI-first engineering guardrail & calibration system** — starting with **Desktop Apps & UI** (Tauri, Web, Electron) and designed to extend across any codebase so AI coding agents stay reliable, self-verifying, and continuously improvable.

![CI](https://github.com/li000592/guardrails-for-ai/actions/workflows/ci.yml/badge.svg)
![Node](https://img.shields.io/badge/Node-%E2%89%A518-339933?logo=nodedotjs&logoColor=white)
![CLI](https://img.shields.io/badge/CLI-%40clack%2Fprompts-7C3AED)
![Focus](https://img.shields.io/badge/Focus-AI_Engineering_Systems-0EA5E9)
![License](https://img.shields.io/badge/License-MIT-blue)

---

## 🎯 Vision

Most "AI rules" are static markdown checklists that drift out of date and get ignored. **`guardrails-for-ai`** treats agent reliability as an **engineering system**:

1. **Enforce deterministically** — Move constraints up the inverse pyramid into architecture, types, lints, and runnable verification harnesses.
2. **Calibrate with real data** — Run **Burn-In Mode** by default to log what actually catches bugs vs. what creates noise.
3. **Stay portable** — Same core methodology (`AGENTS.md` + `BACKGROUND.md` + workflows + `doctor` + burn-in telemetry) works across languages, runtimes, and AI tools (**Cursor**, **Claude Code**, **GitHub Copilot**, **Antigravity**).

### Supported & Planned Stacks

| Stack | Status | Notes |
| --- | --- | --- |
| **Tauri v2** | ✅ Ready | Auto-detected; works alongside `vp lint` (`oxlint`) or ESLint |
| **Web (React / Vite)** | ✅ Ready | Auto-detected; optional `--strict-react` (`useEffect` ban) |
| **Electron** | ✅ Ready | Includes `main` / `preload` / `renderer` boundary lint |
| **OpenWrt C++ Apps** | 🔜 Next | CMake/C++20/23, `-Werror` GCC+glibc check, `procd`, UCI single-writer & smoke checks |
| **Drogon Web Server** | 🔜 Next | Async handler safety, auth-guard checks, config/secret hygiene, REST/WS smoke checks |
| **Python / Go / Monorepos** | 🗺️ Planned | Plug-in presets & language-specific checks |

---

## ✨ Why It Exists

Most AI rules are giant markdown files that drift out of date and get ignored. **`guardrails-for-ai`** puts deterministic checks first and keeps prose lean:

```mermaid
flowchart LR
    A["🚀 init\n(@clack/prompts or --yes)"] --> B["🧱 AGENTS.md +\nLint & Verify Harness"]
    B --> C["📊 Burn-In Mode\n(.guardrails/log.jsonl)"]
    C --> D["🔁 Shift Left\n(promote to types / lint / tests)"]
    D --> B
```

- **🧠 Short `AGENTS.md`, deep `.guardrails/BACKGROUND.md`** — Hard rules stay compact and scannable (with an Enforcement Matrix). Full rationale — the **inverse pyramid trust model**, **verification skill design**, **why prose & adversarial reviews fail**, and **real-world YouTube / `tibo.dog` case studies** — lives in `.guardrails/BACKGROUND.md` for AI to read on demand.
- **🎯 Stack-aware** — Auto-detects **Tauri v2**, **Web (React / Vite)**, and **Electron**, and defaults to **`vp lint` (`oxlint`)** when `vite-plus` is present.
- **🤖 Multi-tool adapters** — Scaffolds rules and 6 reusable workflows for **Cursor**, **Claude Code**, and **GitHub Copilot**.
- **📈 Built-in Burn-In Mode** *(recommended default)* — Logs real catches, false positives, overrides, and CLI runs to `.guardrails/log.jsonl` (gitignored) so you can trim noise with real data.
- **🔍 Stale doc path detection** — `doctor` warns when `AGENTS.md` or `docs/feature-map.md` references deleted or renamed files.
- **🔒 Safe & idempotent** — Never overwrites existing prose or user-edited managed files unless `--force` is passed.

---

## 🤖 Install with AI (Copy-Paste Prompt)

Paste this into Cursor, Claude Code, Copilot, or any coding agent opened in your target UI repo:

```text
Install guardrails-for-ai into this repository:
1. If not already available locally, clone https://github.com/li000592/guardrails-for-ai to a temp directory and run `npm install`.
2. Run `node <path-to-guardrails-for-ai>/bin/ui-guardrails.mjs init . --dry-run` first and show me the plan.
3. After confirming no unexpected overwrites, run `node <path-to-guardrails-for-ai>/bin/ui-guardrails.mjs init . --yes` (burn-in mode is enabled by default).
4. Run `node <path-to-guardrails-for-ai>/bin/ui-guardrails.mjs doctor .` and `check .` (or the repo's own `lint` command), and report the observed output as Evidence.
5. Fill in `docs/feature-map.md` with the repo's real dev command, routes, and core user flows.
```

---

## 🚀 Usage

```bash
# Interactive setup wizard (@clack/prompts — like create-vite)
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs

# Preview planned changes without writing files
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs init . --dry-run

# Non-interactive install for AI agents / CI (auto-detects stack & defaults)
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs init . --yes

# Also ban useEffect in UI product code (excluding tests and hooks/use*.ts)
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs init . --strict-react

# Check installation health + detect stale file refs in docs
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs doctor .

# Run lint guardrails + verify --doctor
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs check .

# 📊 Burn-in mode: toggle on/off, log what guardrails caught / missed, then review
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs burn-in . status
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs burn-in . off   # or `on`
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs log . --event catch --target vp-lint --msg "caught unused var"
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs report .
```

---

## ⚙️ Configuration (`guardrails.config.mjs`)

`init` generates a Vite-style `guardrails.config.mjs` at your project root so both humans and AI have a single declarative config file (with full IDE autocomplete via `GuardrailsConfig` / `defineConfig`):

```js
// Works with zero local dependency via JSDoc, or `import { defineConfig } from "guardrails-for-ai"`
/** @type {import("guardrails-for-ai").GuardrailsConfig} */
export default {
  stack: "tauri", // "tauri" | "web" | "electron"
  tools: ["cursor", "claude", "copilot"],
  burnIn: true,
  strictReact: false,
  verify: {
    cmd: "pnpm dev",
    url: "http://127.0.0.1:5173",
  },
};
```

Edit `guardrails.config.mjs` and re-run `guardrails-for-ai init . --yes` (or toggle `burn-in . on|off`, which updates `guardrails.config.mjs` directly). Precedence: **CLI flags > `guardrails.config.mjs` > `.guardrails/manifest.json` > auto-detect**.

---

## 📦 What Gets Installed

| Path | Purpose |
| --- | --- |
| `guardrails.config.mjs` | Vite-style single source of configuration (`stack`, `tools`, `burnIn`, `strictReact`, `verify`) |
| `AGENTS.md` | Compact hard rules + **Enforcement Matrix** (merged via markers) |
| `.guardrails/BACKGROUND.md` | Inverse pyramid, verification skills, anti-prose rationale & case studies |
| `.guardrails/eslint-plugin-ui-guardrails.mjs` | ESLint rules (`no-explanatory-comments`, `no-suppression-comments`, `ui-layer-boundary`, `electron-boundary`, `no-product-use-effect`) |
| `eslint.config.guardrails.mjs` | Standalone flat ESLint config (also enforces `no-empty` on `catch {}`, `no-eval`, `no-implied-eval`) |
| `src/templates/clang-tidy.yaml` | High-ROI C++20/23 `.clang-tidy` baseline (`cert-env33-c`, owning-memory, casts, concurrency) for OpenWrt / Drogon |
| `scripts/verify.mjs` | `--doctor` / `--launch` / `--evidence` / `--cleanup` verification scaffold |
| `docs/feature-map.md` | User-facing sitemap template for verification |
| `.cursor/`, `.claude/`, `.github/prompts/` | Tool adapters + 6 workflows (`no-prose`, `no-comments`, `create-verification-skill`, `shift-left`, `intent-compete`, `statechart`) |
| `.github/workflows/ui-guardrails.yml` | CI workflow running `guardrails:check` |

---

## 🔁 How Humans & AI Evolve This System

Every change should leave **stronger proof** behind than before:

1. **Require Evidence before claiming done** — Run the real artifact and include `Command run`, `Observed result`, and `Before/After or test output`.
2. **Shift left after every correction** — Move prevention up the pyramid:
   - `1.` **Architecture / types** (make invalid states unrepresentable)
   - `2.` **Lint / test** (error messages name the root cause and fix)
   - `3.` **Script / skill** (freeze deterministic verification into `scripts/verify.mjs`)
   - `4.` **Rule prose** (last resort only)
3. **Prove every new check fails** — Confirm it fails on a real past defect and passes after the fix.
4. **Review burn-in reports** — Run `guardrails-for-ai report .` periodically and prune rules that only create noise.

---

## ✅ AI Pre-Delivery Checklist

Every target repo's `AGENTS.md` includes a checklist the user's AI can run before claiming done:

- [ ] **Intent** — Matched the confirmed `Goal`, `Root Problem`, and `Scope`
- [ ] **Build & Types** — Typecheck / build passes with zero new errors
- [ ] **Lint** — `vp lint`, `eslint`, `clippy`, or `-Werror` passes cleanly
- [ ] **Tests** — Relevant tests pass (e.g. `vp test related` or `--changed`); bug fixes show failing → passing output
- [ ] **Runtime Evidence** — Exercised the real CLI / API / UI path and attached verbatim output
- [ ] **Docs & Paths** — No stale file refs in `AGENTS.md` / `docs/feature-map.md` (`guardrails-for-ai doctor .`)
- [ ] **Diff Hygiene** — No stray secrets, unrequested `.md` files, workaround comments, or bare suppressions
- [ ] **Shift-Left** — User corrections turned into a proposal for types/lint/test and logged in `.guardrails/log.jsonl`

---

## 🧪 Development

```bash
npm test
```

## 📄 License

MIT
