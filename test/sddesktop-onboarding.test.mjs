import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detect, detectElectronDirs, detectViteDevPort } from "../src/detect.mjs";
import { runInit } from "../src/init.mjs";
import {
  findStaleDocPaths,
  hasRealEvidence,
  inspectEvidence,
  runCheck,
  runDoctor,
  runLint,
} from "../src/doctor.mjs";
import { parseGitignoreToGlobs } from "../src/rules-preset.mjs";
import { loadUserConfig, readConfigSync } from "../src/config.mjs";
import { ESLint } from "eslint";
import { resolveBundledTsParser } from "../src/eslint-config.mjs";
import plugin from "../src/eslint-plugin.mjs";

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeValidPng(abs) {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const buf = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(300, 7),
  ]);
  fs.writeFileSync(abs, buf);
}

test("ignores .worktrees, dist-*, .gitignore nested repos, and extra config ignores", async () => {
  const globs = parseGitignoreToGlobs("# comment\nsdpackages/\n!keep.ts\n*.log\n/local-cache\n");
  assert.ok(globs.includes("**/sdpackages/**"));
  assert.ok(globs.includes("**/*.log"));
  assert.ok(globs.includes("local-cache/**"));

  const dir = makeTemp("ui-g-sdd-ignores-");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, ".worktrees", "wt1"), { recursive: true });
  fs.mkdirSync(path.join(dir, "dist-react"), { recursive: true });
  fs.mkdirSync(path.join(dir, "dist-electron"), { recursive: true });
  fs.mkdirSync(path.join(dir, "sdpackages", "pkg-a"), { recursive: true });
  fs.mkdirSync(path.join(dir, "vendor-custom"), { recursive: true });

  fs.writeFileSync(path.join(dir, ".gitignore"), "sdpackages/\n");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "sdd", devDependencies: { electron: "35.0.0", "guard-ai": "0.3.0" } }));
  fs.writeFileSync(path.join(dir, "src", "clean.ts"), "export const ok = 1;\n");
  fs.writeFileSync(path.join(dir, ".worktrees", "wt1", "bad.ts"), "eval('1');\n");
  fs.writeFileSync(path.join(dir, "dist-react", "bundle.js"), "eval('1');\n");
  fs.writeFileSync(path.join(dir, "dist-electron", "main.js"), "eval('1');\n");
  fs.writeFileSync(path.join(dir, "sdpackages", "pkg-a", "bad.ts"), "eval('1');\n");
  // Stray C++ file inside gitignored nested repo must NOT trigger C++ tooling
  fs.writeFileSync(path.join(dir, "sdpackages", "pkg-a", "native.cpp"), "int x() { return 1; }\n");
  fs.writeFileSync(path.join(dir, "vendor-custom", "bad.ts"), "eval('1');\n");

  const info = detect(dir);
  assert.equal(info.capabilities.cpp, false, JSON.stringify(info));
  runInit(dir, { dryRun: false });
  assert.equal(fs.existsSync(path.join(dir, ".clang-tidy")), false);
  assert.equal(fs.existsSync(path.join(dir, ".clang-format")), false);

  fs.writeFileSync(
    path.join(dir, "guard.config.mjs"),
    'export default { kind: "ui", stack: "electron", ignores: ["**/vendor-custom/**"] };\n',
  );
  const lint = await runLint(dir);
  assert.equal(lint.exitCode, 0, lint.text);
  assert.ok(!lint.text.includes("drogon lint"), lint.text);
  assert.ok(!lint.text.includes("bundle.js"), lint.text);
  assert.ok(!lint.text.includes("sdpackages"), lint.text);
  assert.ok(!lint.text.includes("vendor-custom"), lint.text);
});

