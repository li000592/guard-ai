export const SKILLS = [
  {
    id: "no-prose",
    description: "Audit unstructured agent-facing text (AGENTS.md, skills, docs) and replace enforceable prose with lint, types, and tests.",
    body: `Audit all unstructured agent-facing text in this repo (AGENTS.md, CLAUDE.md, skills, cursor/copilot rules, design docs). Replace anything mechanically enforceable with types, lint rules, or tests.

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
`,
  },
  {
    id: "no-comments",
    description: "Audit code comments and replace useless or workaround comments with better names, types, APIs, tests, or lint rules.",
    body: `Audit code comments in scope (<repo / directory / current diff>).

Read-only audit and plan first — do NOT edit files yet.

1. Classify each comment:
   - Explains what code does -> delete (rename/split if unclear)
   - Explains workaround/hack -> identify root cause and propose root fix
   - Constraint ("do not remove", "careful") -> propose lowest-cost type, runtime check, test, or lint
   - Suppression (eslint-disable, @ts-ignore, @ts-expect-error) -> propose root fix removing suppression
   - External URL (upstream bug/spec) -> keep
2. Pick the highest viable level: Type/Data model -> Lint (naming the fix) -> Test -> Refactor.
3. Report how many comments are flagged by \`guardrails:lint\`.

Output table: File:Line | Comment | Category | Action | Root cause.
Wait for approval before editing.

Source: https://x.com/poteto/status/2110758788525621282
`,
  },
  {
    id: "create-verification-skill",
    description: "Populate scripts/verify.mjs and docs/feature-map.md into a real runnable verification harness for this UI repo.",
    body: `Build a real local verification harness so future agents can launch, drive, and verify this UI app like a real user.

Extend the existing \`scripts/verify.mjs\` (--doctor / --launch / --evidence / --cleanup) and \`docs/feature-map.md\`.

1. Inspect the repo first (only ask what cannot be read from code):
   - Dev command, base URL/port, seed data, login flow, whether parallel instances are safe.
   - Driving tool: Playwright / CDP / HTTP (prefer stable ARIA/role/data selectors, never raw coordinates).
   - Evidence: screenshots, DOM state, API responses, logs, side effects.
2. Fill in \`scripts/verify.mjs\` so cleanup stops ONLY the PID started by this run and NEVER deletes evidence.
3. Fill in \`docs/feature-map.md\` for 3–5 core user flows: Sub-features, How to get to it, Driving it, Gotchas.
4. Run the full loop yourself (launch -> doctor -> drive one feature -> save evidence -> cleanup) and confirm evidence remains after cleanup. An unexecuted harness is a draft.

Source: https://github.com/cursor/plugins/blob/main/pstack/skills/create-verification-skill/SKILL.md
`,
  },
  {
    id: "shift-left",
    description: "After a correction: fix the defect and propose the highest-leverage check (architecture, types, lint, test) to prevent that class of mistake.",
    body: `Shift left on the mistake: <describe defect or correction>.

1. Fix the defect itself.
2. Identify the class of defect across recent commits, reverts, comments, and rules.
3. Pick the highest viable prevention level:
   1) Architecture / single source of truth / delete bad API
   2) Type constraint or lint rule (error message names the fix)
   3) Behavioral test (must fail when behavior breaks)
   4) Rule prose (last resort only)
4. Prove every new check fails on a real past mistake and passes after fixing.
5. Update the Enforcement Matrix in \`AGENTS.md\`.

Present the plan first and wait for approval before adding new lint/test/script checks.

Source: https://x.com/poteto/status/2134680206749352047
`,
  },
  {
    id: "intent-compete",
    description: "Align intent first (4 lines + stop), then compare 2–3 minimal runnable prototypes when design forks exist.",
    body: `<task description>

Step 1 (read-only): restate Goal, Root Problem, Scope & Non-goals, and Verification Plan. Stop and wait for confirmation.

Step 2 (after confirmation, if design forks exist):
- Build 2–3 minimal competing prototypes outside main source.
- Define 3–6 scoring criteria beforehand.
- Run each prototype against the same criteria and record evidence.
- Recommend one (optionally grafting the best ideas from the others).

Step 3: deliver final implementation with Evidence per \`AGENTS.md\`.

Source: https://x.com/poteto/status/2104744961904394699
`,
  },
  {
    id: "statechart",
    description: "Model critical stateful UI/protocol flows (auth, reconnects, IPC/MQTT, optimistic updates) and verify invariants before editing code.",
    body: `Before modifying stateful logic (<module>):

1. Extract all states, events, transitions, and variables from code (citing file + function).
2. Model in TLA+ outside the repo (or Mermaid stateDiagram if TLC is unavailable): write explicit INVARIANTs; do not weaken invariants to pass.
3. Run TLC model checking; report shortest counterexample or checked bounds/assumptions.
4. Draw a user-facing Mermaid \`stateDiagram\`.
5. Prove the check catches bugs using a deliberately broken variant.
6. Stop and report before changing product code.

Source: https://x.com/poteto/status/2119521036660314339
`,
  },
];
