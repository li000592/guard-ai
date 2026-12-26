import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detect } from "../src/detect.mjs";
import {
  analyzeDiffIntegrity,
  defineConfig,
  extractAddedDepsFromDiff,
  loadUserConfig,
  verifyNpmPackages,
} from "../src/index.mjs";
import { parseTools, runInit } from "../src/init.mjs";
import { findStaleDocPaths, hasRealEvidence, isFeatureMapPlaceholder, runBaseline, runCheck, runDoctor, runLint } from "../src/doctor.mjs";
import plugin from "../src/eslint-plugin.mjs";
import { appendAutoLog, appendLog, formatReport, isBurnInEnabled, readLogs, setBurnIn } from "../src/telemetry.mjs";
import { createStyler, formatBanner, formatStatusOutput } from "../src/ui.mjs";

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("detects Tauri, Web, and Electron stacks", () => {
  const tauriDir = makeTemp("ui-g-tauri-");
  fs.mkdirSync(path.join(tauriDir, "src-tauri"), { recursive: true });
  fs.mkdirSync(path.join(tauriDir, "src"), { recursive: true });
  fs.writeFileSync(path.join(tauriDir, "src-tauri", "tauri.conf.json"), "{}");
  fs.writeFileSync(path.join(tauriDir, "src", "App.tsx"), "export function App() { return null; }\n");
  fs.writeFileSync(path.join(tauriDir, "package.json"), JSON.stringify({ dependencies: { react: "19.0.0" } }));
  assert.equal(detect(tauriDir).stack.kind, "tauri");

  const webDir = makeTemp("ui-g-web-");
  fs.writeFileSync(path.join(webDir, "package.json"), JSON.stringify({ dependencies: { react: "19.0.0", vite: "8.0.0" } }));
  assert.equal(detect(webDir).stack.kind, "web");

  const elecDir = makeTemp("ui-g-elec-");
  fs.writeFileSync(path.join(elecDir, "package.json"), JSON.stringify({ devDependencies: { electron: "35.0.0" } }));
  assert.equal(detect(elecDir).stack.kind, "electron");
});

test("init is idempotent and doctor passes", () => {
  const dir = makeTemp("ui-g-init-");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "main.tsx"), "export const x = 1;\n");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "demo", scripts: { dev: "vite" }, devDependencies: { "guard-ai": "0.2.0" } }, null, 2));
  fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");

  runInit(dir, { dryRun: false, strictReact: true, force: false, tools: parseTools("antigravity,cursor,claude,copilot"), stack: "tauri" });
  assert.equal(runDoctor(dir).exitCode, 0);
  assert.ok(fs.existsSync(path.join(dir, ".guardrails", "BACKGROUND.md")));
  assert.ok(fs.existsSync(path.join(dir, ".agents", "skills", "shift-left", "SKILL.md")));
  const agents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
  assert.ok(agents.includes("no-product-use-effect"));
  assert.ok(agents.includes("./node_modules/.bin/gai doctor"));
  assert.ok(!agents.includes("npx guard-ai"));

  const second = runInit(dir, { dryRun: false, strictReact: true, force: false, tools: parseTools("antigravity,cursor,claude,copilot"), stack: "tauri" });
  const changed = second.plan.plans.filter((p) => ["create", "overwrite", "merge"].includes(p.action));
  assert.equal(changed.length, 0);
});

test("no-explanatory-comments flags plain comments and allows URL citations", () => {
  const reports = [];
  const rule = plugin.rules["no-explanatory-comments"];
  const visitor = rule.create({
    sourceCode: {
      getAllComments: () => [
        { type: "Line", value: " explain what this does", loc: { start: { line: 1 } } },
        { type: "Line", value: " workaround: https://example.com/issue/1", loc: { start: { line: 2 } } },
        { type: "Line", value: " prettier-ignore", loc: { start: { line: 3 } } },
        { type: "Line", value: "/ <reference types=\"vite/client\" />", loc: { start: { line: 4 } } },
        { type: "Block", value: "* @type {import(\"guard-ai\").GuardConfig} ", loc: { start: { line: 5 } } },
      ],
    },
    report: (r) => reports.push(r),
  });
  visitor.Program();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].loc.start.line, 1);
});

test("no-suppression-comments flags bare disable and allows https URL", () => {
  const reports = [];
  const rule = plugin.rules["no-suppression-comments"];
  const visitor = rule.create({
    sourceCode: {
      getAllComments: () => [
        { type: "Line", value: " eslint-disable-next-line no-console", loc: { start: { line: 1 } } },
        { type: "Line", value: " @ts-expect-error https://example.com/issue/2", loc: { start: { line: 2 } } },
      ],
    },
    report: (r) => reports.push(r),
  });
  visitor.Program();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].loc.start.line, 1);
});

