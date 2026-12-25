# guardrails-for-ai

> **AI-first engineering guardrails** — designed for **AI coding agents** (Cursor, Claude Code, GitHub Copilot, etc.) to follow deterministic rules and prove their work, and for **humans** to inspect, review, and evolve the system over time.

Drop-in CLI, ESLint rules, verification harness scaffolds, reusable skills/workflows, and curated background rationale for **Tauri v2**, **Web (React / Vite)**, and **Electron** UI repos.

Powered by `@clack/prompts` (Node.js 18+) for the interactive setup UI, with `--yes` / flags mode for AI agents and CI. Inspired by Lauren Tan's (`@poteto`) 2026 public posts, `pstack`, and talks.

## Key Design

- **Short `AGENTS.md`, deep `.guardrails/BACKGROUND.md`**: Hard rules stay compact and scannable in `AGENTS.md` (with an Enforcement Matrix). The full rationale — **inverse pyramid trust model**, **verification skill design**, **why prose & adversarial reviews fail**, and **YouTube / `tibo.dog` case studies** — lives in `.guardrails/BACKGROUND.md` for AI agents to read on demand without bloating every turn's prompt.
- **Stack-aware**: Auto-detects `tauri` (`src-tauri/`), `electron`, or `web` (React/Vite/TS).
- **Multi-tool adapters**: Generates Cursor, Claude Code, and GitHub Copilot pointers + 6 reusable workflows (`no-prose`, `no-comments`, `create-verification-skill`, `shift-left`, `intent-compete`, `statechart`).
- **Safe & idempotent**: Never overwrites existing prose or user-edited managed files unless `--force` is passed.

## Install with AI (Copy-Paste Prompt)

Paste this prompt into Cursor, Claude Code, Copilot, or any coding agent opened in your target UI repo:

```text
Install guardrails-for-ai into this repository:
1. If not already available locally, clone https://github.com/li000592/guardrails-for-ai to a temp directory and run `npm install`.
2. Run `node <path-to-guardrails-for-ai>/bin/ui-guardrails.mjs init . --dry-run` first and show me the plan.
3. After confirming no unexpected overwrites, run `node <path-to-guardrails-for-ai>/bin/ui-guardrails.mjs init . --yes` (burn-in mode is enabled by default).
4. Run `node <path-to-guardrails-for-ai>/bin/ui-guardrails.mjs doctor .` and `check .` (or the repo's own `lint` command), and report the observed output as Evidence.
5. Fill in `docs/feature-map.md` with the repo's real dev command, routes, and core user flows.
```

## Usage

```bash
# Interactive setup wizard (like `create-vite` — asks dir, stack, AI tools, strict React)
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs

# Preview changes without writing
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs init . --dry-run

# Non-interactive install for AI agents / CI (auto-detects stack & defaults)
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs init . --yes

# Also ban useEffect in UI product code (excluding tests and hooks/use*.ts)
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs init . --strict-react

# Check installation health
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs doctor .

# Run ESLint guardrails + verify --doctor
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs check .

# Burn-in mode: record what guardrails caught / missed, then review
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs log . --event catch --target vp-lint --msg "caught unused var"
node /path/to/guardrails-for-ai/bin/ui-guardrails.mjs report .
```

## Installed Files

| Path | Purpose |
| --- | --- |
| `AGENTS.md` | Compact hard rules + Enforcement Matrix (merged via markers) |
| `.guardrails/BACKGROUND.md` | Inverse pyramid, verification skills, anti-prose rationale & case studies |
| `.guardrails/eslint-plugin-ui-guardrails.mjs` | ESLint rules (`no-explanatory-comments`, `no-suppression-comments`, `electron-boundary`, `no-product-use-effect`) |
| `eslint.config.guardrails.mjs` | Standalone flat ESLint config |
| `scripts/verify.mjs` | `--doctor` / `--launch` / `--evidence` / `--cleanup` scaffold |
| `docs/feature-map.md` | User-facing sitemap template for verification |
| `.cursor/`, `.claude/`, `.github/prompts/` | Tool adapters + 6 workflows |
| `.github/workflows/ui-guardrails.yml` | CI workflow running `guardrails:check` |

## How Humans & AI Evolve This System

Every change should leave stronger proof behind than before:

1. **Require proof before claiming done**: Every change runs the real artifact and records an `Evidence` block (`Command run`, `Observed result`, `Before/After or test output`). For UI changes, include real-user-path screenshots or traces.
2. **Shift left after every correction**: Whenever an agent repeats a mistake, move the prevention up the pyramid:
   - Level 1: **Architecture / types** (make the invalid state unrepresentable)
   - Level 2: **Lint / test** (error message names the root cause and replacement API)
   - Level 3: **Script / skill** (freeze deterministic verification steps into `scripts/verify.mjs`)
   - Level 4: **Rule prose** (last resort only)
3. **Prove every new check actually fails**: Run the new check against a real past defect (confirm FAIL) and after the fix (confirm PASS). An untested check proves nothing.
4. **Update the Enforcement Matrix** in `AGENTS.md` and prune rules once code/lint enforces them.

## Development

```bash
npm test
```

## License

MIT
