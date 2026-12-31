import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ESLint } from "eslint";
import plugin from "../src/eslint-plugin.mjs";
import { buildEslintConfigObject } from "../src/eslint-config.mjs";
import { createOxlintConfig } from "../src/oxlint.mjs";
import { buildGuardrailsRules } from "../src/rules-preset.mjs";
import {
  buildBaselineMapFromDiagnostics,
  normalizeEslintResults,
  normalizeOxlintReport,
  normalizeRuleId,
  normalizeSeverity,
} from "../src/diagnostics.mjs";
import {
  evaluateOxlintConfig,
  scanJsTsSurface,
  tryRunOxlintGuardrails,
} from "../src/oxlint-gate.mjs";
import { runBaseline, runLint } from "../src/doctor.mjs";
import { runInit } from "../src/init.mjs";

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function findRealOxlintBin() {
  if (process.env.OXLINT_BIN && fs.existsSync(process.env.OXLINT_BIN)) return process.env.OXLINT_BIN;
  const local = path.resolve(process.cwd(), "node_modules", ".bin", "oxlint");
  if (fs.existsSync(local)) return local;
  return null;
}

test("ui-guardrails/no-implied-eval catches string timers, execScript, and Function constructors without false positives", () => {
  const rule = plugin.rules["no-implied-eval"];
  const runAst = (nodes) => {
    const reports = [];
    const visitor = rule.create({ report: (r) => reports.push(r) });
    for (const [kind, node] of nodes) {
      visitor[kind]?.(node);
    }
    return reports;
  };

  const strLit = (value) => ({ type: "Literal", value });
  const ident = (name) => ({ type: "Identifier", name });
  const member = (obj, prop) => ({ type: "MemberExpression", computed: false, object: obj, property: ident(prop) });

  const bad = runAst([
    ["CallExpression", { callee: ident("setTimeout"), arguments: [strLit("alert(1)"), { type: "Literal", value: 10 }] }],
    ["CallExpression", { callee: member(ident("window"), "setInterval"), arguments: [{ type: "TemplateLiteral" }, { type: "Literal", value: 10 }] }],
    ["CallExpression", { callee: member(ident("globalThis"), "execScript"), arguments: [{ type: "BinaryExpression", operator: "+", left: strLit("a("), right: ident("x") }] }],
    ["NewExpression", { callee: ident("Function"), arguments: [strLit("return 1")] }],
    ["CallExpression", { callee: ident("Function"), arguments: [strLit("return 1")] }],
    ["NewExpression", { callee: member(ident("window"), "Function"), arguments: [strLit("return 1")] }],
  ]);
  assert.equal(bad.length, 6, JSON.stringify(bad));
  assert.equal(bad[0].messageId, "impliedEval");
  assert.equal(bad[1].messageId, "impliedEval");
  assert.equal(bad[2].messageId, "impliedEval");
  assert.equal(bad[3].messageId, "newFunc");
  assert.equal(bad[4].messageId, "newFunc");
  assert.equal(bad[5].messageId, "newFunc");

  const good = runAst([
    ["CallExpression", { callee: ident("setTimeout"), arguments: [{ type: "ArrowFunctionExpression" }, { type: "Literal", value: 10 }] }],
    ["CallExpression", { callee: ident("setInterval"), arguments: [ident("tick"), { type: "Literal", value: 10 }] }],
    ["CallExpression", { callee: member(ident("this"), "setTimeout"), arguments: [strLit("not global"), { type: "Literal", value: 10 }] }],
  ]);
  assert.equal(good.length, 0, JSON.stringify(good));
});