test("burn-in telemetry logs events, respects on/off switch, and summarizes report", () => {
  const dir = makeTemp("ui-g-log-");
  assert.equal(isBurnInEnabled(dir), true);
  appendAutoLog(dir, { cmd: "check", exitCode: 0, durationMs: 12 });
  appendLog(dir, { event: "catch", target: "vp-lint", msg: "unused layout var" });
  appendLog(dir, { event: "false-positive", target: "no-comments", msg: "external doc link" });
  assert.equal(readLogs(dir).length, 3);

  // Turning burn-in OFF suppresses automatic logging
  assert.equal(setBurnIn(dir, false), false);
  assert.equal(isBurnInEnabled(dir), false);
  assert.equal(appendAutoLog(dir, { cmd: "doctor", exitCode: 0, durationMs: 5 }), null);
  assert.equal(readLogs(dir).length, 3);

  const report = formatReport(dir);
  assert.ok(report.includes("mode=OFF"));
  assert.ok(report.includes("CLI runs: 1 (0 failed)"));
  assert.ok(report.includes("catch"));
  assert.ok(report.includes("false-positive"));

  // Turning burn-in back ON re-enables automatic logging
  assert.equal(setBurnIn(dir, true), true);
  assert.ok(appendAutoLog(dir, { cmd: "doctor", exitCode: 0, durationMs: 4 }));
  assert.equal(readLogs(dir).length, 4);
});

test("findStaleDocPaths flags missing files and ignores valid refs", () => {
  const dir = makeTemp("ui-g-stale-");
  fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
  fs.writeFileSync(path.join(dir, "exists.ts"), "export const a = 1;\n");
  fs.writeFileSync(
    path.join(dir, "docs", "feature-map.md"),
    "See `exists.ts`, `missing/gone.ts`, and `https://example.com/a.ts`.\n",
  );
  const stale = findStaleDocPaths(dir);
  assert.equal(stale.length, 1);
  assert.equal(stale[0].ref, "missing/gone.ts");
});

test("ui-layer-boundary blocks store and page imports from components/ui", () => {
  const reports = [];
  const rule = plugin.rules["ui-layer-boundary"];
  const visitor = rule.create({
    filename: "/repo/src/components/ui/Button.tsx",
    report: (r) => reports.push(r),
  });
  visitor.Program({
    type: "Program",
    body: [
      { type: "ImportDeclaration", source: { value: "../../store/useAppStore" } },
      { type: "ImportDeclaration", source: { value: "../../pages/HomePage" } },
      { type: "ImportDeclaration", source: { value: "./Card" } },
      { type: "ImportDeclaration", source: { value: "react" } },
    ],
  });
  assert.equal(reports.length, 2);
  assert.equal(reports[0].data.spec, "../../store/useAppStore");
  assert.equal(reports[1].data.spec, "../../pages/HomePage");
});

test("guard.config.mjs drives init/doctor, respects CLI flag overrides, and syncs burn-in toggle", async () => {
  const dir = makeTemp("ui-g-cfg-");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "main.tsx"), "export const x = 1;\n");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "cfg-demo", scripts: { dev: "vite" }, devDependencies: { "guard-ai": "0.2.0" } }, null, 2));

  // Initial install scaffolds guard.config.mjs
  runInit(dir, { dryRun: false, stack: "web" });
  const cfgPath = path.join(dir, "guard.config.mjs");
  assert.ok(fs.existsSync(cfgPath));

  // Edit guard.config.mjs like a user/AI (using defineConfig helper shape)
  const customCfg = defineConfig({
    stack: "tauri",
    tools: ["cursor"],
    burnIn: true,
    strictReact: true,
    verify: { cmd: "npm run dev", url: "http://127.0.0.1:3000" },
  });
  fs.writeFileSync(cfgPath, `export default ${JSON.stringify(customCfg, null, 2)};\n`);

  const loaded = await loadUserConfig(dir);
  assert.equal(loaded.file, "guard.config.mjs");
  assert.equal(loaded.config.stack, "tauri");
  assert.equal(loaded.config.strictReact, true);
  assert.deepEqual(loaded.config.tools, ["cursor"]);

  // Re-running init without flags picks up guard.config.mjs without clobbering it
  const rerun = runInit(dir, { dryRun: false, userConfig: loaded.config });
  assert.equal(rerun.plan.info.stack.kind, "tauri");
  assert.equal(rerun.plan.strictReact, true);
  assert.deepEqual(rerun.plan.tools, ["cursor"]);

  // Explicit CLI flag overrides guard.config.mjs
  const overridden = runInit(dir, { dryRun: true, strictReact: false, userConfig: loaded.config });
  assert.equal(overridden.plan.strictReact, false);

  // setBurnIn updates guard.config.mjs in-place
  setBurnIn(dir, false);
  assert.ok(fs.readFileSync(cfgPath, "utf8").includes('"burnIn": false') || fs.readFileSync(cfgPath, "utf8").includes("burnIn: false"));
  assert.equal(isBurnInEnabled(dir), false);
  assert.equal(runDoctor(dir).exitCode, 0);
});

