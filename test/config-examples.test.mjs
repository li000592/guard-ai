import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ESLint } from "eslint";
import {
  loadUserConfig,
  patchConfigBooleans,
  patchConfigLintLevel,
  readConfigSync,
  renderConfigSource,
} from "../src/config.mjs";
import { runCustomRules } from "../src/custom-rules.mjs";
import plugin from "../src/eslint-plugin.mjs";

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("renderConfigSource emits Drogon-style commented examples tailored to kind without hoisting or breaking lint", async () => {
  const dir = makeTemp("gai-cfg-examples-");
  try {
    const uiCfg = renderConfigSource({
      kind: "ui",
      stack: "react",
      tools: ["cursor"],
      burnIn: true,
      strictReact: false,
      explanatoryComments: false,
    });
    assert.match(uiCfg, /\/\/ Optional settings \(https:\/\/github\.com\/li000592\/guard-ai#configuration\):/);
    assert.match(uiCfg, /\/\/ customRules: \[/);
    assert.match(uiCfg, /\/\/   \{ id: "no-raw-sql"/);
    assert.match(uiCfg, /no-raw-sql/);
    assert.match(uiCfg, /ui-no-db/);
    assert.doesNotMatch(uiCfg, /no-raw-new/);
    assert.doesNotMatch(uiCfg, /core-no-hal/);

    const cppCfg = renderConfigSource({
      kind: "cpp",
      stack: "drogon",
      tools: ["antigravity"],
      burnIn: true,
      multiProduct: false,
    });
    assert.match(cppCfg, /no-raw-new/);
    assert.match(cppCfg, /core-no-hal/);
    assert.doesNotMatch(cppCfg, /no-raw-sql/);
    assert.doesNotMatch(cppCfg, /eslint-plugin-import/);
    assert.doesNotMatch(cppCfg, /\bdirs:/);
    assert.doesNotMatch(cppCfg, /\bplatforms\b/);

    const fullCfg = renderConfigSource({
      kind: "fullstack",
      stack: "react",
      tools: ["cursor"],
      burnIn: true,
    });
    assert.match(fullCfg, /no-raw-sql/);
    assert.match(fullCfg, /no-raw-new/);

    // readConfigSync must ignore commented-out keys completely
    fs.writeFileSync(path.join(dir, "guard.config.mjs"), uiCfg);
    const loaded = readConfigSync(dir).config;
    assert.equal(loaded.customRules, undefined);
    assert.equal(loaded.boundaries, undefined);
    assert.equal(loaded.lint, undefined);

    // Patching booleans and lint.level must still succeed cleanly
    const patchedBool = patchConfigBooleans(uiCfg, { burnIn: false });
    assert.equal(patchedBool.ok, true);
    assert.match(patchedBool.text, /burnIn: false,/);
    const patchedLevel = patchConfigLintLevel(patchedBool.text, "strict");
    assert.equal(patchedLevel.ok, true);
    assert.match(patchedLevel.text, /lint: \{ level: "strict" \},/);

    // Comment block must pass ui-guardrails/no-explanatory-comments cleanly
    const eslint = new ESLint({
      cwd: dir,
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ["**/*.mjs"],
          languageOptions: { ecmaVersion: "latest", sourceType: "module" },
          plugins: { "ui-guardrails": plugin },
          rules: { "ui-guardrails/no-explanatory-comments": "error" },
        },
      ],
    });
    const res = (await eslint.lintText(uiCfg, { filePath: path.join(dir, "guard.config.mjs") }))[0];
    assert.equal(res.errorCount, 0, JSON.stringify(res.messages));

    // When level is already set, do not emit a duplicate commented `lint:` key
    const strictUiCfg = renderConfigSource({
      kind: "ui",
      stack: "react",
      tools: ["cursor"],
      burnIn: true,
      level: "strict",
    });
    assert.doesNotMatch(strictUiCfg, /\/\/\s*lint:/);
    assert.doesNotMatch(uiCfg, /eslint-plugin-import/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("uncommenting generated guard.config.mjs examples enforces rules end-to-end for ui and cpp", async () => {
  const uncommentExamples = (text) =>
    text
      .split("\n")
      .map((line) => (line.startsWith("  // ") && !line.includes("Optional settings") ? "  " + line.slice(5) : line))
      .join("\n");

  const uiDir = makeTemp("gai-cfg-exec-ui-");
  const cppDir = makeTemp("gai-cfg-exec-cpp-");
  try {
    const uiCfgText = uncommentExamples(
      renderConfigSource({ kind: "ui", stack: "react", tools: ["cursor"], burnIn: true }),
    );
    fs.writeFileSync(path.join(uiDir, "guard.config.mjs"), uiCfgText);
    const { config: uiLoaded } = await loadUserConfig(uiDir);
    assert.equal(uiLoaded.lint?.rules?.["ui-guardrails/no-raw-timers"], "warn");

    fs.mkdirSync(path.join(uiDir, "src", "ui"), { recursive: true });
    fs.writeFileSync(path.join(uiDir, "src", "app.ts"), 'db.query("SELECT 1");\n');
    fs.writeFileSync(path.join(uiDir, "src", "ui", "View.ts"), 'import { db } from "../db/client";\nexport const v = db;\n');
    const uiBad = runCustomRules(uiDir, { customRules: uiLoaded.customRules, boundaries: uiLoaded.boundaries });
    assert.equal(uiBad.exitCode, 1);
    assert.deepEqual([...new Set(uiBad.findings.map((f) => f.ruleId))].sort(), ["no-raw-sql", "ui-no-db"]);

    fs.writeFileSync(path.join(uiDir, "src", "app.ts"), 'db.select("SELECT 1");\n');
    fs.writeFileSync(path.join(uiDir, "src", "ui", "View.ts"), "export const v = 1;\n");
    const uiGood = runCustomRules(uiDir, { customRules: uiLoaded.customRules, boundaries: uiLoaded.boundaries });
    assert.equal(uiGood.exitCode, 0, JSON.stringify(uiGood.findings));

    const cppCfgText = uncommentExamples(
      renderConfigSource({ kind: "cpp", stack: "drogon", tools: ["antigravity"], burnIn: true }),
    );
    fs.writeFileSync(path.join(cppDir, "guard.config.mjs"), cppCfgText);
    const { config: cppLoaded } = await loadUserConfig(cppDir);

    fs.mkdirSync(path.join(cppDir, "src", "core"), { recursive: true });
    fs.writeFileSync(path.join(cppDir, "src", "app.cpp"), "auto* p = new Foo();\n");
    fs.writeFileSync(path.join(cppDir, "src", "core", "logic.cpp"), '#include "hal/gpio.h"\n');
    const cppBad = runCustomRules(cppDir, { customRules: cppLoaded.customRules, boundaries: cppLoaded.boundaries });
    assert.equal(cppBad.exitCode, 1);
    assert.deepEqual([...new Set(cppBad.findings.map((f) => f.ruleId))].sort(), ["core-no-hal", "no-raw-new"]);

    fs.writeFileSync(path.join(cppDir, "src", "app.cpp"), "auto p = std::make_unique<Foo>();\n");
    fs.writeFileSync(path.join(cppDir, "src", "core", "logic.cpp"), '#include "core/math.h"\n');
    const cppGood = runCustomRules(cppDir, { customRules: cppLoaded.customRules, boundaries: cppLoaded.boundaries });
    assert.equal(cppGood.exitCode, 0, JSON.stringify(cppGood.findings));
  } finally {
    fs.rmSync(uiDir, { recursive: true, force: true });
    fs.rmSync(cppDir, { recursive: true, force: true });
  }
});
