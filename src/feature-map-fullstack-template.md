# Feature Map (Fullstack)

> Combined UI and backend contract map for verification and agent shared vocabulary.
> Populate each section with real routes, ARIA selectors, API/MQTT/UCI contracts, and gotchas via the `create-verification-skill` workflow.

## Environment
- **UI dev command:** _(fill in, e.g. `pnpm dev` / `npm run dev`)_
- **UI base URL:** _(fill in, e.g. `http://127.0.0.1:5173`)_
- **Offline screenshot command:** _(fill in if embedded/offline, e.g. `verify.screenshotCmd` in `guard.config.mjs`)_
- **Backend build command:** _(fill in, e.g. `cmake -B build -DCMAKE_EXPORT_COMPILE_COMMANDS=ON && cmake --build build -j`)_
- **Backend test command:** _(fill in, e.g. `ctest --test-dir build --output-on-failure`)_
- **`compile_commands.json` path:** _(fill in, e.g. `build/compile_commands.json`)_
- **Product variants / targets:** _(fill in, e.g. board profiles, CMake options, or `platforms/` targets)_
- **Auth / seed state:** _(fill in)_
- **Parallel instances allowed?** _(yes / no — note shared ports or state)_

## Core User Flows

### 1. _Primary View (e.g. Overview / Dashboard)_
- **Sub-features:** _(...)_
- **How to get to it:** _(...)_
- **Driving it (stable selectors / ARIA):** _(...)_
- **Gotchas:** _(...)_

### 2. _Primary Action / Form_
- **Sub-features:** _(...)_
- **How to get to it:** _(...)_
- **Driving it (stable selectors / ARIA):** _(...)_
- **Gotchas:** _(...)_

### 3. _Settings / Auth_
- **Sub-features:** _(...)_
- **How to get to it:** _(...)_
- **Driving it (stable selectors / ARIA):** _(...)_
- **Gotchas:** _(...)_

## Backend Entry Points & Contracts
- **HTTP controllers / routes:** _(fill in, e.g. `/api/status`, controller files, auth filters)_
- **MQTT topics:** _(fill in, e.g. publish/subscribe topics, QoS, retained commands, payload schema source)_
- **UCI sections / config keys:** _(fill in, e.g. `/etc/config/<pkg>` sections and single-writer owner daemon)_

## Backend Runtime & Gotchas
- **Filters & middleware:** _(...)_
- **Event-loop / async boundaries:** _(...)_
- **Daemon ownership & lifecycle:** _(...)_

## Native / IPC / API Boundaries
- _List exposed HTTP/WebSocket/IPC/Tauri/Electron contracts and their shared schema source files._