test("init skips creating ui-guardrails.yml when another workflow already runs guardrails check", () => {
  const dir = makeTemp("ui-g-ci-");
  fs.mkdirSync(path.join(dir, ".github", "workflows"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "ci-demo" }, null, 2));
  fs.writeFileSync(
    path.join(dir, ".github", "workflows", "ci.yml"),
    "name: CI\njobs:\n  test:\n    steps:\n      - run: pnpm exec gai check\n",
  );
  const res = runInit(dir, { dryRun: false, stack: "web" });
  assert.equal(fs.existsSync(path.join(dir, ".github", "workflows", "ui-guardrails.yml")), false);
  const ciPlan = res.plan.plans.find((p) => p.rel === ".github/workflows/ui-guardrails.yml");
  assert.equal(ciPlan?.action, "skip-existing");
});

test("analyzeDiffIntegrity catches skipped tests, lowered coverage, bare suppressions, and weakened assertions", () => {
  const badDiff = `diff --git a/src/auth.test.ts b/src/auth.test.ts
--- a/src/auth.test.ts
+++ b/src/auth.test.ts
@@ -4,3 +4,1 @@
-  expect(verifyToken(tok)).toBe(true);
-  expect(role).toBe("admin");
+test.skip("rejects expired token", () => {});
diff --git a/vite.config.ts b/vite.config.ts
--- a/vite.config.ts
+++ b/vite.config.ts
@@ -12 +12 @@
-      lines: 85,
+      lines: 60,
diff --git a/src/api.ts b/src/api.ts
--- a/src/api.ts
+++ b/src/api.ts
@@ -8,0 +9,2 @@
+// @ts-ignore
+// @ts-expect-error https://github.com/org/repo/issues/42
diff --git a/services/uci.cpp b/services/uci.cpp
--- a/services/uci.cpp
+++ b/services/uci.cpp
@@ -20,0 +21 @@
+int x = (int)y; // NOLINT
`;
  const findings = analyzeDiffIntegrity(badDiff);
  const kinds = findings.map((f) => `${f.severity}:${f.kind}`);
  assert.ok(kinds.includes("FAIL:skipped-or-focused-test"));
  assert.ok(kinds.includes("FAIL:lowered-coverage"));
  assert.equal(findings.filter((f) => f.kind === "bare-suppression").length, 2);
  assert.ok(kinds.includes("WARN:weakened-assertions"));

  assert.deepEqual(analyzeDiffIntegrity(""), []);
});

test("verifyNpmPackages flags hallucinated 404, deprecated, and <7d-old packages", async () => {
  const pkgDiff = `--- a/package.json
+++ b/package.json
@@ -5,0 +6,3 @@
+    "zod": "^4.0.0",
+    "ai-hallucinated-ghost-pkg": "^1.0.0",
+    "local-pkg": "workspace:*"
`;
  const added = extractAddedDepsFromDiff(pkgDiff);
  assert.deepEqual(added, ["zod", "ai-hallucinated-ghost-pkg"]);

  const nowMs = Date.parse("2026-12-25T00:00:00Z");
  const mockFetch = async (url) => {
    if (url.endsWith("/ai-hallucinated-ghost-pkg")) {
      return { status: 404, ok: false };
    }
    if (url.endsWith("/old-deprecated")) {
      return {
        status: 200,
        ok: true,
        json: async () => ({
          "dist-tags": { latest: "1.0.0" },
          versions: { "1.0.0": { deprecated: "Use new-pkg instead" } },
          time: { created: "2022-01-01T00:00:00Z" },
        }),
      };
    }
    if (url.endsWith("/brand-new-squat")) {
      return {
        status: 200,
        ok: true,
        json: async () => ({
          "dist-tags": { latest: "0.0.1" },
          versions: { "0.0.1": {} },
          time: { created: "2026-12-23T00:00:00Z" },
        }),
      };
    }
    return {
      status: 200,
      ok: true,
      json: async () => ({
        "dist-tags": { latest: "4.0.0" },
        versions: { "4.0.0": {} },
        time: { created: "2020-05-01T00:00:00Z" },
      }),
    };
  };

  const results = await verifyNpmPackages(
    ["zod", "ai-hallucinated-ghost-pkg", "old-deprecated", "brand-new-squat"],
    { fetchImpl: mockFetch, nowMs },
  );
  const map = Object.fromEntries(results.map((r) => [r.name, r.status]));
  assert.deepEqual(map, {
    zod: "PASS",
    "ai-hallucinated-ghost-pkg": "FAIL",
    "old-deprecated": "WARN",
    "brand-new-squat": "WARN",
  });
});