test("detects Electron layout from src/electron and vite.config.js, detects dev port, and enforces boundary", () => {
  const dir = makeTemp("ui-g-sdd-elec-");
  fs.mkdirSync(path.join(dir, "src", "electron"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src", "pages"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "sdd", main: "dist-electron/main.js", devDependencies: { electron: "35.0.0", vite: "6.0.0" } }));
  fs.writeFileSync(path.join(dir, "src", "electron", "main.ts"), "import { app } from 'electron'; export { app };\n");
  fs.writeFileSync(path.join(dir, "src", "electron", "preload.ts"), "import { contextBridge } from 'electron'; export { contextBridge };\n");
  fs.writeFileSync(path.join(dir, "src", "pages", "App.tsx"), "export const App = () => null;\n");
  fs.writeFileSync(
    path.join(dir, "vite.config.js"),
    `export default {
  plugins: [electron({ entry: "src/electron/main.ts" })],
  server: { port: 5470, strictPort: true },
};\n`,
  );

  assert.equal(detectViteDevPort(dir), 5470);
  const layout = detectElectronDirs(dir);
  assert.ok(layout.main.includes("src/electron"), JSON.stringify(layout));
  assert.ok(layout.preload.includes("src/electron/preload.ts"), JSON.stringify(layout));
  assert.ok(layout.renderer.includes("src"), JSON.stringify(layout));

  runInit(dir, { dryRun: false });
  const cfgText = fs.readFileSync(path.join(dir, "guard.config.mjs"), "utf8");
  assert.ok(cfgText.includes("http://127.0.0.1:5470"), cfgText);
  const eslintText = fs.readFileSync(path.join(dir, "eslint.config.guardrails.mjs"), "utf8");
  assert.ok(eslintText.includes('"src/electron"'), eslintText);
  assert.ok(eslintText.includes('"src/electron/preload.ts"'), eslintText);

  // Verify role precedence: src/electron/main.ts must be treated as main (not renderer) even though renderer is ["src"]
  const rule = plugin.rules["electron-boundary"];
  const runRule = (filename, specs) => {
    const reports = [];
    const v = rule.create({ filename, options: [layout], report: (r) => reports.push(r) });
    v.Program({ type: "Program", body: specs.map((spec) => ({ type: "ImportDeclaration", source: { value: spec } })) });
    return reports;
  };
  assert.equal(runRule("/repo/src/electron/main.ts", ["electron"]).length, 0);
  assert.equal(runRule("/repo/src/pages/App.tsx", ["electron"]).length, 1);
  assert.equal(runRule("/repo/src/pages/App.tsx", ["../electron/main"]).length, 1);
});

test("evidence scans nested subdirectories and custom verify.evidenceDir, and findStaleDocPaths ignores bare extensions", () => {
  const dir = makeTemp("ui-g-sdd-ev-");
  writeValidPng(path.join(dir, ".guardrails", "evidence", "run-2026-12-29", "screenshot.png"));
  assert.equal(hasRealEvidence(dir), true);
  assert.equal(inspectEvidence(dir).status, "ok");

  const customDir = makeTemp("ui-g-sdd-ev-custom-");
  writeValidPng(path.join(customDir, "artifacts", "e2e-1", "home.png"));
  assert.equal(hasRealEvidence(customDir), false);
  assert.equal(hasRealEvidence(customDir, "artifacts"), true);
  assert.equal(inspectEvidence(customDir, { verify: { evidenceDir: "artifacts" } }).status, "ok");

  fs.writeFileSync(
    path.join(dir, "AGENTS.md"),
    "Conventions: `.d.ts`, `.test.ts`, `.test.jsx`, `.test.mjs`, and missing `src/missing-file.ts`.\n",
  );
  const stale = findStaleDocPaths(dir);
  assert.equal(stale.length, 1, JSON.stringify(stale));
  assert.equal(stale[0].ref, "src/missing-file.ts");
});

test("supports custom lintCmd, verify.doctorCmd, compact AGENTS mode, compact summary + last-check.log, and baseline hint", async () => {
  const dir = makeTemp("ui-g-sdd-p2-");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "custom-ev", "run-1"), { recursive: true });
  writeValidPng(path.join(dir, "custom-ev", "run-1", "ok.png"));
  fs.writeFileSync(path.join(dir, "AGENTS.md"), "# Existing Team Rules\n\nKeep this section.\n");
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "sdd-p2", devDependencies: { "guard-ai": "0.3.0" } }),
  );
  fs.writeFileSync(
    path.join(dir, "guard.config.mjs"),
    `export default {
  kind: "ui",
  stack: "web",
  lintCmd: "node -e \\"process.exit(0)\\"",
  electronLayout: { main: ["custom/main"], preload: ["custom/preload.ts"], renderer: ["src"] },
  verify: {
    evidenceDir: "custom-ev",
    doctorCmd: "node -e \\"console.log('custom-doctor-ok')\\"",
  },
};\n`,
  );

  const loaded = await loadUserConfig(dir);
  assert.equal(loaded.config.lintCmd, 'node -e "process.exit(0)"');
  assert.equal(loaded.config.verify.evidenceDir, "custom-ev");
  assert.equal(readConfigSync(dir).config.electronLayout.main[0], "custom/main");

  runInit(dir, { dryRun: false, userConfig: loaded.config });
  // Existing unmanaged AGENTS.md defaults to compact block
  const agents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
  assert.ok(agents.includes("# Existing Team Rules"), agents);
  assert.ok(agents.includes("(compact)"), agents);
  assert.ok(agents.split("\n").length < 40, `expected compact AGENTS.md, got ${agents.split("\n").length} lines`);
  // verify.doctorCmd skips creating parallel scripts/verify.mjs
  assert.equal(fs.existsSync(path.join(dir, "scripts", "verify.mjs")), false);

  const manyErrors = Array.from({ length: 20 }, (_, i) => `eval("${i}");`).join("\n") + "\n";
  fs.writeFileSync(path.join(dir, "src", "legacy.ts"), manyErrors);

  const check = await runCheck(dir);
  assert.equal(check.exitCode, 1, check.text);
  assert.ok(check.text.includes("summary: 20 finding(s)"), check.text);
  assert.ok(check.text.includes(".guardrails/last-check.log"), check.text);
  assert.ok(check.text.includes("gai baseline"), check.text);
  assert.ok(check.text.includes("PASS  verify doctorCmd"), check.text);
  assert.ok(check.text.includes("custom-doctor-ok"), check.text);
  assert.ok(fs.existsSync(path.join(dir, ".guardrails", "last-check.log")));

  const doc = runDoctor(dir);
  assert.ok(doc.text.includes("PASS  verify doctorCmd"), doc.text);
  assert.ok(doc.text.includes("PASS  verification evidence — custom-ev/"), doc.text);
});

