---
name: statechart
description: "Model critical stateful UI/protocol flows (auth, reconnects, IPC/MQTT, optimistic updates) and verify invariants before editing code."
---

Before modifying stateful logic (<module>):

1. Extract all states, events, transitions, and variables from code (citing file + function).
2. Model in TLA+ outside the repo (or Mermaid stateDiagram if TLC is unavailable): write explicit INVARIANTs; do not weaken invariants to pass.
3. Run TLC model checking (or wire `verify.formalCmd` in `guard.config.mjs` so `gai doctor` / `gai check` runs it); report shortest counterexample or checked bounds/assumptions.
4. Draw a user-facing Mermaid `stateDiagram`.
5. Prove the check catches bugs using a deliberately broken variant.
6. Stop and report before changing product code.

Source: https://x.com/poteto/status/2119521036660314339