test("electron-boundary blocks cross-process imports and allows valid imports", () => {
  const rule = plugin.rules["electron-boundary"];
  const layout = { main: ["src/main"], preload: ["src/preload"], renderer: ["src/renderer"] };

  const runOn = (filename, specs) => {
    const reports = [];
    const visitor = rule.create({
      filename,
      options: [layout],
      report: (r) => reports.push(r),
    });
    visitor.Program({
      type: "Program",
      body: specs.map((spec) => ({ type: "ImportDeclaration", source: { value: spec } })),
    });
    return reports;
  };

  const badRenderer = runOn("/repo/src/renderer/App.tsx", ["electron", "../main/db", "./Button", "../shared/types"]);
  assert.equal(badRenderer.length, 2);
  assert.equal(badRenderer[0].messageId, "rendererImportsElectron");
  assert.equal(badRenderer[1].messageId, "rendererImportsMain");

  const badMain = runOn("/repo/src/main/index.ts", ["../renderer/App", "electron"]);
  assert.equal(badMain.length, 1);
  assert.equal(badMain[0].messageId, "mainImportsRenderer");

  const badPreload = runOn("/repo/src/preload/index.ts", ["../renderer/App", "electron"]);
  assert.equal(badPreload.length, 1);
  assert.equal(badPreload[0].messageId, "preloadImportsRenderer");

  const goodRenderer = runOn("/repo/src/renderer/Home.tsx", ["./Card", "../shared/ipc", "react"]);
  assert.equal(goodRenderer.length, 0);
});

test("no-product-use-effect blocks product UI code and allows hooks/tests/allowlist", () => {
  const rule = plugin.rules["no-product-use-effect"];
  const runOn = (filename, callees, allow = []) => {
    const reports = [];
    const visitor = rule.create({
      filename,
      options: [{ renderer: ["src"], allow }],
      report: (r) => reports.push(r),
    });
    for (const c of callees) visitor.CallExpression({ callee: c });
    return reports;
  };

  const direct = { type: "Identifier", name: "useEffect" };
  const member = {
    type: "MemberExpression",
    computed: false,
    object: { type: "Identifier", name: "React" },
    property: { type: "Identifier", name: "useEffect" },
  };

  assert.equal(runOn("/repo/src/pages/Home.tsx", [direct, member]).length, 2);
  assert.equal(runOn("/repo/src/hooks/useAuth.ts", [direct]).length, 0);
  assert.equal(runOn("/repo/src/pages/Home.test.tsx", [direct]).length, 0);
  assert.equal(runOn("/repo/src/legacy/Widget.tsx", [direct], ["src/legacy/"]).length, 0);
});

test("runLint enforces custom rules in both plain and vite-plus repos", async () => {
  const makeFixture = (pkgObj) => {
    const dir = makeTemp("ui-g-lint-");
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkgObj, null, 2));
    runInit(dir, { dryRun: false, stack: "web" });
    fs.writeFileSync(path.join(dir, "src", "bad.ts"), "// workaround hack\nexport const x: number = 1;\n");
    return dir;
  };

  const plainDir = makeFixture({ name: "plain-fixture" });
  const plainRes = await runLint(plainDir);
  assert.equal(plainRes.exitCode, 1, plainRes.text);
  assert.ok(plainRes.text.includes("no-explanatory-comments"), plainRes.text);

  const vpDir = makeFixture({ name: "vp-fixture", devDependencies: { "vite-plus": "1.0.0" } });
  const vpRes = await runLint(vpDir);
  assert.equal(vpRes.exitCode, 1, vpRes.text);
  assert.ok(vpRes.text.includes("no-explanatory-comments"), vpRes.text);
});

test("doctor and check flag placeholder feature-map, reject fake evidence, and pass with valid PNG evidence", async () => {
  const dir = makeTemp("ui-g-doc-ready-");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "index.ts"), "export const ok = 1;\n");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "ready-demo", devDependencies: { "guard-ai": "0.2.0" } }, null, 2));
  runInit(dir, { dryRun: false, stack: "web" });

  assert.equal(isFeatureMapPlaceholder(dir), true);
  assert.equal(hasRealEvidence(dir), false);
  const firstDoc = runDoctor(dir);
  assert.ok(firstDoc.warn >= 2, firstDoc.text);
  assert.ok(firstDoc.text.includes("template placeholders remain"), firstDoc.text);
  assert.ok(firstDoc.text.includes("none recorded yet"), firstDoc.text);

  const firstCheck = await runCheck(dir);
  assert.equal(firstCheck.exitCode, 1, firstCheck.text);
  assert.ok(firstCheck.text.includes("FAIL  docs/feature-map.md"), firstCheck.text);
  assert.ok(firstCheck.text.includes("FAIL  verification evidence"), firstCheck.text);

  fs.writeFileSync(path.join(dir, "docs", "feature-map.md"), "# Feature Map\n\n## Home\nReal populated map.\n");
  fs.mkdirSync(path.join(dir, ".guardrails", "evidence"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".guardrails", "evidence", "01-home.png"), "fake-png-bytes");
  assert.equal(hasRealEvidence(dir), false);

  const validPng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(300, 1),
  ]);
  fs.writeFileSync(path.join(dir, ".guardrails", "evidence", "01-home.png"), validPng);

  assert.equal(isFeatureMapPlaceholder(dir), false);
  assert.equal(hasRealEvidence(dir), true);
  const secondDoc = runDoctor(dir);
  assert.equal(secondDoc.fail, 0, secondDoc.text);
  assert.equal(secondDoc.warn, 0, secondDoc.text);
});

