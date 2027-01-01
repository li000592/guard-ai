---
name: no-comments
description: "Audit code comments and replace useless or workaround comments with better names, types, APIs, tests, or lint rules."
---

Audit code comments in scope (<repo / directory / current diff>).

Read-only audit and plan first — do NOT edit files yet.

1. Classify each comment:
   - Explains what code does -> delete (rename/split if unclear)
   - Explains workaround/hack -> identify root cause and propose root fix
   - Constraint ("do not remove", "careful") -> propose lowest-cost type, runtime check, test, or lint
   - Suppression (eslint-disable, oxlint-disable, biome-ignore, @ts-ignore, @ts-expect-error, @ts-nocheck, NOLINT, # type: ignore, # noqa, #[allow(...)]) -> propose root fix removing suppression
   - External URL (upstream bug/spec) -> keep
2. Pick the highest viable level: Type/Data model -> Lint (naming the fix) -> Test -> Refactor.
3. Report how many comments are flagged by `gai lint` (or your repo's `guardrails:lint` script).

Output table: File:Line | Comment | Category | Action | Root cause.
Wait for approval before editing.

Source: https://x.com/poteto/status/2110758788525621282
