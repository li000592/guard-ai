import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detect } from "../src/detect.mjs";
import { defineConfig, loadUserConfig } from "../src/index.mjs";
import { parseTools, runInit } from "../src/init.mjs";
import { findStaleDocPaths, runDoctor } from "../src/doctor.mjs";
import plugin from "../src/eslint-plugin.mjs";
import { appendAutoLog, appendLog, formatReport, isBurnInEnabled, readLogs, setBurnIn } from "../src/telemetry.mjs";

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
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "demo", scripts: { dev: "vite" } }, null, 2));
  fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");

  runInit(dir, { dryRun: false, strictReact: true, force: false, tools: parseTools("antigravity,cursor,claude,copilot"), stack: "tauri" });
  assert.equal(runDoctor(dir).exitCode, 0);
  assert.ok(fs.existsSync(path.join(dir, ".guardrails", "BACKGROUND.md")));
  assert.ok(fs.existsSync(path.join(dir, ".agents", "skills", "shift-left", "SKILL.md")));
  assert.ok(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8").includes("no-product-use-effect"));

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
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "cfg-demo", scripts: { dev: "vite" } }, null, 2));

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