test("init upgrades legacy guardrails scripts without clobbering custom scripts", () => {
  const legacyDir = makeTemp("ui-g-upgrade-");
  fs.writeFileSync(
    path.join(legacyDir, "package.json"),
    JSON.stringify({
      name: "legacy-vp",
      devDependencies: { "vite-plus": "1.0.0" },
      scripts: {
        "guardrails:lint": "vp lint",
        "guardrails:check": "npm run guardrails:lint && npm run verify:doctor",
        "verify:doctor": "node scripts/verify.mjs --doctor",
      },
    }, null, 2),
  );
  runInit(legacyDir, { dryRun: false, stack: "web" });
  const upgradedPkg = JSON.parse(fs.readFileSync(path.join(legacyDir, "package.json"), "utf8"));
  assert.equal(upgradedPkg.scripts["guardrails:lint"], "gai lint");
  assert.equal(upgradedPkg.scripts["guardrails:check"], "gai check");

  const customDir = makeTemp("ui-g-custom-");
  fs.writeFileSync(
    path.join(customDir, "package.json"),
    JSON.stringify({
      name: "custom-scripts",
      scripts: {
        "guardrails:lint": "echo my-custom-lint",
        "guardrails:check": "echo my-custom-check",
      },
    }, null, 2),
  );
  runInit(customDir, { dryRun: false, stack: "web" });
  const customPkg = JSON.parse(fs.readFileSync(path.join(customDir, "package.json"), "utf8"));
  assert.equal(customPkg.scripts["guardrails:lint"], "echo my-custom-lint");
  assert.equal(customPkg.scripts["guardrails:check"], "echo my-custom-check");
});

test("doctor fails when guard-ai is not installed locally and CI uses pinned local gai", () => {
  const dir = makeTemp("ui-g-dep-");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "no-dep" }, null, 2));
  const res = runInit(dir, { dryRun: false, stack: "web" });
  assert.ok(res.text.includes("npm i -D guard-ai"), res.text);
  const wf = fs.readFileSync(path.join(dir, ".github", "workflows", "ui-guardrails.yml"), "utf8");
  assert.ok(wf.includes("./node_modules/.bin/gai check"), wf);
  assert.ok(!wf.includes("npx "), wf);
  assert.ok(!wf.includes("npx --yes"), wf);
  const doc = runDoctor(dir);
  assert.equal(doc.exitCode, 1, doc.text);
  assert.ok(doc.text.includes("FAIL  guard-ai dependency"), doc.text);
});

test("ui formatter styles TTY output with emoji/ANSI and stays plain when disabled", () => {
  const sample = "PASS  config — guard.config.mjs\nWARN  feature-map — stub\nFAIL  lint — error\ndoctor: PASS (0 fail, 0 warn)";
  const plain = formatStatusOutput(sample, createStyler(false));
  assert.equal(plain, sample);
  assert.equal(formatBanner("0.2.2", createStyler(false)), "gai v0.2.2 (guard-ai)");

  const styled = formatStatusOutput(sample, createStyler(true));
  assert.ok(styled.includes("✔ PASS"));
  assert.ok(styled.includes("⚠ WARN"));
  assert.ok(styled.includes("✖ FAIL"));
  assert.ok(styled.includes("✨"));
  assert.ok(styled.includes("\x1b[32m"));
  assert.ok(formatBanner("0.2.2", createStyler(true)).includes("🛡️"));
});

