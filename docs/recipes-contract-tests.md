# Contract Test Recipes

Copy-pasteable `guard.config.mjs` recipes and minimal tests to keep shared API, IPC, and schema/type contracts single-source without adding runtime dependencies.

## 1. Lock generated types against hand edits (`customRules`)

Prevent agents from patching generated schema/OpenAPI/Protobuf output instead of changing the source schema:

```js
// guard.config.mjs
export default {
  customRules: [
    {
      id: "no-hand-edit-generated",
      files: ["src/generated/**/*.{ts,js}"],
      match: "MANUAL|TODO|HACK",
      message: "Do not hand-edit generated files. Update the source schema and re-run codegen.",
    },
  ],
};
```

## 2. Keep Electron IPC channels & schemas single-source (`customRules` + `boundaries`)

Pair built-in `ui-guardrails/no-raw-ipc-channel` / `ui-guardrails/electron-boundary` with a boundary ensuring renderer code never imports main handlers or raw transport internals:

```js
// guard.config.mjs
export default {
  electronLayout: {
    main: ["src/electron"],
    preload: ["src/electron/preload.ts"],
    renderer: ["src/renderer"],
    forbidTypeImports: true, // Dune rule: not even `import type` across processes
  },
  boundaries: [
    {
      id: "renderer-no-main-internals",
      from: "src/renderer/**",
      forbidImportFrom: ["src/electron/**", "node:*"],
      message: "Call typed window.api methods exposed via preload contextBridge.",
    },
  ],
};
```

## 3. Keep runtime validation (Zod) and generated types in sync (test)

Add a small unit test that fails immediately at compile or test time when a runtime schema drifts from its generated contract type:

```ts
// test/contract.test.ts
import { expectTypeOf, test } from "vitest"; // or `node:test` + tsc
import type { UserDto } from "../src/generated/api";
import { UserSchema } from "../src/schemas/user";
import type { z } from "zod";

test("UserSchema matches generated UserDto", () => {
  expectTypeOf<z.infer<typeof UserSchema>>().toEqualTypeOf<UserDto>();
});
```

## 4. Keep backend routes / MQTT topics / UCI keys aligned (`C++ / Fullstack`)

Use `verify.doctorCmd` or `verify.testCmd` to compare backend declarations against `docs/feature-map.md` (or an exported JSON schema), and guard shared layers with `boundaries`:

```js
// guard.config.mjs
export default {
  boundaries: [
    {
      id: "core-no-hal",
      from: "src/core/**",
      forbidImportFrom: ["src/hal/**", "hal/**"],
      message: "Core cannot include HAL headers; depend on an abstract interface.",
    },
  ],
};
```
