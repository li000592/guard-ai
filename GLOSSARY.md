# guard-ai

Unified AI engineering guardrails for keeping coding agents deterministic, self-verifying, and calibrated across repositories.

## Language

### Configuration & Installation

**Preset**:
A named or custom bundle of stack rules and boundaries composed via `extends` to configure a repository.
_Avoid_: Kind, template, profile

**Local-Only Install**:
An installation kept strictly in the developer's working tree via git exclude rules, without modifying tracked repo files or CI workflows.
_Avoid_: Local mode (when distinguishing from on-machine execution)

**Managed File**:
A scaffolded rule, workflow, or adapter file tracked by hash so upgrades refresh untouched defaults while preserving user edits.
_Avoid_: Generated file (when distinguishing from user-owned config or feature registries)

**Install Manifest**:
The record of installed **Managed File** hashes, CLI version, and fallback metadata used for safe upgrades and drift checks.
_Avoid_: Config, lockfile

### Verification & Enforcement

**Guardrail Check**:
The unified pass combining **Static Lint**, **Diff Integrity**, optional typechecking, doc-reference checks, and **Verification Harness** health into one pass/fail verdict.
_Avoid_: Verify (for the umbrella command), lint

**Static Lint**:
Rule-based analysis of source files and boundaries without running the target application or comparing git history.
_Avoid_: Check, verify

**Parity Gate**:
The pre-flight check confirming an alternate fast linter enforces every required rule at full severity before the primary linter may be skipped.
_Avoid_: Runner check, fast path

**Diff Integrity**:
A one-way comparison against a git base ref or staged index that blocks weakened tests, lowered coverage thresholds, bare suppressions, and weakened guardrail rules.
_Avoid_: Audit, lint

**Ratchet Baseline**:
A committed snapshot of existing legacy violations that lets new or increased findings fail while shrinking debt over time.
_Avoid_: Ignore list, baseline defaults (for `.clang-tidy` templates)

**Verification Harness**:
The runnable command, **Feature Registry**, and **Evidence** directory that exercise real user flows and prove UI or runtime behavior.
_Avoid_: Verify script, smoke test

### Calibration

**Burn-In Mode**:
The calibration setting that records local run outcomes and manual catches/false positives so teams promote high-signal rules and prune noisy ones.
_Avoid_: Telemetry (which implies remote upload), analytics
