---
name: execute
description: "Implement a scoped change: delete replaced code first, validate untrusted input once at the boundary, then run only the checks that cover the diff."
---

Implement the confirmed task without widening scope.

1. Scope: list files to change, layers/processes crossed, and explicit non-goals.
2. Implement:
   - Subtract before add: delete replaced compatibility layers, dead code, and duplicate checks.
   - Validate untrusted input once at the boundary (`unknown` -> typed). Keep internals typed; no `any` or unjustified `as`.
   - Put tests next to the module and assert observable behavior.
3. Verify with the smallest check set that covers this diff (see the scoped verification table in `AGENTS.md`). Record commands and artifact paths.
4. Handoff: do not `git commit` unless the user explicitly asked. List changed files and verification output.
