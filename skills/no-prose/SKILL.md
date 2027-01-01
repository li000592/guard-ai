---
name: no-prose
description: "Audit unstructured agent-facing text (AGENTS.md, skills, docs) and replace enforceable prose with lint, types, and tests."
---

Audit all unstructured agent-facing text in this repo (AGENTS.md, CLAUDE.md, skills, cursor/copilot rules, design docs). Replace anything mechanically enforceable with types, lint rules, or tests.

Read-only audit and plan first — do NOT edit files yet.

1. Inventory every doc/rule/skill file with its byte size. Classify each requirement (not each whole file):
   - Restates code or types -> delete
   - Mechanically enforceable -> convert to lint/compiler/type/test, then delete prose
   - Irreducible judgment -> candidate to keep (must stay short)
2. Propose checks with: file path, what it checks, error message (naming the replacement), and how to prove it fails on a real violation and passes after fixing.
3. Do not delete security/runtime policy prose until the enforcing code exists and is verified.

Output table: File | Quote | Category | Action | Enforcing check.
Wait for approval before implementing.

Source: https://x.com/poteto/status/2128595523787431957
