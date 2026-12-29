import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadUserConfig, readConfigSync } from "../src/config.mjs";
import { runLint } from "../src/doctor.mjs";
import { runInit } from "../src/init.mjs";
import { detectCiBaseRef, runIntegrity } from "../src/integrity.mjs";
import { isBurnInEnabled } from "../src/telemetry.mjs";
import { parseArgs, resolveInitMode } from "../src/cli-args.mjs";
import { buildWizardDefaults } from "../src/wizard.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI_BIN = path.join(here, "..", "bin", "guard-ai.mjs");

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runGit(cwd, args) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  return res;
}

function initGitRepo(dir) {
  runGit(dir, ["init", "-b", "main"]);
  runGit(dir, ["config", "user.email", "dev@example.com"]);
  runGit(dir, ["config", "user.name", "Dev"]);
}

function runCli(args, cwd) {
  return spawnSync(process.execPath, [CLI_BIN, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" },
  });
}

test("Bug 1: runLint and CLI load spread/imported guard.config.mjs via dynamic import()", async () => {
  const dir = makeTemp("gai-trust-spread-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "spread-demo", type: "module" }, null, 2));
    fs.writeFileSync(path.join(dir, "src", "app.ts"), "export const r = Math.random();\n");
    runInit(dir, { dryRun: false, stack: "web" });

    fs.writeFileSync(path.join(dir, "team.mjs"), "export default { strict: true };\n");
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      'import team from "./team.mjs";\nexport default { ...team, ignores: ["scripts/verify.mjs"] };\n',
    );

    const lint = await runLint(dir);
    assert.equal(lint.exitCode, 1, lint.text);
    assert.ok(lint.text.includes("no-math-random"), lint.text);

    const cli = runCli(["lint", dir], dir);
    assert.equal(cli.status, 1, cli.stdout + cli.stderr);
    assert.ok(cli.stdout.includes("no-math-random"), cli.stdout);

    fs.writeFileSync(path.join(dir, "src", "app.ts"), "export const r = 42;\n");
    const clean = await runLint(dir);
    assert.equal(clean.exitCode, 0, clean.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Bug 2: commented-out options never enable strict/strictReact/burnIn, and URL strings stay intact", async () => {
  const dir = makeTemp("gai-trust-comments-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "comment-demo", type: "module" }, null, 2));
    fs.writeFileSync(path.join(dir, "src", "app.ts"), "export const r = Math.random();\n");
    runInit(dir, { dryRun: false, stack: "web" });

    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      `export default {
  // strict: true,
  /* strictReact: true, */
  // burnIn: false,
  verify: {
    url: "http://127.0.0.1:5470",
  },
};
`,
    );

    const asyncCfg = (await loadUserConfig(dir)).config;
    assert.equal(asyncCfg.strict, undefined);
    assert.equal(asyncCfg.strictReact, undefined);
    assert.equal(asyncCfg.burnIn, undefined);
    assert.equal(asyncCfg.verify?.url, "http://127.0.0.1:5470");

    const syncCfg = readConfigSync(dir).config;
    assert.equal(syncCfg.strict, undefined);
    assert.equal(syncCfg.strictReact, undefined);
    assert.equal(syncCfg.burnIn, undefined);
    assert.equal(syncCfg.verify?.url, "http://127.0.0.1:5470");

    const lint = await runLint(dir);
    assert.equal(lint.exitCode, 0, lint.text);
    assert.equal(isBurnInEnabled(dir, asyncCfg), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Bug 3: integrity catches committed test skips with --base and CI env detection", () => {
  const dir = makeTemp("gai-trust-base-");
  try {
    initGitRepo(dir);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    const skipCall = ["it", "skip"].join(".");
    fs.writeFileSync(path.join(dir, "src", "auth.test.ts"), 'test("ok", () => { expect(1).toBe(1); });\n');
    runGit(dir, ["add", "."]);
    runGit(dir, ["commit", "-m", "base"]);

    runGit(dir, ["checkout", "-b", "feature-clean"]);
    fs.writeFileSync(path.join(dir, "src", "clean.test.ts"), 'test("clean", () => { expect(2).toBe(2); });\n');
    runGit(dir, ["add", "."]);
    runGit(dir, ["commit", "-m", "clean change"]);
    const cleanBase = runIntegrity(dir, { base: "main" });
    assert.equal(cleanBase.exitCode, 0, cleanBase.text);

    runGit(dir, ["checkout", "-b", "feature-bad"]);
    fs.writeFileSync(path.join(dir, "src", "auth.test.ts"), `${skipCall}("broken", () => {});\n`);
    runGit(dir, ["add", "."]);
    runGit(dir, ["commit", "-m", "commit skip"]);

    const withoutBase = runIntegrity(dir, { env: {} });
    assert.equal(withoutBase.exitCode, 0, withoutBase.text);

    const withBase = runIntegrity(dir, { base: "main" });
    assert.equal(withBase.exitCode, 1, withBase.text);
    assert.ok(withBase.text.includes("skipped-or-focused-test") || withBase.text.includes(skipCall), withBase.text);
    assert.ok(withBase.text.includes("base=main"), withBase.text);

    const cli = runCli(["integrity", dir, "--base", "main"], dir);
    assert.equal(cli.status, 1, cli.stdout + cli.stderr);
    assert.ok(cli.stdout.includes("base=main"), cli.stdout);

    const detected = detectCiBaseRef(dir, { GITHUB_ACTIONS: "true", GITHUB_BASE_REF: "main", GITHUB_WORKSPACE: dir });
    assert.deepEqual(detected, { ref: "main", source: "GITHUB_BASE_REF" });

    const ciRun = runIntegrity(dir, { env: { GITHUB_ACTIONS: "true", GITHUB_BASE_REF: "main", GITHUB_WORKSPACE: dir } });
    assert.equal(ciRun.exitCode, 1, ciRun.text);

    const unrelated = detectCiBaseRef(dir, {
      GITHUB_ACTIONS: "true",
      GITHUB_BASE_REF: "main",
      GITHUB_WORKSPACE: path.join(dir, "other-workspace"),
    });
    assert.equal(unrelated, null);

    const unrelatedRun = runIntegrity(dir, {
      env: { GITHUB_ACTIONS: "true", GITHUB_BASE_REF: "main", GITHUB_WORKSPACE: path.join(dir, "other-workspace") },
    });
    assert.equal(unrelatedRun.exitCode, 0, unrelatedRun.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Bug 4: integrity scans untracked test, source, and C++ files while allowing clean tests and binaries", () => {
  const dir = makeTemp("gai-trust-untracked-");
  try {
    initGitRepo(dir);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "index.ts"), "export const ok = true;\n");
    runGit(dir, ["add", "."]);
    runGit(dir, ["commit", "-m", "init"]);

    const skipCall = ["it", "skip"].join(".");
    const badTest = path.join(dir, "src", "new.test.ts");
    fs.writeFileSync(badTest, `${skipCall}("todo", () => {});\n`);
    const skipRes = runIntegrity(dir, { env: {} });
    assert.equal(skipRes.exitCode, 1, skipRes.text);
    assert.ok(skipRes.findings.some((f) => f.kind === "skipped-or-focused-test"), skipRes.text);
    fs.rmSync(badTest);

    const tsIgnore = ["@", "ts-ignore"].join("");
    const badSrc = path.join(dir, "src", "new.ts");
    fs.writeFileSync(badSrc, `// ${tsIgnore}\nexport const x: number = "a";\n`);
    const supRes = runIntegrity(dir, { env: {} });
    assert.equal(supRes.exitCode, 1, supRes.text);
    assert.ok(supRes.findings.some((f) => f.kind === "bare-suppression"), supRes.text);
    fs.rmSync(badSrc);

    const nolintTok = ["NO", "LINT"].join("");
    const badCpp = path.join(dir, "src", "foo.cpp");
    fs.writeFileSync(badCpp, `int x = 1; // ${nolintTok}\n`);
    const cppRes = runIntegrity(dir, { env: {} });
    assert.equal(cppRes.exitCode, 1, cppRes.text);
    assert.ok(cppRes.text.includes(nolintTok), cppRes.text);
    fs.rmSync(badCpp);

    fs.writeFileSync(path.join(dir, "src", "ok.test.ts"), 'test("fine", () => { expect(1).toBe(1); });\n');
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    fs.writeFileSync(path.join(dir, "src", "shot.png"), pngBytes);
    const okRes = runIntegrity(dir, { env: {} });
    assert.equal(okRes.exitCode, 0, okRes.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Bug 16: integrity fails loudly on missing base ref and shallow clone without merge-base", () => {
  const origin = makeTemp("gai-trust-origin-");
  const shallow = makeTemp("gai-trust-shallow-");
  try {
    initGitRepo(origin);
    fs.writeFileSync(path.join(origin, "a.txt"), "base\n");
    runGit(origin, ["add", "."]);
    runGit(origin, ["commit", "-m", "c1"]);

    runGit(origin, ["checkout", "-b", "feature"]);
    fs.writeFileSync(path.join(origin, "b.txt"), "feat1\n");
    runGit(origin, ["add", "."]);
    runGit(origin, ["commit", "-m", "f1"]);
    fs.writeFileSync(path.join(origin, "b.txt"), "feat2\n");
    runGit(origin, ["add", "."]);
    runGit(origin, ["commit", "-m", "f2"]);

    runGit(origin, ["checkout", "main"]);
    fs.writeFileSync(path.join(origin, "a.txt"), "main2\n");
    runGit(origin, ["add", "."]);
    runGit(origin, ["commit", "-m", "m2"]);

    const missing = runIntegrity(origin, { base: "does-not-exist" });
    assert.equal(missing.exitCode, 1, missing.text);
    assert.ok(missing.text.includes("not found"), missing.text);

    const originUrl = pathToFileURL(origin).href;
    fs.rmSync(shallow, { recursive: true, force: true });
    const cloneRes = spawnSync("git", ["clone", "--depth", "1", "--branch", "feature", originUrl, shallow], {
      encoding: "utf8",
    });
    assert.equal(cloneRes.status, 0, cloneRes.stderr || cloneRes.stdout);
    runGit(shallow, ["fetch", "--depth", "1", "origin", "main:refs/remotes/origin/main"]);

    const revCheck = spawnSync("git", ["rev-parse", "--verify", "origin/main"], { cwd: shallow, encoding: "utf8" });
    assert.equal(revCheck.status, 0, "origin/main must exist to exercise merge-base failure");

    const mbCheck = spawnSync("git", ["merge-base", "origin/main", "HEAD"], { cwd: shallow, encoding: "utf8" });
    assert.notEqual(mbCheck.status, 0, "merge-base must fail in depth-1 diverged clone");

    const res = runIntegrity(shallow, { base: "origin/main" });
    assert.equal(res.exitCode, 1, res.text);
    assert.ok(res.text.includes("merge-base"), res.text);
    assert.ok(/shallow clone|fetch-depth: 0/i.test(res.text), res.text);
  } finally {
    fs.rmSync(origin, { recursive: true, force: true });
    fs.rmSync(shallow, { recursive: true, force: true });
  }
});

test("Bug 5: non-interactive bare gai prints help and init requires --yes to write files", () => {
  const emptyDir = makeTemp("gai-trust-empty-");
  const demoDir = makeTemp("gai-trust-write-");
  try {
    const bare = runCli([], emptyDir);
    assert.equal(bare.status, 0, bare.stdout + bare.stderr);
    assert.ok(bare.stdout.includes("Usage:"), bare.stdout);
    assert.deepEqual(fs.readdirSync(emptyDir), []);

    const initNoYes = runCli(["init"], emptyDir);
    assert.equal(initNoYes.status, 1, initNoYes.stdout + initNoYes.stderr);
    assert.ok(initNoYes.stderr.includes("--yes"), initNoYes.stderr);
    assert.deepEqual(fs.readdirSync(emptyDir), []);

    const initFlagNoYes = runCli(["init", "--compact"], emptyDir);
    assert.equal(initFlagNoYes.status, 1, initFlagNoYes.stdout + initFlagNoYes.stderr);
    assert.ok(initFlagNoYes.stderr.includes("--yes"), initFlagNoYes.stderr);
    assert.deepEqual(fs.readdirSync(emptyDir), []);

    const dry = runCli(["init", "--dry-run"], emptyDir);
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.ok(dry.stdout.includes("dry-run:"), dry.stdout);
    assert.deepEqual(fs.readdirSync(emptyDir), []);

    fs.mkdirSync(path.join(demoDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(demoDir, "package.json"), JSON.stringify({ name: "write-demo" }, null, 2));
    const write = runCli(["init", "--yes", "--compact"], demoDir);
    assert.equal(write.status, 0, write.stdout + write.stderr);
    assert.ok(fs.existsSync(path.join(demoDir, "guard.config.mjs")));
    assert.ok(fs.readFileSync(path.join(demoDir, "AGENTS.md"), "utf8").includes("(compact)"));
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
    fs.rmSync(demoDir, { recursive: true, force: true });
  }
});

test("Bug 6: flags pre-fill the wizard in interactive terminals and only --yes skips confirmation", () => {
  assert.equal(resolveInitMode(parseArgs(["node", "gai", "init", "--compact"]), true), "wizard");
  assert.equal(
    resolveInitMode(parseArgs(["node", "gai", "init", "--strict-react", "--stack", "electron", "--tools", "cursor"]), true),
    "wizard",
  );
  assert.equal(resolveInitMode(parseArgs(["node", "gai", "init", "--compact", "--yes"]), true), "write");
  assert.equal(resolveInitMode(parseArgs(["node", "gai", "init", "--compact", "--dry-run"]), true), "dry-run");
  assert.equal(resolveInitMode(parseArgs(["node", "gai"]), false), "help");
  assert.equal(resolveInitMode(parseArgs(["node", "gai"]), true), "wizard");

  const dir = makeTemp("gai-trust-prefill-");
  try {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "prefill-demo" }, null, 2));
    const defaults = buildWizardDefaults(dir, {
      stack: "electron",
      tools: "cursor,claude",
      strictReact: true,
      burnIn: false,
      compactAgents: true,
      force: true,
    });
    assert.equal(defaults.stack, "electron");
    assert.deepEqual(defaults.tools, ["cursor", "claude"]);
    assert.equal(defaults.strictReact, true);
    assert.equal(defaults.burnIn, false);
    assert.equal(defaults.compactAgents, true);
    assert.equal(defaults.force, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
