# AI Engineering Background & Case Studies

> This file provides the **reasoning and real-world cases** behind the compact hard rules in `AGENTS.md`.
> Read it when a rule does not explicitly cover a situation, when designing a new lint/verification check, or when onboarding a new UI repo.
> **Do not paste this entire document into `AGENTS.md`** — keep `AGENTS.md` short and deterministic, and read this file on demand.
>
> Sources: Lauren Tan (`@poteto`) 2026 public posts, `pstack` skill source code, and YouTube talks/interviews.

---

## 1. The Inverse Pyramid Trust Model

Put the **most** effort at the top (deterministic code) and the **least** at the bottom (manual review):

| Level (Effort ↓) | What lives here | Why | Concrete example |
| --- | --- | --- | --- |
| **1. Codebase & Architecture** | Stronger types, invariants, explicit module boundaries, deleting bad APIs | Agents copy what already exists and take the shortest path. Make the easy path the right path. | Ban `useEffect` in product UI code (isolate subscriptions in `hooks/use*.ts`). Separate `electron/main` and `electron/renderer` with boundary lints so cross-imports fail immediately. |
| **2. Static & Automated Analysis** | Lint rules (whose error names the fix), tests, CI, formal verification (TLA+) | Deterministic and token-efficient ways to catch mistakes before anyone reviews. | `tibo.dog`: every time a defect appears, add a lint rule to prevent that class forever. Ban allocations in `*.hot.ts` files. |
| **3. Minimal Prose** | `AGENTS.md`, skills, verification instructions — only what cannot be mechanically enforced | Prose drifts and is ignored, so keep it minimal and point it at deterministic scripts. | A verification skill lives here, but its real value is teaching agents how to run deterministic CLI/Playwright scripts. |
| **4. Human Review** | Spot-checking PRs and inspecting verification artifacts (screenshots, traces, test diffs) | Manual review does not scale to dozens or hundreds of agent PRs per day. | Shift from reading every line to sampling PRs and inspecting runtime evidence. |

Core takeaway: **when in doubt, reach for determinism.**

---

## 2. How to Build a Good Verification Skill

Without runtime verification, the human becomes a **"meat proxy"** between the agent and DevTools (looking at flame graphs, screenshots, and console errors, then typing them back to the agent). A verification skill closes that loop.

### The 5 Essential Parts
1. **Reusable CLI / Driver script**: Freeze the deterministic parts (`--doctor`, `--launch`, `--evidence`, `--cleanup`, or the configured `verify.run` command) into a script so every agent reuses it instead of rewriting throwaway scripts. Do not create a parallel harness when `guard.config.mjs` already sets `verify.run`.
2. **Feature registry (`docs/feature-map.md` or configured `verify.features`, e.g. `features.yaml`)**: A user-facing sitemap ("materialized memory"). When a user says "that thing in the left sidebar", the agent doesn't guess. Records sub-features, how to reach them, stable selectors (ARIA/data attributes, never raw coordinates), and gotchas. YAML registries should stay machine-readable so a wrong field fails at runtime.
3. **Real runtime driving**: Drive the real app using Playwright / CDP / HTTP — never internal setters or test-only backdoors.
4. **Evidence standard**: Capture both the action and the resulting state **plus side effects** (written files, API responses, emitted messages). Cleanup must stop only the PID launched by the run and must **never delete evidence**.
5. **Self-proof before delivery**: An unexecuted verification script is a draft. Always run launch → doctor → drive one feature → save evidence → cleanup once before handing it off.

### Maintenance & Scope
- Feature maps drift quickly. Update them as features change.
- Exploratory UI fuzzing / property testing (e.g. Bombadil via `verify.fuzzCmd` and `node scripts/verify.mjs --fuzz`) complements scripted Playwright checks by exercising invariants (no blank screen, no console/page errors, state integrity) under random interaction.
- Formal verification (e.g. TLA+ / statecharts) complements runtime verification for stateful flows (auth, reconnects, IPC/MQTT protocols), but avoid over-formalizing early unstable features.

---

## 3. Why Pure Text Rules, Explanatory Comments, and Adversarial Reviews Fail

### Failure Modes of Prose & Comments
- **Not enforceable**: A comment saying `// do not use this` does not stop the next agent from calling it. A lint rule is better; deleting or unexporting the API is best.
- **Go stale & get ignored**: Agents read comments inconsistently, and stale comments actively mislead.
- **Escape hatch for workarounds**: Agents write a plausible comment to justify a quick hack (`setTimeout`, broad `try/catch`, special case) instead of fixing the root cause.
- **Viral copying**: Agents imitate existing patterns in the repo. One workaround comment explaining a timer spreads into ten more timers.
- **Over-generalizing in markdown**: Agents turn a single correction into a bloated rule file that lowers performance on unrelated tasks.
- **Only allow URL-linked comments**: Comments referencing an external specification, upstream bug, or immutable external quirk (`https://...`) carry verifiable provenance. Everything else belongs in names, types, tests, or lint rules.