test("banlist rules catch dangerous patterns and allow clean code", () => {
  const run = (ruleName, handlers) => {
    const reports = [];
    const visitor = plugin.rules[ruleName].create({
      filename: "/repo/src/App.tsx",
      report: (r) => reports.push(r),
    });
    handlers(visitor);
    return reports;
  };

  assert.equal(run("no-danger", (v) => v.JSXAttribute({ name: { type: "JSXIdentifier", name: "dangerouslySetInnerHTML" } })).length, 1);
  assert.equal(run("no-danger", (v) => v.JSXAttribute({ name: { type: "JSXIdentifier", name: "className" } })).length, 0);

  assert.equal(
    run("no-math-random", (v) =>
      v.CallExpression({ callee: { type: "MemberExpression", computed: false, object: { type: "Identifier", name: "Math" }, property: { type: "Identifier", name: "random" } } }),
    ).length,
    1,
  );
  assert.equal(
    run("no-unsafe-type-escape", (v) => {
      v.TSAnyKeyword({});
      v.TSNonNullExpression({});
      v.TSAsExpression({ expression: { type: "TSAsExpression", typeAnnotation: { type: "TSUnknownKeyword" } } });
    }).length,
    3,
  );
  assert.equal(
    run("no-sync-ipc-and-exec", (v) => {
      v.CallExpression({ callee: { type: "MemberExpression", computed: false, object: { type: "Identifier", name: "ipcRenderer" }, property: { type: "Identifier", name: "sendSync" } } });
      v.ImportDeclaration({ source: { value: "node:child_process" }, specifiers: [{ type: "ImportSpecifier", imported: { name: "exec" } }] });
    }).length,
    2,
  );
  assert.equal(run("no-raw-timers", (v) => v.CallExpression({ callee: { type: "Identifier", name: "setTimeout" } })).length, 1);
  assert.equal(
    run("no-raw-json-parse", (v) =>
      v.CallExpression({ callee: { type: "MemberExpression", computed: false, object: { type: "Identifier", name: "JSON" }, property: { type: "Identifier", name: "parse" } } }),
    ).length,
    1,
  );
  assert.equal(run("no-raw-local-storage", (v) => v.Identifier({ name: "localStorage", parent: {} })).length, 1);
  assert.equal(run("no-raw-fetch", (v) => v.CallExpression({ callee: { type: "Identifier", name: "fetch" } })).length, 1);
  assert.equal(run("no-bare-date", (v) => v.NewExpression({ callee: { type: "Identifier", name: "Date" } })).length, 1);
  assert.equal(
    run("no-array-index-key", (v) =>
      v.JSXAttribute({ name: { type: "JSXIdentifier", name: "key" }, value: { type: "JSXExpressionContainer", expression: { type: "Identifier", name: "index" } } }),
    ).length,
    1,
  );
  assert.equal(
    run("no-array-index-key", (v) =>
      v.JSXAttribute({ name: { type: "JSXIdentifier", name: "key" }, value: { type: "JSXExpressionContainer", expression: { type: "Identifier", name: "itemId" } } }),
    ).length,
    0,
  );
});

test("baseline ratchet lets legacy debt pass, blocks new regressions, and reports improvements", async () => {
  const dir = makeTemp("ui-g-ratchet-");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "legacy-app" }, null, 2));
  runInit(dir, { dryRun: false, stack: "web" });

  // Existing legacy file with strict-mode violations (raw fetch + Math.random)
  fs.writeFileSync(
    path.join(dir, "src", "legacy.ts"),
    "export const load = () => fetch('/api');\nexport const id = () => Math.random();\n",
  );

  // Snapshot baseline in strict mode -> passes ratchet on unchanged repo
  const baseRes = await runBaseline(dir, { strict: true });
  assert.equal(baseRes.exitCode, 0);
  assert.ok(baseRes.baseline.total >= 2, JSON.stringify(baseRes.baseline));

  const cleanLint = await runLint(dir);
  assert.equal(cleanLint.exitCode, 0, cleanLint.text);
  assert.ok(cleanLint.text.includes("legacy violation(s) tracked"), cleanLint.text);

  // Adding a NEW violation fails the ratchet
  fs.writeFileSync(path.join(dir, "src", "new.ts"), "export const raw = (s: string) => JSON.parse(s);\n");
  const regressed = await runLint(dir);
  assert.equal(regressed.exitCode, 1, regressed.text);
  assert.ok(regressed.text.includes("no-raw-json-parse"), regressed.text);

  // Removing new violation + fixing one legacy item reports improvement
  fs.unlinkSync(path.join(dir, "src", "new.ts"));
  fs.writeFileSync(path.join(dir, "src", "legacy.ts"), "export const load = () => fetch('/api');\n");
  const improved = await runLint(dir);
  assert.equal(improved.exitCode, 0, improved.text);
  assert.ok(improved.text.includes("improved by -"), improved.text);
});

test("detects Drogon C++ stack and scaffolds .clang-tidy, .clang-format, and .editorconfig", () => {
  const dir = makeTemp("ui-g-drogon-");
  fs.writeFileSync(
    path.join(dir, "CMakeLists.txt"),
    "cmake_minimum_required(VERSION 3.20)\nproject(my_api)\nfind_package(Drogon REQUIRED)\n",
  );
  assert.equal(detect(dir).stack.kind, "drogon");

  const res = runInit(dir, { dryRun: false });
  assert.equal(res.plan.info.stack.kind, "drogon");
  assert.ok(fs.existsSync(path.join(dir, ".clang-tidy")));
  assert.ok(fs.existsSync(path.join(dir, ".clang-format")));
  assert.ok(fs.existsSync(path.join(dir, ".editorconfig")));
  assert.equal(fs.existsSync(path.join(dir, "eslint.config.guardrails.mjs")), false);
  const agents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
  assert.ok(agents.includes("Drogon C++20/23 Web Server"));
  assert.ok(agents.includes("LOG_INFO"));
});

