---
name: learn
description: "Distill session hook captures and burn-in telemetry into deterministic rules first, or concise capped bullets inside guard-ai:learned."
---

Review recent mistakes and session captures without bloating `AGENTS.md`.

1. Run `gai learn --json` (or `gai learn`) to inspect failed runs, recurring rule hits, catches, overrides, and session captures from `.guardrails/log.jsonl`.
2. Classify each takeaway by the highest viable level:
   - Mechanically enforceable or seen >=2x -> propose a `customRules` / `boundaries` entry in `guard.config.mjs` or a unit test. Do NOT add prose.
   - Irreducible project judgment -> propose one concise line for `gai learn --add "<rule>"`.
3. Never edit inside `<!-- ui-guardrails:start -->` ... `<!-- ui-guardrails:end -->`. Use `gai learn --add` so updates stay isolated in `<!-- guard-ai:learned:start -->` ... `<!-- guard-ai:learned:end -->` (max 12 bullets).
4. If the learned block is full, promote or delete stale bullets before adding new ones.

Output table: Signal | Count | Level (Rule/Test | Learned Bullet | Drop) | Concrete change.
Wait for approval before modifying `guard.config.mjs` or `AGENTS.md`.