test("electron-boundary skips type-only imports/exports and test files by default, while keeping runtime imports strict", async () => {
  const dir = makeTemp("gai-elec-typeonly-");
  const layout = { main: ["src/electron"], preload: ["src/electron/preload.ts"], renderer: ["src"] };
  const eslint = new ESLint({
    cwd: dir,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.{ts,tsx}"],
        languageOptions: {
          parser: resolveBundledTsParser(),
          parserOptions: { ecmaVersion: "latest", sourceType: "module", ecmaFeatures: { jsx: true } },
        },
        plugins: { "ui-guardrails": plugin },
        rules: { "ui-guardrails/electron-boundary": ["error", layout] },
      },
    ],
  });

  const lintCode = async (code, filePath) => {
    const [res] = await eslint.lintText(code, { filePath: path.join(dir, filePath) });
    return res.messages.map((m) => m.messageId || m.message);
  };

  assert.deepEqual(
    await lintCode('import type { Foo } from "../electron/types/foo.js";\nexport const x: Foo | null = null;\n', "src/renderer/App.tsx"),
    [],
  );
  assert.deepEqual(
    await lintCode('import { type Foo, type Bar } from "../electron/types/foo.js";\nexport const x: [Foo, Bar] | null = null;\n', "src/renderer/Inline.tsx"),
    [],
  );
  assert.deepEqual(
    await lintCode('export type { Foo } from "../electron/types/foo.js";\nexport type * from "../electron/types/bar.js";\nexport { type Baz } from "../electron/types/baz.js";\n', "src/renderer/Reexport.ts"),
    [],
  );
  assert.deepEqual(
    await lintCode('import { helper } from "../../electron/main.js";\nexport const v = helper();\n', "src/renderer/__tests__/app.test.ts"),
    [],
  );
  assert.deepEqual(
    await lintCode('import { helper } from "../electron/main.js";\nexport const v = helper();\n', "src/renderer/app.spec.ts"),
    [],
  );

  const badRuntime = await lintCode('import { ipcMain } from "../electron/main.js";\nexport const v = ipcMain;\n', "src/renderer/Bad.tsx");
  assert.deepEqual(badRuntime, ["rendererImportsMain"]);

  const badMixed = await lintCode('import { type Foo, bar } from "../electron/main.js";\nexport const v: [Foo, typeof bar] = [null as any, bar];\n', "src/renderer/Mixed.tsx");
  assert.deepEqual(badMixed, ["rendererImportsMain"]);

  const badElectron = await lintCode('import { ipcRenderer } from "electron";\nexport const v = ipcRenderer;\n', "src/renderer/BadElec.tsx");
  assert.deepEqual(badElectron, ["rendererImportsElectron"]);

  const strictTests = new ESLint({
    cwd: dir,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.ts"],
        languageOptions: {
          parser: resolveBundledTsParser(),
          parserOptions: { ecmaVersion: "latest", sourceType: "module" },
        },
        plugins: { "ui-guardrails": plugin },
        rules: { "ui-guardrails/electron-boundary": ["error", { ...layout, allowTests: false }] },
      },
    ],
  });
  const [strictRes] = await strictTests.lintText('import { helper } from "../../electron/main.js";\nexport const v = helper();\n', {
    filePath: path.join(dir, "src/renderer/__tests__/strict.test.ts"),
  });
  assert.equal(strictRes.messages.length, 1);
});

