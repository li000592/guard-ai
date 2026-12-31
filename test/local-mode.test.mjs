import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runDoctor } from "../src/doctor.mjs";
import { findGitExcludePath, runInit } from "../src/init.mjs";
import { loadUserConfig } from "../src/config.mjs";
import { parseArgs } from "../src/cli-args.mjs";
import { buildWizardDefaults } from "../src/wizard.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, "..");
const binPath = path.join(pkgRoot, "bin", "guard-ai.mjs");

function mkTmp(prefix = "gai-local-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(root, rel, contents) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, contents);
}

function git(cwd, args) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
  return res.stdout;
}

function initGitRepo(root) {
  git(root, ["init", "-b", "main"]);
  git(root, ["config", "user.email", "test@example.com"]);
  git(root, ["config", "user.name", "Test"]);
  git(root, ["config", "commit.gpgsign", "false"]);
  git(root, ["commit", "--allow-empty", "-m", "init"]);
}

function runCli(cwd, args) {
  return spawnSync(process.execPath, [binPath, ...args], { cwd, encoding: "utf8" });
}

test("--local leaves tracked files untouched, keeps git status empty, is idempotent, and passes doctor", async () => {
  const dir = mkTmp();
  try {
    writeFile(
      dir,
      "package.json",
      JSON.stringify({ name: "demo", type: "module", dependencies: { react: "^19.0.0" } }, null, 2) + "\n",
    );
    writeFile(dir, ".gitignore", "node_modules/\n");
    writeFile(dir, "eslint.config.js", "export default [\n  { rules: {} },\n];\n");
    writeFile(dir, "AGENTS.md", "# Existing Repo Rules\n");
    writeFile(dir, ".github/workflows/ci.yml", "name: CI\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps: []\n");
    writeFile(dir, "src/App.jsx", "export function App() { return <div>ok</div>; }\n");
    initGitRepo(dir);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-m", "initial project"]);

    const excludePath = findGitExcludePath(dir);
    assert.ok(excludePath, "expected git exclude path");
    writeFile(dir, path.relative(dir, excludePath), "# custom user rule\nmy-scratch.tmp\n");

    const origPkg = fs.readFileSync(path.join(dir, "package.json"), "utf8");
    const origGitignore = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
    const origEslint = fs.readFileSync(path.join(dir, "eslint.config.js"), "utf8");
    const origAgents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");

    const init1 = runCli(dir, ["init", "--yes", "--local", "--tools", "antigravity"]);
    assert.equal(init1.status, 0, init1.stdout + init1.stderr);
    assert.match(init1.stdout, /local: true/);

    assert.equal(fs.readFileSync(path.join(dir, "package.json"), "utf8"), origPkg);
    assert.equal(fs.readFileSync(path.join(dir, ".gitignore"), "utf8"), origGitignore);
    assert.equal(fs.readFileSync(path.join(dir, "eslint.config.js"), "utf8"), origEslint);
    assert.equal(fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8"), origAgents);
    assert.equal(fs.existsSync(path.join(dir, ".github/workflows/ui-guardrails.yml")), false);
    assert.equal(fs.existsSync(path.join(dir, "guard.config.mjs")), true);
    assert.equal(fs.existsSync(path.join(dir, "eslint.config.guardrails.mjs")), true);
    assert.equal(fs.existsSync(path.join(dir, "scripts/verify.mjs")), true);
    assert.equal(fs.existsSync(path.join(dir, ".guardrails/manifest.json")), true);

    assert.equal(git(dir, ["status", "--short"]).trim(), "", "git status must be completely clean in --local mode");
    assert.equal(git(dir, ["diff"]).trim(), "", "git diff must be empty in --local mode");

    const exclude1 = fs.readFileSync(excludePath, "utf8");
    assert.match(exclude1, /my-scratch\.tmp/);
    assert.match(exclude1, /# guard-ai:local:start/);
    assert.match(exclude1, /\/\.guardrails\//);
    assert.match(exclude1, /\/guard\.config\.mjs/);
    assert.doesNotMatch(exclude1, /\/AGENTS\.md/, "tracked AGENTS.md must not be listed in info/exclude");

    const loaded = await loadUserConfig(dir);
    assert.equal(loaded.config.local, true);

    const doc = await runDoctor(dir, { userConfig: loaded.config });
    assert.equal(doc.exitCode, 0, doc.text);
    assert.match(doc.text, /PASS\s+local mode/);
    assert.match(doc.text, /WARN\s+AGENTS\.md.*local mode/);
    assert.match(doc.text, /PASS\s+guard-ai dependency.*optional in local mode/);
    assert.match(doc.text, /PASS\s+script guardrails:check.*optional in local mode/);
    assert.match(doc.text, /PASS\s+CI guardrails check.*optional in local mode/);

    // Second run must be idempotent
    const init2 = runInit(dir, { local: true, tools: ["antigravity"], userConfig: loaded.config });
    assert.equal(fs.readFileSync(excludePath, "utf8"), exclude1);
    assert.equal(git(dir, ["status", "--short"]).trim(), "");
    assert.ok(init2.plan.plans.some((p) => p.kind === "git-exclude" && p.action === "unchanged"));

    // Switching back with --no-local removes only guard-ai's block from info/exclude
    const initOff = runCli(dir, ["init", "--yes", "--no-local", "--tools", "antigravity"]);
    assert.equal(initOff.status, 0, initOff.stdout + initOff.stderr);
    const excludeAfter = fs.readFileSync(excludePath, "utf8");
    assert.match(excludeAfter, /my-scratch\.tmp/);
    assert.doesNotMatch(excludeAfter, /# guard-ai:local:start/);
    assert.equal(fs.existsSync(path.join(dir, ".github/workflows/ui-guardrails.yml")), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("--local excludes newly created files in nested subdirectories and scopes markers", () => {
  const repo = mkTmp("gai-local-sub-");
  try {
    initGitRepo(repo);
    const sub = path.join(repo, "apps", "ui");
    writeFile(
      sub,
      "package.json",
      JSON.stringify({ name: "ui", type: "module", dependencies: { react: "^19.0.0" } }, null, 2) + "\n",
    );
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-m", "add nested ui"]);

    const res = runCli(sub, ["init", "--yes", "--local", "--tools", "antigravity"]);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.equal(git(repo, ["status", "--short"]).trim(), "");

    const excludePath = findGitExcludePath(sub);
    assert.ok(excludePath);
    const excludeText = fs.readFileSync(excludePath, "utf8");
    assert.match(excludeText, /# guard-ai:local:start \(apps\/ui\)/);
    assert.match(excludeText, /\/apps\/ui\/\.guardrails\//);
    assert.match(excludeText, /\/apps\/ui\/AGENTS\.md/);
    assert.match(excludeText, /\/apps\/ui\/guard\.config\.mjs/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("parseArgs and wizard defaults honor --local, --no-local, and config.local", () => {
  assert.equal(parseArgs(["node", "gai", "init", "--local"]).local, true);
  assert.equal(parseArgs(["node", "gai", "init", "--no-local"]).local, false);
  assert.equal(parseArgs(["node", "gai", "init"]).local, undefined);

  const dir = mkTmp("gai-local-wiz-");
  try {
    writeFile(dir, "package.json", JSON.stringify({ name: "w", type: "module" }) + "\n");
    writeFile(dir, "guard.config.mjs", "export default { local: true };\n");
    assert.equal(buildWizardDefaults(dir).local, true);
    assert.equal(buildWizardDefaults(dir, { local: false }).local, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
