# Feature Map (C++ / Drogon / OpenWrt)

> Backend contract and runtime guide for verification and agent shared vocabulary.
> Populate each section with real routes, topics, UCI keys, and gotchas via the `create-verification-skill` workflow.

## Environment
- **Build command:** _(fill in, e.g. `cmake -B build -DCMAKE_EXPORT_COMPILE_COMMANDS=ON && cmake --build build -j`)_
- **Test command:** _(fill in, e.g. `ctest --test-dir build --output-on-failure`)_
- **`compile_commands.json` path:** _(fill in, e.g. `build/compile_commands.json`)_
- **Product variants / targets:** _(fill in, e.g. board profiles, CMake options, or `platforms/` targets)_

## Entry Points & Contracts
- **HTTP controllers / routes:** _(fill in, e.g. `/api/status`, controller files, auth filters)_
- **MQTT topics:** _(fill in, e.g. publish/subscribe topics, QoS, retained commands, payload schema source)_
- **UCI sections / config keys:** _(fill in, e.g. `/etc/config/<pkg>` sections and single-writer owner daemon)_

## Core Flows & Gotchas

### 1. _Filters & Middleware_
- **Active filters:** _(...)_
- **Execution order / auth checks:** _(...)_
- **Gotchas:** _(...)_

### 2. _Event-Loop & Async Boundaries_
- **Non-blocking invariants:** _(...)_
- **DB / HTTP / timer async patterns:** _(...)_
- **Gotchas:** _(...)_

### 3. _Daemon Ownership & Lifecycle_
- **Service / process owner:** _(...)_
- **Reload / signal / shutdown behavior:** _(...)_
- **Gotchas:** _(...)_