### Why Adversarial Agent Reviews Are Usually a Waste of Tokens
Earlier approaches promoted multi-round adversarial code review between agents. In practice, Lauren Tan shifted away from it (Nov 2026):
- Reviewing abstract plans or PRs with zero goal context causes agents to invent theoretical risks, bikeshed nitpicks, and "overcook" the PR.
- Spending those same tokens on **empirical verification** (running the real app, failing→passing tests, before/after benchmarks) and **formal verification** (statechart / TLA+ on critical flows) produces much higher signal per token.

---

## 4. Real-World Case Studies (from Talks & Interviews)

### AI Engineer (2026-11-14) — *All Code Is Slop (Except Mine)*
- **Codebase as a garden**: At high PR volume (3 → ~300 PRs/day), dead code, workarounds, and anti-patterns multiply because agents copy what exists.
- **`useEffect` ban**: Subtle APIs generate slop. Banning `useEffect` in product code (allowing it only inside framework/hook wrappers) eliminated an entire category of review comments.
- **Directories as context**: Electron renderer files kept importing main-process modules, causing long tasks and broken isolation. Splitting into clear `main` / `preload` / `renderer` dirs with a dependency boundary lint eliminated the issue permanently.
- **Timer bandaids**: Agents used `setTimeout` / `requestAnimationFrame` / `requestIdleCallback` to paper over imperative-vs-declarative conflicts, triggering major GC spikes and justifying them with comments.
- **Lint error messages matter**: Write lint error messages that name the root cause **and** the exact replacement API/pattern to use.
- **Outcome**: With deterministic guardrails in place, team revert rate stayed around ~0.5% at ~11,000 PRs/month.

### Syntax Interview (2026-12-16) — *Quality AI Code*
- **`.hot.ts` filename convention (`tibo.dog`)**: Tick-loop hot-path code lives in `*.hot.ts` files. A lint rule bans allocations (`new`, object literals) in those files. Both the lint rule and the agent instantly read the performance constraint from the filename.
- **Codebase as memory**: Strong types modeling domain invariants enforce themselves on every compile — no need to re-read `AGENTS.md`.
- **Single-command truth**: The more types and lints a repo has, the faster an agent knows whether it succeeded with one command.

### `tibo.dog` (X, 2026-11-01)
- ~1,150 PRs in 4 days as a side project.
- Every bug or code smell triggered a new lint rule preventing that class of issue.
- TLA+ checked stateful game/cutscene flows.
- Comments banned by lint; clarity achieved via naming and tests.
- Deterministic simulation enabled exact input replay.

### Matt Pocock Livestream (2026-10-02)
- **"Meat proxy"**: Described sitting between the agent and Chrome DevTools reading flame graphs/heap snapshots manually — fixed by giving the agent a verification skill + CLI.
- **Factory QC sampling**: Instead of reading every PR, sample PRs daily. Ignore one-offs; whenever multiple agents repeat the same mistake or workaround, upgrade the **environment** (types, lint, architecture, scripts), not just the prompt.

### Latent Space (2026-12-04)
- **`/in-your-own-words`**: When models write good code by default, the real bottleneck shifts to **intent**. Restating `Goal`, `Root Problem`, `Scope & Non-goals`, and `Verification Plan` before editing catches misunderstandings cheaply.
- **Cross-family evaluation**: When running blind evals on skills or prose, use a different model family as judge to avoid self-preference bias.

---

## 5. Sources
- Inverse pyramid: https://x.com/poteto/status/2111133080526495985
- Verification skill & feature map: https://x.com/poteto/status/2082874054483255805
- No comments / audit: https://x.com/poteto/status/2110149626133438732 , https://x.com/poteto/status/2110758788525621282
- Shift left / `/correct`: https://x.com/poteto/status/2106542593656111276 , https://x.com/poteto/status/2134680206749352047
- No prose / unstructured text audit: https://x.com/poteto/status/2128595523787431957
- Against adversarial review: https://x.com/poteto/status/2117437607940681849
- TLA+ / statecharts: https://x.com/poteto/status/2119521036660314339 , https://x.com/poteto/status/2118416074601545968
- Exploratory UI fuzzing (Bombadil): https://github.com/antithesishq/bombadil
- AI Engineer talk: https://www.youtube.com/watch?v=O_zcc6Xl12g
- Syntax interview: https://www.youtube.com/watch?v=oUxt3qG3QvE
- Matt Pocock livestream: https://www.youtube.com/watch?v=MN9dGgmLyso
- Latent Space: https://www.youtube.com/watch?v=wyM8cSv85hk
- `pstack` skills: https://github.com/cursor/plugins/tree/main/pstack/skills
