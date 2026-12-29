import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadUserConfig, readConfigSync } from "../src/config.mjs";
import { inspectEvidence, runCheck, runDoctor, runLint } from "../src/doctor.mjs";
import { runInit } from "../src/init.mjs";
import { runIntegrity } from "../src/integrity.mjs";
import { createOxlintConfig } from "../src/oxlint.mjs";
import { evaluateOxlintConfig, validateElectronLayoutPaths } from "../src/oxlint-gate.mjs";
import { buildGuardrailsRules } from "../src/rules-preset.mjs";

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runGit(cwd, args, env = undefined) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8", env: env ? { ...process.env, ...env } : process.env });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  return res;
}

function initGitRepo(dir) {
  runGit(dir, ["init", "-b", "main"]);
  runGit(dir, ["config", "user.email", "dev@example.com"]);
  runGit(dir, ["config", "user.name", "Dev"]);
}

function makeFakePng(size = 320) {
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([header, Buffer.alloc(size - header.length, 2)]);
}

test("0.5.2 sdwebadmin Bug 2: fullstack deep uiDir init does not ENOENT on nested eslint.config.js", () => {
  const dir = makeTemp("gai-052-deep-eslint-");
  try {
    fs.writeFileSync(path.join(dir, "CMakeLists.txt"), "find_package(Drogon REQUIRED)\n");
    fs.mkdirSync(path.join(dir, "controllers"), { recursive: true });
    fs.writeFileSync(path.join(dir, "controllers", "Api.cc"), "int api() { return 0; }\n");

    const nested = path.join(dir, "src", "assets", "vite");
    fs.mkdirSync(path.join(nested, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(nested, "package.json"),
      JSON.stringify({ name: "sdwebadmin-ui", dependencies: { react: "19.0.0" }, devDependencies: { vite: "6.0.0" } }, null, 2),
    );
    fs.writeFileSync(path.join(nested, "eslint.config.js"), "export default [\n  { rules: {} }\n];\n");
    fs.writeFileSync(path.join(nested, "src", "App.tsx"), "export const App = () => null;\n");

    const dry = runInit(dir, { dryRun: true });
    const eslintPlan = dry.plan.plans.find((p) => p.rel === "src/assets/vite/eslint.config.js");
    assert.equal(eslintPlan?.action, "merge", JSON.stringify(dry.plan.plans.map((p) => `${p.action}:${p.rel}`)));
    assert.ok(eslintPlan.contents.includes('from "../../../eslint.config.guardrails.mjs"'), eslintPlan.contents);

    const applied = runInit(dir, { dryRun: false });
    assert.ok(
      fs.readFileSync(path.join(nested, "eslint.config.js"), "utf8").includes('from "../../../eslint.config.guardrails.mjs"'),
    );
    const nestedPkg = JSON.parse(fs.readFileSync(path.join(nested, "package.json"), "utf8"));
    assert.equal(nestedPkg.scripts["guardrails:check"], "gai check");
    assert.ok(applied.text.includes("src/assets/vite/eslint.config.js"), applied.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.5.2 P0: integrity.base and integrity.strictCi work from guard.config.mjs", async () => {
  const dir = makeTemp("gai-052-integrity-cfg-");
  try {
    initGitRepo(dir);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "ig-cfg", type: "module" }, null, 2));
    fs.writeFileSync(path.join(dir, "src", "app.test.js"), 'test("ok", () => { expect(1).toBe(1); });\n');
    runGit(dir, ["add", "."]);
    runGit(dir, ["commit", "-m", "base"]);

    runGit(dir, ["checkout", "-b", "feat"]);
    const skipCall = ["it", "skip"].join(".");
    fs.writeFileSync(path.join(dir, "src", "app.test.js"), `${skipCall}("bad", () => {});\n`);
    runGit(dir, ["add", "."]);
    runGit(dir, ["commit", "-m", "commit skip"]);

    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      'export default { kind: "ui", stack: "web", integrity: { base: "main", strictCi: true } };\n',
    );
    const loaded = await loadUserConfig(dir);
    assert.equal(loaded.config.integrity?.base, "main");
    assert.equal(loaded.config.integrity?.strictCi, true);
    assert.equal(readConfigSync(dir).config.integrity?.base, "main");
    assert.equal(readConfigSync(dir).config.integrity?.strictCi, true);

    const checkWithCfg = await runCheck(dir, { userConfig: loaded.config });
    assert.equal(checkWithCfg.exitCode, 1, checkWithCfg.text);
    assert.ok(checkWithCfg.text.includes("base=main"), checkWithCfg.text);

    const strictCiFail = runIntegrity(dir, { strictCi: true, env: { CI: "true", bamboo_buildNumber: "7" } });
    assert.equal(strictCiFail.exitCode, 1, strictCiFail.text);
    assert.ok(strictCiFail.text.includes("FAIL  CI environment detected with no base commit"), strictCiFail.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.5.2 P1: committed UI edits fail stale screenshot check with --base even when mtimes are reset", () => {
  const dir = makeTemp("gai-052-stale-base-");
  try {
    initGitRepo(dir);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".guardrails", "evidence"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "App.tsx"), "export const App = () => <div>v1</div>;\n");
    const shotPath = path.join(dir, ".guardrails", "evidence", "app.png");
    fs.writeFileSync(shotPath, makeFakePng());
    runGit(dir, ["add", "."]);
    runGit(dir, ["commit", "-m", "base"], {
      GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
      GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
    });

    runGit(dir, ["checkout", "-b", "ui-update"]);
    fs.writeFileSync(path.join(dir, "src", "App.tsx"), "export const App = () => <div>v2</div>;\n");
    runGit(dir, ["add", "."]);
    runGit(dir, ["commit", "-m", "edit ui"], {
      GIT_AUTHOR_DATE: "2026-01-02T00:00:00Z",
      GIT_COMMITTER_DATE: "2026-01-02T00:00:00Z",
    });

    // Simulate CI checkout resetting file mtimes to identical timestamp
    const now = new Date();
    fs.utimesSync(path.join(dir, "src", "App.tsx"), now, now);
    fs.utimesSync(shotPath, now, now);

    const stale = inspectEvidence(dir, {}, { base: "main", env: {} });
    assert.equal(stale.status, "stale", JSON.stringify(stale));

    // Update screenshot in a newer commit -> fresh
    fs.writeFileSync(shotPath, makeFakePng(400));
    runGit(dir, ["add", "-f", shotPath]);
    runGit(dir, ["commit", "-m", "update screenshot"], {
      GIT_AUTHOR_DATE: "2026-01-03T00:00:00Z",
      GIT_COMMITTER_DATE: "2026-01-03T00:00:00Z",
    });
    const fresh = inspectEvidence(dir, {}, { base: "main", env: {} });
    assert.equal(fresh.status, "fresh", JSON.stringify(fresh));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.5.2 P1: createOxlintConfig accepts guard.config.mjs directly and parity/doctor reject wrong Electron layouts", async () => {
  const dir = makeTemp("gai-052-elec-layout-");
  try {
    fs.mkdirSync(path.join(dir, "src", "electron"), { recursive: true });
    fs.mkdirSync(path.join(dir, "src", "renderer"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "electron", "main.ts"), "export const m = 1;\n");
    fs.writeFileSync(path.join(dir, "src", "electron", "preload.ts"), "export const p = 1;\n");
    fs.writeFileSync(path.join(dir, "src", "renderer", "App.tsx"), "export const App = () => null;\n");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "elec-ox", devDependencies: { electron: "35.0.0", "guard-ai": "0.5.1" } }, null, 2),
    );

    const guardCfg = {
      kind: "ui",
      stack: "electron",
      electronLayout: {
        main: ["src/electron"],
        preload: ["src/electron/preload.ts"],
        renderer: ["src/renderer"],
      },
      ignores: ["**/vendor-custom/**"],
    };
    const oxCfg = createOxlintConfig(guardCfg);
    assert.deepEqual(oxCfg.rules["ui-guardrails/electron-boundary"][1], guardCfg.electronLayout);
    assert.ok(oxCfg.ignorePatterns.includes("**/vendor-custom/**"));

    const required = buildGuardrailsRules({ stackKind: "electron", dirs: guardCfg.electronLayout });
    assert.equal(evaluateOxlintConfig(oxCfg, required, null, dir).ok, true);

    const wrongLayout = { main: ["nope"], preload: ["nope"], renderer: ["nope"] };
    const wrongOx = createOxlintConfig({ stack: "electron", layout: wrongLayout });
    const evalWrong = evaluateOxlintConfig(wrongOx, required, null, dir);
    assert.equal(evalWrong.ok, false);
    assert.ok(evalWrong.reasons.some((r) => r.includes("layout mismatch")), JSON.stringify(evalWrong.reasons));
    assert.ok(validateElectronLayoutPaths(dir, wrongLayout).length === 3);

    runInit(dir, { dryRun: false, stack: "electron" });
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      `export default { kind: "ui", stack: "electron", electronLayout: { main: ["nope"], preload: ["nope"], renderer: ["nope"] } };\n`,
    );
    const loaded = await loadUserConfig(dir);
    const badDoc = runDoctor(dir, loaded.config);
    assert.equal(badDoc.exitCode, 1, badDoc.text);
    assert.ok(badDoc.text.includes("FAIL  electron layout"), badDoc.text);

    const badLint = await runLint(dir, { userConfig: loaded.config });
    assert.equal(badLint.exitCode, 1, badLint.text);
    assert.ok(badLint.text.includes("FAIL  electron layout"), badLint.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.5.2 P1: gai init --strict-react persists flag into existing guard.config.mjs", async () => {
  const dir = makeTemp("gai-052-persist-flag-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "flag-demo", type: "module" }, null, 2));
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      'export default { strictReact: false, kind: "ui", stack: "web", burnIn: false };\n',
    );

    const res = runInit(dir, { dryRun: false, strictReact: true });
    const cfgPlan = res.plan.plans.find((p) => p.rel === "guard.config.mjs");
    assert.equal(cfgPlan?.action, "merge");
    assert.ok(cfgPlan?.note?.includes("strictReact"), cfgPlan?.note);

    const loaded = await loadUserConfig(dir);
    assert.equal(loaded.config.strictReact, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.5.2 P2: openwrt: false is preserved by config loaders and skips openwrt lint", async () => {
  const dir = makeTemp("gai-052-openwrt-");
  try {
    fs.mkdirSync(path.join(dir, "deploy", "openwrt"), { recursive: true });
    fs.mkdirSync(path.join(dir, "pkg", "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "pkg", "src", "m.cpp"), "int main() { return 0; }\n");
    fs.writeFileSync(
      path.join(dir, "deploy", "openwrt", "Makefile"),
      "include $(TOPDIR)/rules.mk\ndefine Package/x\nendef\n",
    );
    fs.writeFileSync(
      path.join(dir, "pkg", "CMakeLists.txt"),
      "cmake_minimum_required(VERSION 3.10)\nproject(x)\nadd_executable(x src/m.cpp)\n",
    );

    fs.writeFileSync(path.join(dir, "guard.config.mjs"), 'export default { kind: "cpp", burnIn: false };\n');
    const onLint = await runLint(dir);
    assert.ok(onLint.text.includes("openwrt"), onLint.text);

    fs.writeFileSync(path.join(dir, "guard.config.mjs"), 'export default { kind: "cpp", openwrt: false, burnIn: false };\n');
    const loaded = await loadUserConfig(dir);
    assert.equal(loaded.config.openwrt, false);
    assert.equal(readConfigSync(dir).config.openwrt, false);

    const offLint = await runLint(dir);
    assert.equal(offLint.exitCode, 0, offLint.text);
    assert.ok(!offLint.text.includes("openwrt"), offLint.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