test("diagnostics normalization aligns ESLint and Oxlint rule IDs, severities, subdir paths, and empty labels", () => {
  assert.equal(normalizeRuleId("ui-guardrails(ui-layer-boundary)"), "ui-guardrails/ui-layer-boundary");
  assert.equal(normalizeRuleId("eslint(no-eval)"), "no-eval");
  assert.equal(normalizeRuleId("ui-guardrails/no-danger"), "ui-guardrails/no-danger");
  assert.equal(normalizeSeverity("deny"), "error");
  assert.equal(normalizeSeverity(2), "error");
  assert.equal(normalizeSeverity("warn"), "warn");

  const root = "/repo";
  const ox = normalizeOxlintReport(
    root,
    {
      number_of_files: 2,
      diagnostics: [
        {
          code: "ui-guardrails(no-suppression-comments)",
          severity: "error",
          filename: "pages/Home.tsx",
          labels: [],
          message: "no suppression",
        },
        {
          code: "eslint(no-eval)",
          severity: "error",
          filename: "pages/Home.tsx",
          labels: [{ span: { line: 4, column: 3 } }],
          message: "no eval",
        },
      ],
    },
    "/repo/src",
  );
  assert.equal(ox.numberOfFiles, 2);
  assert.equal(ox.diagnostics[0].ruleId, "ui-guardrails/no-suppression-comments");
  assert.equal(ox.diagnostics[0].file, "src/pages/Home.tsx");
  assert.equal(ox.diagnostics[0].line, null);
  assert.equal(ox.diagnostics[1].ruleId, "no-eval");
  assert.equal(ox.diagnostics[1].line, 4);

  const map = buildBaselineMapFromDiagnostics(ox.diagnostics);
  assert.deepEqual(map, {
    version: 1,
    total: 2,
    files: {
      "src/pages/Home.tsx": {
        "no-eval": 1,
        "ui-guardrails/no-suppression-comments": 1,
      },
    },
  });
});

test("createOxlintConfig parameterizes dynamic layouts and evaluateOxlintConfig blocks downgrades, weakened options, overrides, and Vue/Svelte files", () => {
  const layout = { main: ["electron/main"], preload: ["electron/preload"], renderer: ["app/ui"] };
  const preset = createOxlintConfig({
    stack: "electron",
    layout,
    strictReact: true,
    strict: true,
    allowUseEffect: ["app/ui/legacy/"],
  });
  assert.deepEqual(preset.jsPlugins, ["guard-ai/eslint-plugin"]);
  assert.deepEqual(preset.rules["ui-guardrails/electron-boundary"], ["error", layout]);
  assert.deepEqual(preset.rules["ui-guardrails/no-product-use-effect"], [
    "error",
    { ...layout, allow: ["app/ui/legacy/"] },
  ]);
  assert.equal(preset.rules["ui-guardrails/no-implied-eval"], "error");
  assert.equal(preset.rules["no-implied-eval"], undefined);

  const required = buildGuardrailsRules({
    stackKind: "electron",
    dirs: layout,
    strictReact: true,
    strict: true,
  });

  const makePrinted = (mutator = () => {}) => {
    const rules = {};
    for (const [k, v] of Object.entries(required)) {
      rules[k] = Array.isArray(v) ? ["deny", ...v.slice(1)] : "deny";
    }
    const cfg = {
      jsPlugins: ["guard-ai/eslint-plugin"],
      rules,
      overrides: [],
    };
    mutator(cfg);
    return cfg;
  };

  assert.equal(evaluateOxlintConfig(makePrinted(), required, { hasUnsupportedParserFiles: false }).ok, true);

  const objPlugin = makePrinted((c) => {
    c.jsPlugins = [{ name: "ui-guardrails", specifier: "/repo/node_modules/guard-ai/src/eslint-plugin.mjs" }];
  });
  assert.equal(evaluateOxlintConfig(objPlugin, required).ok, true);

  assert.equal(
    evaluateOxlintConfig(makePrinted((c) => { c.jsPlugins = []; }), required).ok,
    false,
  );
  assert.equal(
    evaluateOxlintConfig(makePrinted((c) => { c.rules["ui-guardrails/no-danger"] = "warn"; }), required).ok,
    false,
  );
  assert.equal(
    evaluateOxlintConfig(makePrinted((c) => { delete c.rules["ui-guardrails/no-implied-eval"]; }), required).ok,
    false,
  );
  assert.equal(
    evaluateOxlintConfig(makePrinted((c) => { c.rules["no-empty"] = ["deny", { allowEmptyCatch: true }]; }), required).ok,
    false,
  );
  assert.equal(
    evaluateOxlintConfig(
      makePrinted((c) => { c.rules["ui-guardrails/no-product-use-effect"] = ["deny", { ...layout, allow: ["app/ui/"] }]; }),
      required,
    ).ok,
    false,
  );
  assert.equal(
    evaluateOxlintConfig(
      makePrinted((c) => {
        c.overrides = [{ files: ["**/*.tsx"], rules: { "ui-guardrails/ui-layer-boundary": "off" } }];
      }),
      required,
    ).ok,
    false,
  );
  assert.equal(
    evaluateOxlintConfig(makePrinted(), required, { hasUnsupportedParserFiles: true, unsupportedSample: "src/App.vue" }).ok,
    false,
  );
});

