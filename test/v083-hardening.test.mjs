import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Linter } from "eslint";
import { analyzeDiffIntegrity } from "../src/integrity.mjs";
import plugin from "../src/eslint-plugin.mjs";
import { runInit } from "../src/init.mjs";
import { runDoctor } from "../src/doctor.mjs";

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function lintNoRawTimers(code, filename = "src/app.ts") {
  const linter = new Linter({ configType: "flat" });
  return linter.verify(
    code,
    [
      {
        files: ["**/*.{js,ts,tsx}"],
        plugins: { "ui-guardrails": plugin },
        rules: { "ui-guardrails/no-raw-timers": "error" },
      },
    ],
    { filename },
  );
}

test("integrity warns on empty-test and weak-assertion diffs, passes real assertions", () => {
  const emptyDiff = [
    "--- /dev/null",
    "+++ b/src/foo.test.js",
    "@@ -0,0 +1,4 @@",
    '+it("does something", () => {',
    "+  runFoo();",
    "+});",
  ].join("\n");
  const emptyFindings = analyzeDiffIntegrity(emptyDiff);
  assert.ok(
    emptyFindings.some((f) => f.kind === "empty-test" && f.severity === "WARN"),
    `expected empty-test warning, got ${JSON.stringify(emptyFindings)}`,
  );

  const weakDiff = [
    "--- /dev/null",
    "+++ b/src/bar.test.js",
    "@@ -0,0 +1,5 @@",
    '+test("smoke", () => {',
    "+  expect(result).toBeDefined();",
    "+  expect(ok).toBeTruthy();",
    "+  expect(true).toBe(true);",
    "+});",
  ].join("\n");
  const weakFindings = analyzeDiffIntegrity(weakDiff);
  assert.ok(
    weakFindings.some((f) => f.kind === "weak-assertion" && f.severity === "WARN"),
    `expected weak-assertion warning, got ${JSON.stringify(weakFindings)}`,
  );

  const goodDiff = [
    "--- /dev/null",
    "+++ b/src/baz.test.js",
    "@@ -0,0 +1,5 @@",
    '+test("returns sum", () => {',
    "+  expect(res).toBeDefined();",
    "+  expect(res.total).toBe(42);",
    "+});",
  ].join("\n");
  const goodFindings = analyzeDiffIntegrity(goodDiff);
  assert.equal(
    goodFindings.some((f) => f.kind === "weak-assertion" || f.kind === "empty-test"),
    false,
    `unexpected warning on good test: ${JSON.stringify(goodFindings)}`,
  );
});

test("no-raw-timers flags bare and globalThis/window/self timer calls in product code", () => {
  assert.equal(lintNoRawTimers("setTimeout(fn, 10);").length, 1);
  assert.equal(lintNoRawTimers("window.setTimeout(fn, 10);").length, 1);
  assert.equal(lintNoRawTimers("globalThis.setInterval(fn, 10);").length, 1);
  assert.equal(lintNoRawTimers("self.setTimeout(fn, 10);").length, 1);
  assert.equal(lintNoRawTimers("window.setTimeout(fn, 10);", "src/app.test.ts").length, 0);
  assert.equal(lintNoRawTimers("scheduleWithAbort(fn, 10, signal);").length, 0);
});

test("init defaults AGENTS.md to compact, writes principles.md, and doctor warns on bloated docs", () => {
  const dir = makeTemp("gai-compact-default-");
  try {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "demo", type: "module", devDependencies: { react: "^19.0.0" } }),
    );
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/index.ts"), "export const x = 1;\n");

    runInit(dir, { dryRun: false, tools: ["antigravity"], stack: "web" });

    const agents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    assert.ok(agents.includes("(compact)"), agents);
    assert.ok(agents.includes("Intent first"), agents);
    assert.ok(agents.includes("Evidence"), agents);
    assert.ok(agents.includes("Shift-Left"), agents);
    assert.ok(agents.includes(".guardrails/principles.md"), agents);
    assert.ok(agents.split(/\r?\n/).length < 40, `expected <40 lines, got ${agents.split(/\r?\n/).length}`);

    const principlesPath = path.join(dir, ".guardrails", "principles.md");
    assert.equal(fs.existsSync(principlesPath), true);
    const principles = fs.readFileSync(principlesPath, "utf8");
    assert.ok(principles.includes("## Design Principles"));
    assert.ok(principles.includes("## Project Goals"));
    assert.ok(principles.includes("## Empirical Research"));

    const okDoc = runDoctor(dir);
    assert.ok(okDoc.text.includes("PASS  principles.md"), okDoc.text);
    assert.ok(!okDoc.text.includes("bloated"), okDoc.text);

    fs.writeFileSync(principlesPath, principles + "\n" + "- bloat line\n".repeat(90));
    fs.writeFileSync(path.join(dir, "AGENTS.md"), agents + "\n" + "- bloat line\n".repeat(170));
    const bloatedDoc = runDoctor(dir);
    assert.ok(bloatedDoc.text.includes("WARN  AGENTS.md") && bloatedDoc.text.includes("bloated"), bloatedDoc.text);
    assert.ok(bloatedDoc.text.includes("WARN  principles.md") && bloatedDoc.text.includes("bloated"), bloatedDoc.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
