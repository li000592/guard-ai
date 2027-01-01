import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LEARNED_END,
  LEARNED_START,
  MAX_LEARNED_BULLETS,
  buildLearnDigest,
  captureHookEvent,
  countLearnedBullets,
  formatLearnDigest,
  upsertLearnedBullets,
} from "../src/learn.mjs";
import { runDoctor } from "../src/doctor.mjs";
import { runInit } from "../src/init.mjs";
import { appendAutoLog, appendLog, formatReport, readLogs } from "../src/telemetry.mjs";

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(REPO_ROOT, "bin", "guard-ai.mjs");

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("captureHookEvent parses Cursor/Claude stdin JSON, deduplicates per session, and respects burn-in off", () => {
  const dir = makeTemp("gai-hook-");
  try {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "hook-demo" }));
    appendAutoLog(dir, { cmd: "lint", exitCode: 1, rules: [{ ruleId: "ui-guardrails/no-raw-timers", severity: "error" }] }, true);

    const first = captureHookEvent(dir, {
      event: "stop",
      stdinText: JSON.stringify({ session_id: "sess-1", status: "completed" }),
      burnIn: true,
    });
    assert.equal(first.ok, true);
    assert.equal(first.skipped, false);
    assert.equal(first.record.source, "hook");
    assert.equal(first.record.sessionId, "sess-1");
    assert.deepEqual(first.record.failedCmds, ["lint (exit 1)"]);

    // Same session + signature deduplicates cleanly
    const dup = captureHookEvent(dir, {
      event: "stop",
      stdinText: JSON.stringify({ session_id: "sess-1", status: "completed" }),
      burnIn: true,
    });
    assert.equal(dup.skipped, true);

    // Invalid JSON still captures gracefully without failing
    const badJson = captureHookEvent(dir, {
      event: "session-end",
      stdinText: "{not valid json",
      burnIn: true,
    });
    assert.equal(badJson.ok, true);
    assert.equal(badJson.skipped, false);

    // Burn-in OFF skips writing
    const offRes = captureHookEvent(dir, {
      event: "stop",
      stdinText: JSON.stringify({ session_id: "sess-2" }),
      burnIn: false,
    });
    assert.equal(offRes.skipped, true);

    const entries = readLogs(dir);
    assert.equal(entries.filter((e) => e.source === "hook").length, 2);
    assert.equal(entries.filter((e) => e.source === "auto").length, 1);
    assert.equal(entries.filter((e) => e.source === "manual").length, 0);
    assert.match(formatReport(dir), /hook captures: 2/);

    // CLI learn --capture never fails an editor session
    const cliRes = spawnSync(process.execPath, [BIN, "learn", dir, "--capture", "--event", "stop", "--json"], {
      cwd: REPO_ROOT,
      input: JSON.stringify({ conversation_id: "conv-9", reason: "end_turn" }),
      encoding: "utf8",
    });
    assert.equal(cliRes.status, 0, cliRes.stdout + cliRes.stderr);
    const parsed = JSON.parse(cliRes.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.record.sessionId, "conv-9");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("upsertLearnedBullets stays isolated outside ui-guardrails block, deduplicates, enforces cap, and doctor warns on overflow", () => {
  const dir = makeTemp("gai-learned-");
  try {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "learn-demo", scripts: { dev: "vite" } }));
    runInit(dir, { dryRun: false, stack: "web" });

    const beforeAgents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    const uiBlockStart = beforeAgents.indexOf("<!-- ui-guardrails:start -->");
    const uiBlockEnd = beforeAgents.indexOf("<!-- ui-guardrails:end -->") + "<!-- ui-guardrails:end -->".length;
    const uiBlockBefore = beforeAgents.slice(uiBlockStart, uiBlockEnd);

    const res1 = upsertLearnedBullets(dir, ["Keep IPC payloads strictly typed"], { maxBullets: 2 });
    assert.equal(res1.ok, true);
    assert.equal(res1.count, 1);

    // Duplicate (different case + leading dash) is skipped cleanly
    const resDup = upsertLearnedBullets(dir, ["-  keep ipc payloads strictly typed  "], { maxBullets: 2 });
    assert.equal(resDup.ok, true);
    assert.equal(resDup.changed, false);
    assert.equal(resDup.count, 1);

    const res2 = upsertLearnedBullets(dir, ["Verify packaged build on clean profile"], { maxBullets: 2 });
    assert.equal(res2.ok, true);
    assert.equal(res2.count, 2);

    const resOverflow = upsertLearnedBullets(dir, ["Third rule exceeds cap"], { maxBullets: 2 });
    assert.equal(resOverflow.ok, false);
    assert.equal(resOverflow.overflow, true);

    const afterAgents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    assert.equal(afterAgents.slice(uiBlockStart, uiBlockEnd), uiBlockBefore);
    assert.ok(afterAgents.includes(LEARNED_START));
    assert.ok(afterAgents.includes(LEARNED_END));
    assert.equal(countLearnedBullets(afterAgents), 2);

    // CLI --add enforces cap with exit 1
    const cliFail = spawnSync(
      process.execPath,
      [BIN, "learn", dir, "--add", "Overflow bullet", "--max", "2", "--json"],
      { cwd: REPO_ROOT, encoding: "utf8" },
    );
    assert.equal(cliFail.status, 1, cliFail.stdout + cliFail.stderr);
    assert.equal(JSON.parse(cliFail.stdout).overflow, true);

    // Manually overflow beyond MAX_LEARNED_BULLETS and confirm doctor warns
    const tooMany = Array.from({ length: MAX_LEARNED_BULLETS + 1 }, (_, i) => `- Rule ${i + 1}`).join("\n");
    fs.writeFileSync(
      path.join(dir, "AGENTS.md"),
      `${beforeAgents}\n${LEARNED_START}\n## Learned Notes\n${tooMany}\n${LEARNED_END}\n`,
    );
    const doc = runDoctor(dir);
    assert.match(doc.text, /WARN\s+AGENTS\.md learned — 13\/12 bullets/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("buildLearnDigest and gai learn --json separate rule promotions from single catches and hook captures", () => {
  const dir = makeTemp("gai-digest-");
  try {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "digest-demo" }));
    appendAutoLog(dir, { cmd: "lint", exitCode: 1, rules: [{ ruleId: "ui-guardrails/no-raw-timers", severity: "error" }] }, true);
    appendAutoLog(dir, { cmd: "lint", exitCode: 1, rules: [{ ruleId: "ui-guardrails/no-raw-timers", severity: "error" }] }, true);
    appendLog(dir, { event: "catch", target: "raw-fetch", msg: "bypassed api client" });
    appendLog(dir, { event: "catch", target: "raw-fetch", msg: "bypassed api client again" });
    appendLog(dir, { event: "override", target: "no-empty", msg: "legacy catch" });
    captureHookEvent(dir, { event: "stop", stdinText: JSON.stringify({ session_id: "s-1", status: "completed" }), burnIn: true });

    const digest = buildLearnDigest(dir);
    assert.equal(digest.failedRuns, 2);
    assert.equal(digest.hookCount, 1);
    assert.equal(digest.rulePromotions.length, 1);
    assert.equal(digest.rulePromotions[0].target, "raw-fetch");
    assert.equal(digest.recurringRules[0].ruleId, "ui-guardrails/no-raw-timers");
    assert.equal(digest.recurringRules[0].runs, 2);
    assert.equal(digest.reviewSignals.length, 1);
    assert.equal(digest.reviewSignals[0].event, "override");

    const text = formatLearnDigest(digest);
    assert.match(text, /Promote to guard\.config\.mjs/);
    assert.match(text, /raw-fetch \(2x\)/);
    assert.match(text, /ui-guardrails\/no-raw-timers: 2 hit\(s\) across 2 run\(s\)/);

    const jsonRes = spawnSync(process.execPath, [BIN, "learn", dir, "--json"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    assert.equal(jsonRes.status, 0, jsonRes.stdout + jsonRes.stderr);
    const parsed = JSON.parse(jsonRes.stdout);
    assert.equal(parsed.command, "learn");
    assert.equal(parsed.hookCount, 1);

    const helpLearn = spawnSync(process.execPath, [BIN, "learn", "--help"], { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(helpLearn.status, 0);
    assert.match(helpLearn.stdout, /guard-ai:learned/);
    assert.match(helpLearn.stdout, /--capture/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
