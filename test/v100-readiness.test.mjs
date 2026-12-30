import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runDoctor } from "../src/doctor.mjs";
import { formatBurnInHint } from "../src/telemetry.mjs";

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(REPO_ROOT, "bin", "guard-ai.mjs");

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runCli(args, cwd = REPO_ROOT) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: "utf8",
  });
}

test("CLI returns exit code 2 for invalid flags, missing values, and unknown commands", () => {
  const badFlag = runCli(["integrity", "--definitely-unknown-flag"]);
  assert.equal(badFlag.status, 2, badFlag.stdout + badFlag.stderr);
  assert.match(badFlag.stderr, /Unknown argument/);

  const badCmd = runCli(["not-a-command"]);
  assert.equal(badCmd.status, 2, badCmd.stdout + badCmd.stderr);
  assert.match(badCmd.stderr, /Unknown command/);

  const missingBase = runCli(["integrity", "--base"]);
  assert.equal(missingBase.status, 2, missingBase.stdout + missingBase.stderr);
  assert.match(missingBase.stderr, /--base requires/);

  const missingEvent = runCli(["log"]);
  assert.equal(missingEvent.status, 2, missingEvent.stdout + missingEvent.stderr);
  assert.match(missingEvent.stderr, /--event is required/);

  const help = runCli(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Exit codes:/);
  assert.match(help.stdout, /--json/);
});

test("gai integrity --json, lint --json, and check --json emit consistent JSON shape", () => {
  const dir = makeTemp("gai-v100-json-");
  try {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "json-demo" }, null, 2));

    const intRes = runCli(["integrity", dir, "--json"]);
    assert.equal(intRes.status, 0, intRes.stdout + intRes.stderr);
    const intJson = JSON.parse(intRes.stdout);
    assert.equal(intJson.command, "integrity");
    assert.equal(intJson.ok, true);
    assert.equal(intJson.exitCode, 0);
    assert.equal(typeof intJson.summary.fail, "number");
    assert.equal(typeof intJson.summary.warn, "number");
    assert.ok(Array.isArray(intJson.findings));

    const lintRes = runCli(["lint", dir, "--json"]);
    assert.equal(lintRes.status, 1, lintRes.stdout + lintRes.stderr);
    const lintJson = JSON.parse(lintRes.stdout);
    assert.equal(lintJson.command, "lint");
    assert.equal(lintJson.ok, false);
    assert.equal(lintJson.exitCode, 1);
    assert.ok(lintJson.summary.fail >= 1);
    assert.equal(typeof lintJson.summary.warn, "number");
    assert.ok(Array.isArray(lintJson.findings));

    const checkRes = runCli(["check", dir, "--json", "--skip", "integrity"]);
    assert.equal(checkRes.status, 1, checkRes.stdout + checkRes.stderr);
    const checkJson = JSON.parse(checkRes.stdout);
    assert.equal(checkJson.command, "check");
    assert.equal(checkJson.ok, false);
    assert.equal(checkJson.exitCode, 1);
    assert.ok(checkJson.summary.fail >= 1);
    assert.equal(typeof checkJson.summary.warn, "number");
    assert.ok(Array.isArray(checkJson.findings));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("formatBurnInHint reports clean (N baselined) on ratchet pass and hit on new failures", () => {
  const dir = makeTemp("gai-v100-burnin-");
  try {
    const legacyRules = [{ ruleId: "ui-guardrails/no-danger", severity: "error", count: 3 }];

    const baselinedPass = formatBurnInHint(dir, true, legacyRules, { baselined: 3, exitCode: 0 });
    assert.match(baselinedPass, /burn-in: clean \(3 baselined\)/);
    assert.doesNotMatch(baselinedPass, /hit /);

    const newFail = formatBurnInHint(dir, true, legacyRules, { baselined: 3, exitCode: 1 });
    assert.match(newFail, /burn-in: hit ui-guardrails\/no-danger \(3\)/);
    assert.doesNotMatch(newFail, /clean \(3 baselined\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("doctor emits non-blocking WARN for Copilot placement when root !== gitRoot", () => {
  const repo = makeTemp("gai-v100-monorepo-");
  const pkg = path.join(repo, "apps", "web");
  try {
    spawnSync("git", ["init"], { cwd: repo, encoding: "utf8" });
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "web-subpkg" }, null, 2));

    const res = runDoctor(pkg, { tools: ["copilot"] });
    const row = res.rows.find((r) => r.label === "Copilot placement");
    assert.ok(row, `expected Copilot placement WARN row, got:\n${res.text}`);
    assert.equal(row.status, "WARN");
    assert.match(row.detail, /repo root/i);
    assert.match(row.detail, /\.github\//);

    const rootRes = runDoctor(repo, { tools: ["copilot"] });
    assert.equal(
      rootRes.rows.find((r) => r.label === "Copilot placement"),
      undefined,
      "should not warn when root === gitRoot",
    );
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
