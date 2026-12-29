import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadUserConfig } from "../src/config.mjs";
import { runBaseline, runDoctor } from "../src/doctor.mjs";
import { runInit } from "../src/init.mjs";
import { runIntegrity } from "../src/integrity.mjs";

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

test("0.5.1 regression: init no longer copies eslint-plugin-ui-guardrails.mjs and integrity ignores .guardrails/**", () => {
  const dir = makeTemp("gai-051-plugin-");
  try {
    initGitRepo(dir);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "fresh-demo", type: "module" }, null, 2));
    fs.writeFileSync(path.join(dir, "src", "app.js"), "export const x = 1;\n");
    runGit(dir, ["add", "."]);
    runGit(dir, ["commit", "-m", "base"]);

    runInit(dir, { dryRun: false, stack: "web" });
    assert.equal(fs.existsSync(path.join(dir, ".guardrails", "eslint-plugin-ui-guardrails.mjs")), false);

    // Even if a legacy .guardrails/*.mjs file with a bare suppression exists untracked, integrity skips .guardrails/**
    const tsIgnore = ["@", "ts-ignore"].join("");
    fs.writeFileSync(path.join(dir, ".guardrails", "legacy.mjs"), `// ${tsIgnore}\nexport const legacy = 1;\n`);
    const integ = runIntegrity(dir, { env: {} });
    assert.equal(integ.exitCode, 0, integ.text);
    assert.equal(integ.fail, 0, integ.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.5.1 CI warning: integrity warns when CI env is detected without a base ref", () => {
  const dir = makeTemp("gai-051-ci-warn-");
  try {
    initGitRepo(dir);
    fs.writeFileSync(path.join(dir, "a.js"), "export const a = 1;\n");
    runGit(dir, ["add", "."]);
    runGit(dir, ["commit", "-m", "base"]);

    const bamboo = runIntegrity(dir, { env: { CI: "true", bamboo_buildNumber: "42" } });
    assert.equal(bamboo.exitCode, 0, bamboo.text);
    assert.equal(bamboo.warn, 1, bamboo.text);
    assert.ok(bamboo.text.includes("WARN") && bamboo.text.includes("--base"), bamboo.text);

    const local = runIntegrity(dir, { env: {} });
    assert.equal(local.exitCode, 0, local.text);
    assert.equal(local.warn, 0, local.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.5.1 Bug 11: verify:doctor script uses verify.doctorCmd when configured", () => {
  const dir = makeTemp("gai-051-doctorcmd-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "doccmd-demo", type: "module" }, null, 2));
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      'export default { kind: "ui", stack: "web", burnIn: false, verify: { doctorCmd: "npm run verify" } };\n',
    );
    runInit(dir, { dryRun: false });
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    assert.equal(pkg.scripts["verify:doctor"], "npm run verify");
    assert.equal(fs.existsSync(path.join(dir, "scripts", "verify.mjs")), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.5.1 Bug 8: doctor warns on unknown config keys with closest-match suggestion", async () => {
  const dir = makeTemp("gai-051-typo-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "typo-demo", type: "module" }, null, 2));
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      'export default { stirct: true, kind: "ui", stack: "web", burnIn: false };\n',
    );
    const loaded = await loadUserConfig(dir);
    assert.equal(loaded.warnings.length, 1);
    assert.ok(loaded.warnings[0].includes("stirct") && loaded.warnings[0].includes("strict"), loaded.warnings[0]);

    const doc = runDoctor(dir, loaded.config, loaded.warnings);
    assert.ok(doc.text.includes("WARN  config key") && doc.text.includes("stirct"), doc.text);

    const cli = runCli(["doctor", dir], dir);
    assert.ok(cli.stdout.includes("stirct") && cli.stdout.includes("did you mean 'strict'"), cli.stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.5.1 Bug 15: gai baseline uses configured strictness instead of forcing strict: true", async () => {
  const dir = makeTemp("gai-051-baseline-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "base-demo", type: "module" }, null, 2));
    fs.writeFileSync(path.join(dir, "src", "a.js"), 'export const x = JSON.parse("1");\n');
    runInit(dir, { dryRun: false, stack: "web" });

    const defaultRes = await runBaseline(dir);
    assert.equal(defaultRes.baseline.strict, false);
    assert.equal(defaultRes.baseline.total, 0);

    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      'export default { kind: "ui", stack: "web", strict: true, burnIn: false, ignores: ["scripts/verify.mjs"] };\n',
    );
    const strictRes = await runBaseline(dir);
    assert.equal(strictRes.baseline.strict, true);
    assert.ok(strictRes.baseline.total >= 1, JSON.stringify(strictRes.baseline));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
