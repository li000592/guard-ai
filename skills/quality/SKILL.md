---
name: quality
description: "Independently accept or reject a change from git diff and recorded evidence, without trusting the author's summary."
---

Independently verify the current diff. Trust evidence, not self-report.

1. Audit `git diff --stat` and the real files. Flag unrelated edits, leftover debug code, and tracked temp artifacts.
2. Check invariants file by file: boundary validation, hot-path sync I/O / extra allocations / extra subprocesses, and whether tests assert behavior.
3. Reuse `execute` evidence when inputs and environment are unchanged. Re-run only missing or stale checks. For UI, inspect screenshot and trace before the prose summary.
4. Verdict:
   - Accept: list local checks that passed. Mark unrun CI / pre-commit gates as pending.
   - Reject: each item needs `file:line`, the broken invariant, and the fix direction.

Do not invent speculative nits without command output.
