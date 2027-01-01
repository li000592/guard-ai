---
name: shift-left
description: "After a correction: fix the defect and propose the highest-leverage check (architecture, types, lint, test) to prevent that class of mistake."
---

Shift left on the mistake: <describe defect or correction>.

1. Fix the defect itself.
2. Identify the class of defect across recent commits, reverts, comments, and rules.
3. Pick the highest viable prevention level:
   1) Architecture / single source of truth / delete bad API
   2) Type constraint or lint rule (error message names the fix)
   3) Behavioral test (must fail when behavior breaks)
   4) Rule prose (last resort only)
4. Prove every new check fails on a real past mistake and passes after fixing.
5. Update the Enforcement Matrix in `AGENTS.md`.

Present the plan first and wait for approval before adding new lint/test/script checks.

Source: https://x.com/poteto/status/2134680206749352047
