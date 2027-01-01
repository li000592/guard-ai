import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { COMMANDS } from "../src/cli-help.mjs";

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(REPO_ROOT, "bin", "guard-ai.mjs");

function runCli(args, cwd = REPO_ROOT) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: "utf8",
  });
}

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("top-level and every subcommand --help are layered and include Examples", () => {
  const top = runCli(["--help"]);
  assert.equal(top.status, 0, top.stderr);
  assert.match(top.stdout, /Examples:/);
  assert.match(top.stdout, /gai <command> --help/);
  assert.match(top.stdout, /--target/);
  assert.match(top.stdout, /--msg/);

  for (const cmd of COMMANDS) {
    const res = runCli([cmd, "--help"]);
    assert.equal(res.status, 0, `${cmd} --help failed: ${res.stderr}`);
    assert.match(res.stdout, new RegExp(`Usage:\\s+gai ${cmd}\\b`), `missing Usage for ${cmd}`);
    assert.match(res.stdout, /Examples:/, `missing Examples for ${cmd}`);
    assert.ok(res.stdout.length < top.stdout.length, `${cmd} --help should be shorter than full manual`);
  }
});

test("unknown commands and missing flag values fail fast with suggestions and examples", () => {
  const typo = runCli(["chck"]);
  assert.equal(typo.status, 2);
  assert.match(typo.stderr, /Unknown command: chck/);
  assert.match(typo.stderr, /did you mean 'check'\?/);
  assert.match(typo.stderr, /Available commands:/);

  const missingLevel = runCli(["init", "--level"]);
  assert.equal(missingLevel.status, 2);
  assert.match(missingLevel.stderr, /essential \| recommended \| strict/);

  const missingTools = runCli(["init", "--tools"]);
  assert.equal(missingTools.status, 2);
  assert.match(missingTools.stderr, /antigravity,cursor,claude,copilot/);

  const missingEvent = runCli(["log"]);
  assert.equal(missingEvent.status, 2);
  assert.match(missingEvent.stderr, /--event is required/);
  assert.match(missingEvent.stderr, /Example: gai log --event catch/);
});

test("burn-in reset --dry-run and status --json work without destructive side effects", () => {
  const dir = makeTemp("gai-cli-burnin-");
  try {
    const gDir = path.join(dir, ".guardrails");
    fs.mkdirSync(gDir, { recursive: true });
    const logPath = path.join(gDir, "log.jsonl");
    fs.writeFileSync(logPath, `${JSON.stringify({ ts: "2027-01-01T00:00:00Z", event: "note", msg: "keep" })}\n`);

    const status = runCli(["burn-in", dir, "status", "--json"]);
    assert.equal(status.status, 0, status.stderr);
    const statusJson = JSON.parse(status.stdout);
    assert.equal(statusJson.command, "burn-in");
    assert.equal(statusJson.mode, "status");
    assert.equal(typeof statusJson.enabled, "boolean");

    const dryReset = runCli(["burn-in", dir, "reset", "--dry-run", "--json"]);
    assert.equal(dryReset.status, 0, dryReset.stderr);
    const dryJson = JSON.parse(dryReset.stdout);
    assert.equal(dryJson.dryRun, true);
    assert.equal(dryJson.wouldRemove, 1);
    assert.equal(fs.existsSync(logPath), true, "dry-run must preserve log.jsonl");

    const realReset = runCli(["burn-in", dir, "reset", "--json"]);
    assert.equal(realReset.status, 0, realReset.stderr);
    assert.equal(JSON.parse(realReset.stdout).removed, true);
    assert.equal(fs.existsSync(logPath), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("hook status --json and uninstall --dry-run preview safely without removing hook", () => {
  const dir = makeTemp("gai-cli-hook-");
  try {
    spawnSync("git", ["init"], { cwd: dir, encoding: "utf8" });
    const install = runCli(["hook", dir, "install"]);
    assert.equal(install.status, 0, install.stdout + install.stderr);

    const status = runCli(["hook", dir, "status", "--json"]);
    assert.equal(status.status, 0, status.stderr);
    const statusJson = JSON.parse(status.stdout);
    assert.equal(statusJson.command, "hook");
    assert.equal(statusJson.installed, true);
    assert.ok(statusJson.hookPath);

    const dryUninstall = runCli(["hook", dir, "uninstall", "--dry-run", "--json"]);
    assert.equal(dryUninstall.status, 0, dryUninstall.stderr);
    const dryJson = JSON.parse(dryUninstall.stdout);
    assert.equal(dryJson.dryRun, true);
    assert.equal(dryJson.installed, true);

    const afterDry = runCli(["hook", dir, "status", "--json"]);
    assert.equal(JSON.parse(afterDry.stdout).installed, true, "dry-run must keep hook installed");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