test("gai init formats only created/modified files via local vp fmt, skips dry-run, and stays idempotent", () => {
  const dir = makeTemp("gai-init-fmt-");
  const binDir = path.join(dir, "node_modules", ".bin");
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "unrelated.ts"), "export   const   keepMe=1\n");
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "fmt-demo", scripts: { dev: "vite" }, devDependencies: { "guard-ai": "0.4.0", "vite-plus": "1.0.0" } }, null, 2),
  );
  const logFile = path.join(dir, ".fmt-calls.json");
  const vpPath = path.join(binDir, "vp");
  fs.writeFileSync(
    vpPath,
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const calls = fs.existsSync(${JSON.stringify(logFile)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(logFile)}, "utf8")) : [];
calls.push(args);
fs.writeFileSync(${JSON.stringify(logFile)}, JSON.stringify(calls));
for (const f of args.filter((a) => !a.startsWith("-") && a !== "fmt")) {
  if (fs.existsSync(f)) {
    const content = fs.readFileSync(f, "utf8");
    if (f.endsWith(".mjs") && !content.startsWith("/* formatted */\\n")) {
      fs.writeFileSync(f, "/* formatted */\\n" + content);
    }
  }
}
`,
  );
  fs.chmodSync(vpPath, 0o755);
  if (process.platform === "win32") {
    fs.writeFileSync(path.join(binDir, "vp.cmd"), '@node "%~dp0vp" %*\r\n');
  }

  const dry = runInit(dir, { dryRun: true, strictReact: false, force: false, tools: ["antigravity"], stack: "web" });
  assert.equal(fs.existsSync(logFile), false, "dry-run must not run formatter");
  assert.ok(dry.text.includes("dry-run:"));

  const first = runInit(dir, { dryRun: false, strictReact: false, force: false, tools: ["antigravity"], stack: "web" });
  assert.ok(first.text.includes("format         vp fmt"), first.text);
  assert.ok(fs.existsSync(logFile));
  const calls = JSON.parse(fs.readFileSync(logFile, "utf8"));
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], "fmt");
  assert.equal(calls[0][1], "--write");
  assert.ok(calls[0].includes("eslint.config.guardrails.mjs"), JSON.stringify(calls[0]));
  assert.ok(!calls[0].includes("src/unrelated.ts"), "must not format unrelated files");
  assert.ok(!calls[0].includes("package.json"), "must not reformat package.json");
  assert.deepEqual(calls[1].slice(-1), [".guardrails/manifest.json"]);
  assert.equal(fs.readFileSync(path.join(dir, "src", "unrelated.ts"), "utf8"), "export   const   keepMe=1\n");

  const manifest = JSON.parse(fs.readFileSync(path.join(dir, ".guardrails", "manifest.json"), "utf8"));
  assert.ok(manifest.cliVersion, "manifest must record cliVersion");
  assert.ok(manifest.files["eslint.config.guardrails.mjs"].formattedHash, "manifest must record formattedHash");

  const second = runInit(dir, { dryRun: false, strictReact: false, force: false, tools: ["antigravity"], stack: "web" });
  const changed = second.plan.plans.filter((p) => ["create", "overwrite", "merge"].includes(p.action));
  assert.equal(changed.length, 0, JSON.stringify(changed));
  assert.equal(JSON.parse(fs.readFileSync(logFile, "utf8")).length, 2, "second idempotent init must not re-run formatter");

  fs.appendFileSync(path.join(dir, "scripts", "verify.mjs"), "\n// user edit\n");
  const third = runInit(dir, { dryRun: false, strictReact: false, force: false, tools: ["antigravity"], stack: "web" });
  const verifyPlan = third.plan.plans.find((p) => p.rel === "scripts/verify.mjs");
  assert.equal(verifyPlan.action, "skip-modified");
});

test("gai doctor warns on stale/missing manifest cliVersion and leftover legacy .clang-tidy/.clang-format on non-C/C++ repos", () => {
  const dir = makeTemp("gai-doc-upgrade-");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "app.ts"), "export const x = 1;\n");
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "upgrade-demo", scripts: { dev: "vite" }, devDependencies: { "guard-ai": "0.4.0" } }, null, 2),
  );
  runInit(dir, { dryRun: false, strictReact: false, force: false, tools: ["antigravity"], stack: "electron" });

  const cleanDoc = runDoctor(dir);
  assert.equal(cleanDoc.exitCode, 0, cleanDoc.text);
  assert.ok(!cleanDoc.text.includes("guard-ai templates"), cleanDoc.text);
  assert.ok(!cleanDoc.text.includes("legacy C/C++ configs"), cleanDoc.text);

  fs.writeFileSync(path.join(dir, ".clang-tidy"), "Checks: '-*'\n");
  fs.writeFileSync(path.join(dir, ".clang-format"), "BasedOnStyle: LLVM\n");
  const manifestPath = path.join(dir, ".guardrails", "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.cliVersion = "0.3.0";
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

  const staleDoc = runDoctor(dir);
  assert.equal(staleDoc.exitCode, 0, "warnings must remain non-failing");
  assert.ok(staleDoc.text.includes("WARN  guard-ai templates — generated by v0.3.0"), staleDoc.text);
  assert.ok(staleDoc.text.includes("gai upgrade --yes"), staleDoc.text);
  assert.ok(staleDoc.text.includes("WARN  legacy C/C++ configs — .clang-tidy, .clang-format"), staleDoc.text);

  delete manifest.cliVersion;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  const legacyDoc = runDoctor(dir);
  assert.equal(legacyDoc.exitCode, 0, legacyDoc.text);
  assert.ok(legacyDoc.text.includes("WARN  guard-ai templates — manifest has no cliVersion"), legacyDoc.text);
});