test("scanJsTsSurface detects Vue/Svelte files and runLint falls back to ESLint when oxlint skips 0 files or downgrades rules", async () => {
  const dir = makeTemp("ui-g-oxgate-");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "App.tsx"), "export const App = () => null;\n");
  fs.writeFileSync(path.join(dir, "src", "Widget.vue"), "<template><div/></template>\n");
  const surface = scanJsTsSurface(dir);
  assert.equal(surface.hasJsTsSources, true);
  assert.equal(surface.hasUnsupportedParserFiles, true);
  assert.equal(surface.unsupportedSample, "src/Widget.vue");

  const runDir = makeTemp("ui-g-ox-fallback-");
  fs.mkdirSync(path.join(runDir, "src"), { recursive: true });
  fs.mkdirSync(path.join(runDir, "node_modules", ".bin"), { recursive: true });
  fs.writeFileSync(path.join(runDir, "package.json"), JSON.stringify({ name: "ox-demo", devDependencies: { oxlint: "1.100.0" } }));
  runInit(runDir, { dryRun: false, stack: "web" });
  fs.writeFileSync(path.join(runDir, "src", "bad.ts"), "setTimeout(\"x\", 10);\n");

  const initRes = runInit(runDir, { dryRun: true, stack: "web" });
  assert.ok(initRes.text.includes("guard-ai/oxlint"), initRes.text);

  const required = buildGuardrailsRules({ stackKind: "web", dirs: { renderer: ["src"] } });
  const printedRules = Object.fromEntries(
    Object.entries(required).map(([k, v]) => [k, Array.isArray(v) ? ["deny", ...v.slice(1)] : "deny"]),
  );
  const mockOx = path.join(runDir, "node_modules", ".bin", "oxlint");
  fs.writeFileSync(
    mockOx,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes("--print-config")) {
  console.log(JSON.stringify({ jsPlugins: ["guard-ai/eslint-plugin"], rules: ${JSON.stringify(printedRules)}, overrides: [] }));
  process.exit(0);
}
if (process.env.MOCK_OX_ZERO === "1") {
  console.log(JSON.stringify({ number_of_files: 0, diagnostics: [] }));
  process.exit(0);
}
console.log(JSON.stringify({
  number_of_files: 1,
  diagnostics: [{
    code: "ui-guardrails(no-implied-eval)",
    severity: "error",
    filename: "src/bad.ts",
    labels: [{ span: { line: 1, column: 1 } }],
    message: "implied eval"
  }]
}));
process.exit(1);
`,
  );
  fs.chmodSync(mockOx, 0o755);
  if (process.platform === "win32") {
    fs.writeFileSync(path.join(runDir, "node_modules", ".bin", "oxlint.cmd"), '@node "%~dp0oxlint" %*\r\n');
  }

  const prevZero = process.env.MOCK_OX_ZERO;
  try {
    process.env.MOCK_OX_ZERO = "0";
    const oxLint = await runLint(runDir);
    assert.equal(oxLint.exitCode, 1, oxLint.text);
    assert.ok(oxLint.text.includes("FAIL  guardrails oxlint"), oxLint.text);
    assert.ok(!oxLint.text.includes("guardrails eslint"), oxLint.text);
    assert.ok(oxLint.rules.some((r) => r.ruleId === "ui-guardrails/no-implied-eval"), JSON.stringify(oxLint.rules));

    const baseRes = await runBaseline(runDir, { strict: false });
    assert.equal(baseRes.baseline.total, 1, JSON.stringify(baseRes.baseline));
    const ratchetPass = await runLint(runDir);
    assert.equal(ratchetPass.exitCode, 0, ratchetPass.text);
    assert.ok(ratchetPass.text.includes("PASS  guardrails oxlint ratchet"), ratchetPass.text);

    fs.rmSync(path.join(runDir, ".guardrails", "baseline.json"), { force: true });
    process.env.MOCK_OX_ZERO = "1";
    const zeroCheck = tryRunOxlintGuardrails(runDir, required);
    assert.equal(zeroCheck.used, false);
    assert.ok(zeroCheck.reasons[0].includes("0 files"), JSON.stringify(zeroCheck.reasons));
    const fallbackLint = await runLint(runDir);
    assert.equal(fallbackLint.exitCode, 1, fallbackLint.text);
    assert.ok(fallbackLint.text.includes("falling back to eslint"), fallbackLint.text);
    assert.ok(fallbackLint.text.includes("guardrails eslint"), fallbackLint.text);
    assert.ok(fallbackLint.text.includes("ui-guardrails/no-implied-eval"), fallbackLint.text);
  } finally {
    if (prevZero === undefined) delete process.env.MOCK_OX_ZERO;
    else process.env.MOCK_OX_ZERO = prevZero;
  }
});

test("dual-engine parity: ESLint and real Oxlint emit identical normalized { ruleId, severity, file, line } sets", async (t) => {
  const oxBin = findRealOxlintBin();
  if (!oxBin) {
    t.skip("set OXLINT_BIN=/path/to/oxlint to execute real dual-engine parity test");
    return;
  }

  const dir = makeTemp("ui-g-parity-");
  fs.mkdirSync(path.join(dir, "src", "components", "ui"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src", "pages"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src", "renderer"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src", "main"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src", "preload"), { recursive: true });

  fs.writeFileSync(
    path.join(dir, "src", "components", "ui", "Button.tsx"),
    [
      "// workaround hack",
      "// oxlint-disable-next-line no-eval",
      'import { useStore } from "../../store/useStore";',
      "export function Button({ items }: { items: any[] }) {",
      '  return <div dangerouslySetInnerHTML={{ __html: "x" }}>{items.map((x, i) => <span key={i}>{useStore ? x : null}</span>)}</div>;',
      "}",
    ].join("\n") + "\n",
  );
  fs.writeFileSync(
    path.join(dir, "src", "pages", "Home.tsx"),
    [
      'import { useEffect } from "react";',
      "export function Home() {",
      "  useEffect(() => {}, []);",
      "  return null;",
      "}",
    ].join("\n") + "\n",
  );
  fs.writeFileSync(
    path.join(dir, "src", "renderer", "All.tsx"),
    [
      'import { ipcRenderer } from "electron";',
      'import { execSync } from "node:child_process";',
      "export function Bad(x: unknown, maybe: string | null) {",
      '  try { eval("1"); } catch {}',
      '  setTimeout("alert(1)", 10);',
      '  const fn = new Function("return 1");',
      "  const a = x as unknown as number;",
      "  const b = maybe!;",
      "  const r = Math.random();",
      '  const j = JSON.parse("{}");',
      '  localStorage.setItem("k", "v");',
      '  fetch("/api");',
      "  const d = new Date();",
      '  execSync("ls");',
      '  return ipcRenderer.sendSync("x") + String(fn) + a + b + r + j + d;',
      "}",
    ].join("\n") + "\n",
  );
  fs.writeFileSync(
    path.join(dir, "src", "pages", "Clean.tsx"),
    [
      "/** @type {import(\"guard-ai\").GuardConfig} */",
      "// https://example.com/spec",
      "export function Clean({ items }: { items: Array<{ id: string; label: string }> }) {",
      "  return <ul>{items.map((item) => <li key={item.id}>{item.label}</li>)}</ul>;",
      "}",
    ].join("\n") + "\n",
  );

  const info = {
    stack: { kind: "electron" },
    dirs: { main: ["src/main"], preload: ["src/preload"], renderer: ["src/renderer"] },
  };
  const eslintCfg = buildEslintConfigObject(info, true, plugin, true, true);
  const eslint = new ESLint({
    cwd: dir,
    overrideConfigFile: true,
    overrideConfig: [{ ignores: eslintCfg.ignores }, eslintCfg],
  });
  const eslintRaw = await eslint.lintFiles(["src"]);
  const eslintSet = normalizeEslintResults(dir, eslintRaw)
    .map((d) => `${d.severity}|${d.ruleId}|${d.file}|${d.line}`)
    .sort();

  const oxPreset = createOxlintConfig({
    stack: "electron",
    layout: info.dirs,
    strictReact: true,
    strict: true,
    explanatoryComments: true,
  });
  const pluginAbs = path.resolve(process.cwd(), "src", "eslint-plugin.mjs");
  oxPreset.jsPlugins = [pluginAbs];
  fs.writeFileSync(path.join(dir, ".oxlintrc.json"), JSON.stringify(oxPreset, null, 2));

  const oxRun = spawnSync(oxBin, ["--format=json", "src"], {
    cwd: dir,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    shell: process.platform === "win32" && /\.(?:cmd|bat)$/i.test(oxBin),
  });
  const oxParsed = JSON.parse(oxRun.stdout);
  const oxNorm = normalizeOxlintReport(dir, oxParsed, dir);
  const oxSet = oxNorm.diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => `${d.severity}|${d.ruleId}|${d.file}|${d.line}`)
    .sort();

  assert.ok(eslintSet.length >= 16, `expected >=16 violations, got ${eslintSet.length}`);
  assert.deepEqual(oxSet, eslintSet);
});
