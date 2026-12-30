import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isBurnInEnabled, logFilePath, setBurnIn } from "../src/telemetry.mjs";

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

test("gai lint --no-burn-in on a clean dir creates no .guardrails/log.jsonl and prints no burn-in line", () => {
  const dir = makeTemp("gai-no-burn-in-lint-");
  try {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "demo" }, null, 2));
    const res = runCli(["lint", dir, "--no-burn-in"]);
    assert.equal(fs.existsSync(path.join(dir, ".guardrails")), false);
    assert.equal(fs.existsSync(logFilePath(dir)), false);
    assert.doesNotMatch(res.stdout, /^burn-in:/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("gai check --no-burn-in and gai integrity --no-burn-in create no .guardrails/log.jsonl and print no burn-in line", () => {
  for (const cmd of ["check", "integrity"]) {
    const dir = makeTemp(`gai-no-burn-in-${cmd}-`);
    try {
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "demo" }, null, 2));
      const res = runCli([cmd, dir, "--no-burn-in"]);
      assert.equal(fs.existsSync(path.join(dir, ".guardrails")), false, `${cmd} created .guardrails/`);
      assert.equal(fs.existsSync(logFilePath(dir)), false, `${cmd} created log.jsonl`);
      assert.doesNotMatch(res.stdout, /^burn-in:/m, `${cmd} printed burn-in line:\n${res.stdout}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("isBurnInEnabled honors explicit CLI override over userConfig and manifest", () => {
  const dir = makeTemp("gai-burn-in-override-");
  try {
    assert.equal(isBurnInEnabled(dir, { burnIn: true }, false), false);
    assert.equal(isBurnInEnabled(dir, { burnIn: false }, true), true);
    assert.equal(isBurnInEnabled(dir, { burnIn: true }, undefined), true);
    assert.equal(isBurnInEnabled(dir, { burnIn: false }, undefined), false);
    assert.equal(isBurnInEnabled(dir, undefined, false), false);
    assert.equal(isBurnInEnabled(dir, undefined, undefined), true);

    setBurnIn(dir, false);
    assert.equal(isBurnInEnabled(dir, {}, undefined), false);
    assert.equal(isBurnInEnabled(dir, {}, true), true);
    assert.equal(isBurnInEnabled(dir, {}, false), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI --no-burn-in overrides guard.config.mjs burnIn: true and --burn-in overrides burnIn: false", () => {
  const dir = makeTemp("gai-burn-in-cli-cfg-");
  try {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "demo" }, null, 2));
    fs.writeFileSync(path.join(dir, "guard.config.mjs"), "export default { burnIn: true };\n");

    const offRes = runCli(["integrity", dir, "--no-burn-in"]);
    assert.equal(fs.existsSync(path.join(dir, ".guardrails")), false);
    assert.doesNotMatch(offRes.stdout, /^burn-in:/m);

    const statusOff = runCli(["burn-in", dir, "status", "--no-burn-in"]);
    assert.equal(statusOff.status, 0);
    assert.match(statusOff.stdout, /burn-in mode: OFF/);

    const logOff = runCli(["log", dir, "--event", "note", "--msg", "skip", "--no-burn-in"]);
    assert.equal(logOff.status, 0);
    assert.match(logOff.stdout, /Skipped: burn-in mode is OFF/);
    assert.equal(fs.existsSync(logFilePath(dir)), false);

    fs.writeFileSync(path.join(dir, "guard.config.mjs"), "export default { burnIn: false };\n");
    const statusOn = runCli(["burn-in", dir, "status", "--burn-in"]);
    assert.equal(statusOn.status, 0);
    assert.match(statusOn.stdout, /burn-in mode: ON/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
