---
name: create-verification-skill
description: "Populate the configured verification harness and feature registry into a real runnable loop for this UI repo."
---

Build a real local verification harness so future agents can launch, drive, and verify this UI app like a real user.

Use the harness already configured in `guard.config.mjs`:
- Verify command: `node scripts/verify.mjs --doctor`
- Feature registry: `docs/feature-map.md`
- Evidence directory: `.guardrails/evidence`

Write only to the configured harness paths above (`node scripts/verify.mjs --doctor`, `docs/feature-map.md`, and `.guardrails/evidence`).

1. Inspect the repo first (only ask what cannot be read from code):
   - Dev command, base URL/port, seed data, login flow, whether parallel instances are safe.
   - Driving tool: Playwright / CDP / HTTP (prefer stable ARIA/role/data selectors, never raw coordinates).
   - Evidence: screenshots, DOM state, API responses, logs, side effects.
2. Make the configured verify command support `--list` (or equivalent) and a feature argument when the harness is custom. Cleanup must stop ONLY the PID started by this run and NEVER delete evidence.
3. Fill `docs/feature-map.md` for 3–5 core user flows. Prefer structured fields (`description`, `route`, `seed`, `expectedElements`, `expectedText`, `authState`) when the registry is YAML.
4. Run the full loop yourself (launch -> doctor -> drive one feature -> save evidence -> cleanup) and confirm evidence remains after cleanup. Review `screenshot.png` and `trace.json` before `git diff`. An unexecuted harness is a draft.