test("generated CI uses repo-local gai and fails without it even if another gai is on PATH", async () => {
  const dir = makeTemp("ui-g-ci-bin-");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "ci-bin" }, null, 2));
  runInit(dir, { dryRun: false, stack: "web" });
  const wf = fs.readFileSync(path.join(dir, ".github", "workflows", "ui-guardrails.yml"), "utf8");
  assert.ok(wf.includes("./node_modules/.bin/gai check"), wf);

  const fakeDir = makeTemp("ui-g-fake-gai-");
  const fakeGai = path.join(fakeDir, "gai");
  fs.writeFileSync(fakeGai, "#!/bin/sh\necho fake-global-gai\nexit 0\n");
  fs.chmodSync(fakeGai, 0o755);
  const env = { ...process.env, PATH: fakeDir + path.delimiter + (process.env.PATH ?? "") };

  const missing = spawnSync("sh", ["-c", "./node_modules/.bin/gai check"], {
    cwd: dir,
    encoding: "utf8",
    env,
  });
  assert.notEqual(missing.status, 0, missing.stdout + missing.stderr);
  assert.ok(!(missing.stdout + missing.stderr).includes("fake-global-gai"), missing.stdout + missing.stderr);

  const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const install = spawnSync("npm", ["install", "--no-fund", "--no-audit", pkgRoot], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.equal(install.status, 0, install.stdout + install.stderr);
  const present = spawnSync("sh", ["-c", "./node_modules/.bin/gai check"], {
    cwd: dir,
    encoding: "utf8",
    env,
  });
  const out = present.stdout + present.stderr;
  assert.equal(present.status, 1, out);
  assert.ok(out.includes("gai v"), out);
  assert.ok(!out.includes("fake-global-gai"), out);
});

test("lint uses the installed package plugin and ignores Tauri build output", async () => {
  const dir = makeTemp("ui-g-pkg-plugin-");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src-tauri", "target", "release"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src-tauri", "tauri.conf.json"), "{}");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "tauri-lint", devDependencies: { "guard-ai": "0.2.0" } }, null, 2));
  fs.writeFileSync(path.join(dir, "src", "ok.ts"), "export const x = 1;\n");
  runInit(dir, { dryRun: false, stack: "tauri" });
  fs.writeFileSync(path.join(dir, ".guardrails", "eslint-plugin-ui-guardrails.mjs"), "export default { meta: { name: 'stub' }, rules: {} };\n");
  fs.writeFileSync(path.join(dir, "src", "bad.ts"), "// leftover comment\nexport const y = 1;\n");
  fs.writeFileSync(path.join(dir, "src-tauri", "target", "release", "codegen.js"), "\u0000\u0001not-js");
  const lint = await runLint(dir);
  assert.equal(lint.exitCode, 1, lint.text);
  assert.ok(lint.text.includes("no-explanatory-comments"), lint.text);
  assert.ok(!lint.text.includes("codegen.js"), lint.text);

  fs.writeFileSync(path.join(dir, "src", "bad.ts"), "export const y = 1;\n");
  const clean = await runLint(dir);
  assert.equal(clean.exitCode, 0, clean.text);
});

test("detects Electron file layout and flags preload boundary breaks", async () => {
  const dir = makeTemp("ui-g-elec-files-");
  fs.mkdirSync(path.join(dir, "electron"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src", "renderer"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "elec-files", devDependencies: { electron: "35.0.0", "guard-ai": "0.2.0" } }, null, 2),
  );
  fs.writeFileSync(path.join(dir, "electron", "main.ts"), "export const main = 1;\n");
  fs.writeFileSync(path.join(dir, "electron", "preload.ts"), "export const preload = 1;\n");
  fs.writeFileSync(path.join(dir, "src", "renderer", "App.tsx"), "export const ui = 1;\n");
  const info = detect(dir);
  assert.equal(info.stack.kind, "electron");
  assert.ok(info.dirs.main.includes("electron/main.ts"), JSON.stringify(info.dirs));
  assert.ok(info.dirs.preload.includes("electron/preload.ts"), JSON.stringify(info.dirs));
  assert.ok(info.dirs.renderer.includes("src/renderer"), JSON.stringify(info.dirs));

  runInit(dir, { dryRun: false });
  fs.writeFileSync(
    path.join(dir, "electron", "preload.ts"),
    "import { App } from '../src/renderer/App';\nexport const preload = App;\n",
  );
  const bad = await runLint(dir);
  assert.equal(bad.exitCode, 1, bad.text);
  assert.ok(bad.text.includes("electron-boundary"), bad.text);
  assert.ok(bad.text.includes("Preload imports"), bad.text);

  fs.writeFileSync(path.join(dir, "electron", "preload.ts"), "export const preload = 1;\n");
  const good = await runLint(dir);
  assert.equal(good.exitCode, 0, good.text);
});

test("doctor fails on stale guardrails scripts and CI without pinned gai check", () => {
  const dir = makeTemp("ui-g-stale-cli-");
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "stale-cli", devDependencies: { "guard-ai": "0.2.0", "vite-plus": "1.0.0" } }, null, 2),
  );
  runInit(dir, { dryRun: false, stack: "web" });
  const pkgPath = path.join(dir, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  pkg.scripts["guardrails:lint"] = "vp lint";
  pkg.scripts["guardrails:check"] = "npm run guardrails:lint && npm run verify:doctor";
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
  fs.writeFileSync(
    path.join(dir, ".github", "workflows", "ui-guardrails.yml"),
    "name: ui-guardrails\njobs:\n  guardrails:\n    steps:\n      - run: npm run guardrails:check\n",
  );
  const doc = runDoctor(dir);
  assert.equal(doc.exitCode, 1, doc.text);
  assert.ok(doc.text.includes("stale"), doc.text);
  assert.ok(doc.text.includes("FAIL  CI guardrails check"), doc.text);
});

