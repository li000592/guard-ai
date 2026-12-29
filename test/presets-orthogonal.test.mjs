import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  collectUnknownKeyWarnings,
  loadUserConfig,
  resolveComposedConfig,
} from "../src/config.mjs";
import {
  PRESET_NAMES,
  LEGACY_KIND_ALIASES,
  cpp,
  drogon,
  electron,
  openwrt,
  react,
  resolvePreset,
  tauri,
  web,
} from "../src/presets.mjs";
import { resolveCapabilities, resolveKind } from "../src/detect.mjs";

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("orthogonal presets list includes base cpp, openwrt, drogon, and UI presets", () => {
  assert.deepEqual(PRESET_NAMES, [
    "react",
    "electron",
    "tauri",
    "web",
    "cpp",
    "drogon",
    "openwrt",
  ]);
  for (const name of PRESET_NAMES) {
    const resolved = resolvePreset(name);
    assert.ok(resolved && resolved.__preset === name, `expected preset ${name} to resolve`);
  }
  assert.equal(resolvePreset("nonexistent"), null);
});

test("extends: ['react', 'drogon'] composes cleanly without needing fullstack", () => {
  const raw = { extends: ["react", "drogon"] };
  const { config, sources } = resolveComposedConfig(raw);
  const warnings = collectUnknownKeyWarnings(raw);

  assert.deepEqual(warnings, []);
  assert.equal(config.stack, "drogon");
  assert.equal(config.kind, "fullstack");
  assert.equal(sources.kind, "extends:combined");

  const caps = resolveCapabilities({ stack: { kind: "web" } }, config);
  assert.deepEqual(caps, { js: true, cpp: true });
  assert.equal(resolveKind(caps, config), "fullstack");
});

test("cpp base preset works standalone and composed with drogon / openwrt", () => {
  const standalone = resolveComposedConfig({ extends: ["cpp"] });
  assert.equal(standalone.config.kind, "cpp");
  assert.equal(standalone.config.stack, undefined);
  assert.equal(standalone.sources.kind, "preset:cpp");
  assert.deepEqual(resolveCapabilities({}, standalone.config), { js: false, cpp: true });

  const withOptions = resolveComposedConfig({
    extends: [cpp({ multiProduct: true, openwrt: false })],
  });
  assert.equal(withOptions.config.kind, "cpp");
  assert.equal(withOptions.config.multiProduct, true);
  assert.equal(withOptions.config.openwrt, false);

  const withDrogon = resolveComposedConfig({
    extends: ["cpp", drogon({ multiProduct: true })],
  });
  assert.equal(withDrogon.config.kind, "cpp");
  assert.equal(withDrogon.config.stack, "drogon");
  assert.equal(withDrogon.config.multiProduct, true);

  const withOpenWrt = resolveComposedConfig({
    extends: [cpp(), openwrt()],
  });
  assert.equal(withOpenWrt.config.kind, "cpp");
  assert.equal(withOpenWrt.config.openwrt, true);

  const withOpenWrtString = resolveComposedConfig({
    extends: ["cpp", "openwrt"],
  });
  assert.equal(withOpenWrtString.config.kind, "cpp");
  assert.equal(withOpenWrtString.config.openwrt, true);
  assert.deepEqual(collectUnknownKeyWarnings({ extends: ["cpp", "openwrt"] }), []);
});

test("legacy ui / cpp / fullstack aliases still resolve cleanly without errors", () => {
  for (const alias of ["ui", "cpp", "fullstack"]) {
    assert.equal(typeof LEGACY_KIND_ALIASES[alias], "function");
    const raw = { extends: [alias] };
    const { config } = resolveComposedConfig(raw);
    assert.equal(config.kind, alias);
    assert.deepEqual(collectUnknownKeyWarnings(raw), []);
  }

  // Legacy explicit kind fields continue to work untouched
  const uiCfg = resolveComposedConfig({ kind: "ui", stack: "web" });
  assert.equal(uiCfg.config.kind, "ui");
  assert.equal(uiCfg.config.stack, "web");

  const cppCfg = resolveComposedConfig({ kind: "cpp", stack: "drogon" });
  assert.equal(cppCfg.config.kind, "cpp");
  assert.equal(cppCfg.config.stack, "drogon");

  const fullCfg = resolveComposedConfig({ kind: "fullstack", stack: "electron" });
  assert.equal(fullCfg.config.kind, "fullstack");
  assert.equal(fullCfg.config.stack, "electron");

  // Mixing legacy "ui" alias with electron() preserves stack: "electron"
  const mixed = resolveComposedConfig({ extends: ["ui", electron({ main: "src/main" })] });
  assert.equal(mixed.config.kind, "ui");
  assert.equal(mixed.config.stack, "electron");
  assert.deepEqual(mixed.config.electronLayout, { main: ["src/main"] });
});

test("unknown string preset emits a helpful warning and nested preset helpers still compose", () => {
  const warnings = collectUnknownKeyWarnings({ extends: ["react", "unknown-stack"] });
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].includes("unknown-stack"), warnings[0]);
  assert.ok(warnings[0].includes("react, electron, tauri, web, cpp, drogon, openwrt"), warnings[0]);

  const nested = resolveComposedConfig({
    extends: [[tauri(), react({ effects: "ban" })], web()],
  });
  assert.equal(nested.config.kind, "ui");
  assert.equal(nested.config.stack, "web");
  assert.equal(nested.config.strictReact, true);
});

test("loadUserConfig loads guard.config.mjs with string extends: ['react', 'drogon']", async () => {
  const dir = makeTemp("gai-orthogonal-");
  try {
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      'export default { extends: ["react", "drogon"], burnIn: false };\n',
    );
    const loaded = await loadUserConfig(dir);
    assert.equal(loaded.file, "guard.config.mjs");
    assert.equal(loaded.config.kind, "fullstack");
    assert.equal(loaded.config.stack, "drogon");
    assert.equal(loaded.config.burnIn, false);
    assert.deepEqual(loaded.warnings, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
