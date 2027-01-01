import { resolveVerifyHarness } from "./verify-harness.mjs";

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
   - Suppression (eslint-disable, oxlint-disable, biome-ignore, @ts-ignore, @ts-expect-error, @ts-nocheck, NOLINT, # type: ignore, # noqa, #[allow(...)]) -> propose root fix removing suppression
   - External URL (upstream bug/spec) -> keep
2. Pick the highest viable level: Type/Data model -> Lint (naming the fix) -> Test -> Refactor.
3. Report how many comments are flagged by \`gai lint\` (or your repo's \`guardrails:lint\` script).

Output table: File:Line | Comment | Category | Action | Root cause.
Wait for approval before editing.

Source: https://x.com/poteto/status/2110758788525621282
`,
  },
  {
    id: "create-verification-skill",
    description: "Populate the configured verification harness and feature registry into a real runnable loop for this UI repo.",
    body: `Build a real local verification harness so future agents can launch, drive, and verify this UI app like a real user.

Use the harness already configured in \`guard.config.mjs\`:
- Verify command: \`{{VERIFY_RUN}}\`
- Feature registry: \`{{FEATURES_PATH}}\`
- Evidence directory: \`{{EVIDENCE_DIR}}\`

Write only to the configured harness paths above (\`{{VERIFY_RUN}}\`, \`{{FEATURES_PATH}}\`, and \`{{EVIDENCE_DIR}}\`).

1. Inspect the repo first (only ask what cannot be read from code):
   - Dev command, base URL/port, seed data, login flow, whether parallel instances are safe.
   - Driving tool: Playwright / CDP / HTTP (prefer stable ARIA/role/data selectors, never raw coordinates).
   - Evidence: screenshots, DOM state, API responses, logs, side effects.
2. Make the configured verify command support \`--list\` (or equivalent) and a feature argument when the harness is custom. Cleanup must stop ONLY the PID started by this run and NEVER delete evidence.
3. Fill \`{{FEATURES_PATH}}\` for 3–5 core user flows. Prefer structured fields (\`description\`, \`route\`, \`seed\`, \`expectedElements\`, \`expectedText\`, \`authState\`) when the registry is YAML.
4. Run the full loop yourself (launch -> doctor -> drive one feature -> save evidence -> cleanup) and confirm evidence remains after cleanup. Review \`screenshot.png\` and \`trace.json\` before \`git diff\`. An unexecuted harness is a draft.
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
3. Run TLC model checking (or wire \`verify.formalCmd\` in \`guard.config.mjs\` so \`gai doctor\` / \`gai check\` runs it); report shortest counterexample or checked bounds/assumptions.
4. Draw a user-facing Mermaid \`stateDiagram\`.
5. Prove the check catches bugs using a deliberately broken variant.
6. Stop and report before changing product code.

Source: https://x.com/poteto/status/2119521036660314339
`,
  },
  {
    id: "execute",
    description: "Implement a scoped change: delete replaced code first, validate untrusted input once at the boundary, then run only the checks that cover the diff.",
    body: `Implement the confirmed task without widening scope.

1. Scope: list files to change, layers/processes crossed, and explicit non-goals.
2. Implement:
   - Subtract before add: delete replaced compatibility layers, dead code, and duplicate checks.
   - Validate untrusted input once at the boundary (\`unknown\` -> typed). Keep internals typed; no \`any\` or unjustified \`as\`.
   - Put tests next to the module and assert observable behavior.
3. Verify with the smallest check set that covers this diff (see the scoped verification table in \`AGENTS.md\`). Record commands and artifact paths.
4. Handoff: do not \`git commit\` unless the user explicitly asked. List changed files and verification output.
`,
  },
  {
    id: "quality",
    description: "Independently accept or reject a change from git diff and recorded evidence, without trusting the author's summary.",
    body: `Independently verify the current diff. Trust evidence, not self-report.

1. Audit \`git diff --stat\` and the real files. Flag unrelated edits, leftover debug code, and tracked temp artifacts.
2. Check invariants file by file: boundary validation, hot-path sync I/O / extra allocations / extra subprocesses, and whether tests assert behavior.
3. Reuse \`execute\` evidence when inputs and environment are unchanged. Re-run only missing or stale checks. For UI, inspect screenshot and trace before the prose summary.
4. Verdict:
   - Accept: list local checks that passed. Mark unrun CI / pre-commit gates as pending.
   - Reject: each item needs \`file:line\`, the broken invariant, and the fix direction.

Do not invent speculative nits without command output.
`,
  },
  {
    id: "learn",
    description: "Distill session hook captures and burn-in telemetry into deterministic rules first, or concise capped bullets inside guard-ai:learned.",
    body: `Review recent mistakes and session captures without bloating \`AGENTS.md\`.

1. Run \`gai learn --json\` (or \`gai learn\`) to inspect failed runs, recurring rule hits, catches, overrides, and session captures from \`.guardrails/log.jsonl\`.
2. Classify each takeaway by the highest viable level:
   - Mechanically enforceable or seen >=2x -> propose a \`customRules\` / \`boundaries\` entry in \`guard.config.mjs\` or a unit test. Do NOT add prose.
   - Irreducible project judgment -> propose one concise line for \`gai learn --add "<rule>"\`.
3. Never edit inside \`<!-- ui-guardrails:start -->\` ... \`<!-- ui-guardrails:end -->\`. Use \`gai learn --add\` so updates stay isolated in \`<!-- guard-ai:learned:start -->\` ... \`<!-- guard-ai:learned:end -->\` (max 12 bullets).
4. If the learned block is full, promote or delete stale bullets before adding new ones.

Output table: Signal | Count | Level (Rule/Test | Learned Bullet | Drop) | Concrete change.
Wait for approval before modifying \`guard.config.mjs\` or \`AGENTS.md\`.
`,
  },
];

export const SKILL_IDS = SKILLS.map((skill) => skill.id);

export function renderSkills(cfg = {}) {
  const harness = resolveVerifyHarness(cfg);
  const featuresPath = harness.features ?? "the project's feature registry";
  return SKILLS.map((skill) => ({
    ...skill,
    description: skill.description,
    body: skill.body
      .replaceAll("{{VERIFY_RUN}}", harness.doctorHint)
      .replaceAll("{{FEATURES_PATH}}", featuresPath)
      .replaceAll("{{EVIDENCE_DIR}}", harness.evidenceDir),
  }));
}