test("init upgrades a legacy copied-plugin eslint config", () => {
  const dir = makeTemp("ui-g-eslint-upgrade-");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "eslint-upgrade" }, null, 2));
  runInit(dir, { dryRun: false, stack: "web" });
  fs.writeFileSync(
    path.join(dir, "eslint.config.guardrails.mjs"),
    'import guardrails from "./.guardrails/eslint-plugin-ui-guardrails.mjs";\nexport default [{ plugins: { "ui-guardrails": guardrails } }];\n',
  );
  runInit(dir, { dryRun: false, stack: "web" });
  const cfg = fs.readFileSync(path.join(dir, "eslint.config.guardrails.mjs"), "utf8");
  assert.ok(cfg.includes('from "guard-ai/eslint-plugin"'), cfg);
  assert.ok(cfg.includes('from "guard-ai/eslint-config"'), cfg);
  assert.ok(!cfg.includes("./.guardrails/eslint-plugin-ui-guardrails.mjs"), cfg);
});

test("lint parses TypeScript when the target repo exposes TypeScript 7", async () => {
  const dir = makeTemp("ui-g-ts7-");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "ts7-lint", devDependencies: { "guard-ai": "0.2.1" } }, null, 2),
  );
  fs.writeFileSync(path.join(dir, "src", "ok.ts"), "interface Box { n: number }\nexport const box: Box = { n: 1 };\n");
  runInit(dir, { dryRun: false, stack: "web" });

  const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const packDir = makeTemp("ui-g-pack-");
  const packed = spawnSync("npm", ["pack", "--silent", "--pack-destination", packDir], {
    cwd: pkgRoot,
    encoding: "utf8",
  });
  assert.equal(packed.status, 0, packed.stdout + packed.stderr);
  const tarball = path.join(packDir, packed.stdout.trim());
  const install = spawnSync("npm", ["install", "--no-fund", "--no-audit", tarball], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.equal(install.status, 0, install.stdout + install.stderr);

  const nestedTs = path.join(dir, "node_modules", "guard-ai", "node_modules", "typescript");
  fs.mkdirSync(path.dirname(nestedTs), { recursive: true });
  fs.cpSync(path.join(dir, "node_modules", "typescript"), nestedTs, { recursive: true });

  const fakeTs = path.join(dir, "node_modules", "typescript");
  fs.rmSync(fakeTs, { recursive: true, force: true });
  fs.mkdirSync(fakeTs, { recursive: true });
  fs.writeFileSync(path.join(fakeTs, "package.json"), JSON.stringify({ name: "typescript", version: "7.1.2", main: "index.js" }));
  fs.writeFileSync(path.join(fakeTs, "index.js"), "exports.version = '7.1.2';\nexports.versionMajorMinor = '7.1';\n");

  const clean = spawnSync("sh", ["-c", "./node_modules/.bin/gai lint"], { cwd: dir, encoding: "utf8" });
  const cleanOut = clean.stdout + clean.stderr;
  assert.equal(clean.status, 0, cleanOut);
  assert.ok(!cleanOut.includes("Parsing error"), cleanOut);

  fs.writeFileSync(path.join(dir, "src", "ok.ts"), "// leftover comment\ninterface Box { n: number }\nexport const box: Box = { n: 1 };\n");
  const commented = spawnSync("sh", ["-c", "./node_modules/.bin/gai lint"], { cwd: dir, encoding: "utf8" });
  const commentedOut = commented.stdout + commented.stderr;
  assert.equal(commented.status, 1, commentedOut);
  assert.ok(commentedOut.includes("no-explanatory-comments"), commentedOut);
  assert.ok(!commentedOut.includes("Parsing error"), commentedOut);

  fs.rmSync(nestedTs, { recursive: true, force: true });
  const missing = spawnSync("sh", ["-c", "./node_modules/.bin/gai lint"], { cwd: dir, encoding: "utf8" });
  const missingOut = missing.stdout + missing.stderr;
  assert.equal(missing.status, 1, missingOut);
  assert.ok(missingOut.includes("typescript parser"), missingOut);
  assert.ok(!missingOut.includes("Parsing error"), missingOut);
});
