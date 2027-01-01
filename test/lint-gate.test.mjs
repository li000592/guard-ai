import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  baselineByRuleMap,
  evaluateRatchet,
  probeOxlintParity,
} from "../src/lint-gate.mjs";

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("baselineByRuleMap aggregates rule counts across files and returns undefined when absent", () => {
  assert.equal(baselineByRuleMap(null), undefined);
  assert.deepEqual(
    baselineByRuleMap({
      version: 1,
      total: 5,
      files: {
        "src/a.ts": { "ui-guardrails/no-raw-timers": 2, "no-eval": 1 },
        "src/b.ts": { "ui-guardrails/no-raw-timers": 2 },
      },
    }),
    { "ui-guardrails/no-raw-timers": 4, "no-eval": 1 },
  );
});

test("evaluateRatchet passes matching baseline, fails regressions, and spills large outputs cleanly", () => {
  const dir = makeTemp("gai-ratchet-seam-");
  try {
    const baseline = {
      version: 1,
      total: 1,
      files: { "src/a.ts": { "ui-guardrails/no-raw-timers": 1 } },
    };

    const passRes = evaluateRatchet({
      root: dir,
      label: "eslint",
      durationMs: 12,
      diagnostics: [{ ruleId: "ui-guardrails/no-raw-timers", severity: "error", file: "src/a.ts", line: 1, column: 1, message: "bad" }],
      baseline,
    });
    assert.equal(passRes.failed, false);
    assert.equal(passRes.baselined, 1);
    assert.match(passRes.text, /PASS\s+guardrails eslint ratchet/);

    const failRes = evaluateRatchet({
      root: dir,
      label: "oxlint",
      durationMs: 5,
      fileCount: 1,
      diagnostics: [
        { ruleId: "ui-guardrails/no-raw-timers", severity: "error", file: "src/a.ts", line: 1, column: 1, message: "bad" },
        { ruleId: "ui-guardrails/no-raw-timers", severity: "error", file: "src/a.ts", line: 2, column: 1, message: "bad" },
      ],
      baseline,
    });
    assert.equal(failRes.failed, true);
    assert.equal(failRes.baselined, 2);
    assert.match(failRes.text, /FAIL\s+guardrails oxlint ratchet \(5ms, 1 files\)/);
    assert.match(failRes.text, /\+1\s+src\/a\.ts\s+ui-guardrails\/no-raw-timers \(1 -> 2\)/);

    const many = Array.from({ length: 20 }, (_, i) => ({
      ruleId: "ui-guardrails/no-bare-date",
      severity: "error",
      file: `src/f${i}.ts`,
      line: 1,
      column: 1,
      message: "bad date",
    }));
    const compact = evaluateRatchet({
      root: dir,
      label: "eslint",
      durationMs: 9,
      diagnostics: many,
      baseline: null,
      failedRaw: true,
    });
    assert.equal(compact.failed, true);
    assert.match(compact.text, /summary: 20 finding\(s\)/);
    assert.equal(fs.existsSync(path.join(dir, ".guardrails", "last-check.log")), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("probeOxlintParity returns normalized used: false cleanly when no runner or empty files array is passed", () => {
  const dir = makeTemp("gai-parity-seam-");
  try {
    const res = probeOxlintParity(dir, {
      info: { stack: { kind: "web" }, dirs: {} },
      cfg: {},
      runner: null,
    });
    assert.equal(res.runner, null);
    assert.equal(res.used, false);
    assert.equal(res.label, "");
    assert.deepEqual(res.reasons, []);
    assert.deepEqual(res.diagnostics, []);

    const fakeRunner = { label: "oxlint", bin: "/nonexistent/oxlint", isVp: false };
    const emptyFilesRes = probeOxlintParity(dir, {
      info: { stack: { kind: "web" }, dirs: {} },
      cfg: {},
      runner: fakeRunner,
      files: [],
    });
    assert.equal(emptyFilesRes.runner, fakeRunner);
    assert.equal(emptyFilesRes.used, false);
    assert.equal(emptyFilesRes.label, "");
    assert.deepEqual(emptyFilesRes.diagnostics, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
