import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { collectUnknownKeyWarnings, resolveComposedConfig } from "../src/config.mjs";
import { extractImports, runCustomRules } from "../src/custom-rules.mjs";
import { runLint } from "../src/doctor.mjs";
import { buildEslintConfigObject } from "../src/eslint-config.mjs";
import { analyzeDiffIntegrity } from "../src/integrity.mjs";
import { createOxlintConfig } from "../src/oxlint.mjs";
import { buildGuardrailsRules } from "../src/rules-preset.mjs";
import { appendLog, formatBurnInHint, formatCatchPrompt, formatReport } from "../src/telemetry.mjs";

function makeTempDir(prefix = "gai-ext-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("third-party lint.plugins and lint.rules pass through in ESLint and Oxlint", () => {
  const fakePlugin = { rules: { "no-foo": { create: () => ({}) } } };

  // ESLint flat config pass-through
  const eslintCfg = buildEslintConfigObject(
    { root: process.cwd(), stack: { kind: "web" }, dirs: { renderer: ["src"] } },
    false,
    undefined,
    false,
    false,
    [],
    {
      plugins: { custom: fakePlugin },
      ruleOverrides: {
        "custom/no-foo": "error",
        "no-console": "warn",
        "ui-guardrails/nonexistent-rule": "error",
      },
    },
  );
  assert.equal(eslintCfg.plugins.custom, fakePlugin);
  assert.equal(eslintCfg.rules["custom/no-foo"], "error");
  assert.equal(eslintCfg.rules["no-console"], "warn");
  assert.equal(eslintCfg.rules["ui-guardrails/nonexistent-rule"], undefined);

  // Oxlint jsPlugins pass-through
  const oxCfg = createOxlintConfig({
    stack: "web",
    lint: {
      plugins: ["eslint-plugin-custom"],
      rules: {
        "custom/no-foo": "warn",
        "react-hooks/exhaustive-deps": "error",
        "no-var": "error",
      },
    },
  });
  assert.deepEqual(oxCfg.jsPlugins, ["guard-ai/eslint-plugin", "eslint-plugin-custom"]);
  assert.equal(oxCfg.rules["custom/no-foo"], "warn");
  assert.equal(oxCfg.rules["react-hooks/exhaustive-deps"], "error");
  assert.equal(oxCfg.rules["no-var"], "error");

  // Unknown-key warnings allow third-party namespaced rules & plugins, still warn on bare typos
  const warnings = collectUnknownKeyWarnings({
    lint: {
      rules: {
        "react-hooks/exhaustive-deps": "warn",
        "no-such-rule": "warn",
        "ui-guardrails/typo-rule": "error",
      },
    },
  });
  assert.ok(!warnings.some((w) => w.includes("react-hooks/exhaustive-deps")), warnings.join("; "));
  assert.ok(warnings.some((w) => w.includes("no-such-rule")), warnings.join("; "));
  assert.ok(warnings.some((w) => w.includes("ui-guardrails/typo-rule")), warnings.join("; "));

  // Without plugins, bare unknown rules are still skipped in buildGuardrailsRules
  const rulesNoPlugins = buildGuardrailsRules({
    ruleOverrides: {
      "no-such-rule": "warn",
      "react-hooks/exhaustive-deps": "error",
    },
  });
  assert.equal(rulesNoPlugins["no-such-rule"], undefined);
  assert.equal(rulesNoPlugins["react-hooks/exhaustive-deps"], "error");

  // resolveComposedConfig merges lint.plugins arrays and customRules/boundaries by id
  const composed = resolveComposedConfig({
    extends: [
      {
        lint: { plugins: ["plugin-a"], rules: { "plugin-a/r1": "warn" } },
        customRules: [{ id: "c1", files: "src/**/*.js", match: "foo", message: "old" }],
      },
    ],
    lint: { plugins: ["plugin-b"], rules: { "plugin-b/r2": "error" } },
    customRules: [
      { id: "c1", files: "src/**/*.js", match: "bar", message: "new" },
      { id: "c2", files: "core/**/*.cpp", match: "malloc", message: "no malloc" },
    ],
  }).config;
  assert.deepEqual(composed.lint.plugins, ["plugin-a", "plugin-b"]);
  assert.equal(composed.customRules.length, 2);
  assert.equal(composed.customRules.find((r) => r.id === "c1").message, "new");
});

test("declarative customRules and boundaries enforce conventions across JS/TS and C++", async () => {
  const root = makeTempDir();
  try {
    fs.mkdirSync(path.join(root, "src", "domain"), { recursive: true });
    fs.mkdirSync(path.join(root, "core"), { recursive: true });

    // JS file with violation + comment/string false-positive decoy
    fs.writeFileSync(
      path.join(root, "src", "domain", "service.ts"),
      [
        `import { Button } from "../ui/Button";`,
        `// console.debug("ignored in comment")`,
        `const label = "console.debug('ignored in string')";`,
        `export function run() { console.debug(label); return Button; }`,
      ].join("\n"),
    );

    // C++ file with active malloc + commented/raw-string decoys + forbidden #include
    fs.writeFileSync(
      path.join(root, "core", "engine.cpp"),
      [
        `#include "ui/window.h"`,
        `#include <drogon/HttpClient.h>`,
        `// #include "ignored/header.h"`,
        `// malloc(16);`,
        `const char* s = "malloc(32)";`,
        `void* allocate() { return malloc(64); }`,
      ].join("\n"),
    );

    // extractImports sanity checks
    const cppImports = extractImports("core/engine.cpp", fs.readFileSync(path.join(root, "core", "engine.cpp"), "utf8"));
    assert.deepEqual(
      cppImports.map((i) => i.specifier),
      ["ui/window.h", "drogon/HttpClient.h"],
    );

    const customRules = [
      {
        id: "js/no-console-debug",
        files: "src/**/*.{ts,js}",
        match: "console\\.debug\\s*\\(",
        message: "Use structured logger instead of console.debug",
        severity: "warn",
      },
      {
        id: "cpp/no-malloc",
        files: "core/**/*.{cpp,h}",
        match: "\\bmalloc\\s*\\(",
        message: "Avoid raw malloc in core/",
        severity: "error",
      },
    ];
    const boundaries = [
      {
        id: "arch/domain-no-ui",
        from: "src/domain/**/*.ts",
        forbidImportFrom: ["../ui/**", "src/ui/"],
        message: "Domain must not import UI components",
        severity: "error",
      },
      {
        id: "arch/core-no-ui-or-drogon",
        from: "core/**/*.cpp",
        forbidImportFrom: ["ui/", "drogon/"],
        message: "core/ must stay framework-independent",
        severity: "error",
      },
    ];

    const res = runCustomRules(root, { customRules, boundaries });
    assert.equal(res.exitCode, 1, res.text);
    assert.equal(res.fail, 4, res.text);
    assert.equal(res.warn, 1, res.text);
    assert.ok(res.findings.some((f) => f.ruleId === "js/no-console-debug" && f.line === 4));
    assert.ok(res.findings.some((f) => f.ruleId === "cpp/no-malloc" && f.line === 6));
    assert.ok(res.findings.some((f) => f.ruleId === "arch/domain-no-ui" && f.line === 1));
    assert.equal(
      res.findings.filter((f) => f.ruleId === "arch/core-no-ui-or-drogon").length,
      2,
    );

    // Ensure runLint picks up customRules/boundaries even without JS/C++ manifests
    const lintRes = await runLint(root, {
      userConfig: { kind: "cpp", customRules, boundaries },
    });
    assert.equal(lintRes.exitCode, 1, lintRes.text);
    assert.ok(lintRes.text.includes("cpp/no-malloc"), lintRes.text);
    assert.ok(lintRes.rules.some((r) => r.ruleId === "cpp/no-malloc"));
    assert.ok(lintRes.rules.some((r) => r.ruleId === "arch/core-no-ui-or-drogon"));

    // Schema validation catches missing fields
    const schemaWarnings = collectUnknownKeyWarnings({
      customRules: [{ id: "", files: "", match: "(", message: "" }],
      boundaries: [{ id: "b1", severity: "fatal" }],
    });
    assert.ok(schemaWarnings.length >= 5, schemaWarnings.join("; "));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("integrity one-way ratchet allows additions/upgrades and fails removals/downgrades/disables", () => {
  // Adding new rules and upgrading warn -> error MUST pass
  const addDiff = [
    "diff --git a/guard.config.mjs b/guard.config.mjs",
    "--- a/guard.config.mjs",
    "+++ b/guard.config.mjs",
    "@@ -1,3 +1,6 @@",
    '-      "no-raw-timers": "warn",',
    '+      "no-raw-timers": "error",',
    '+      "custom/no-foo": "error",',
    '+      { id: "arch/core-no-ui", from: "core/**", forbidImportFrom: "ui/", message: "no ui" },',
  ].join("\n");
  assert.deepEqual(analyzeDiffIntegrity(addDiff), []);

  // Removing, disabling, downgrading, commenting out MUST fail
  const weakenDiff = [
    "diff --git a/guard.config.mjs b/guard.config.mjs",
    "--- a/guard.config.mjs",
    "+++ b/guard.config.mjs",
    "@@ -1,5 +1,4 @@",
    '-      "no-eval": "error",',
    '-      "no-danger": "error",',
    '+      "no-danger": "warn",',
    '-      "no-raw-fetch": 2,',
    '+      "no-raw-fetch": 0,',
    '-      { id: "cpp/no-malloc", files: "core/**", match: "malloc", message: "no malloc" },',
    '+      // { id: "cpp/no-malloc", files: "core/**", match: "malloc", message: "no malloc" },',
  ].join("\n");
  const findings = analyzeDiffIntegrity(weakenDiff);
  assert.equal(findings.filter((f) => f.severity === "FAIL").length, 4, JSON.stringify(findings, null, 2));
  assert.ok(findings.some((f) => f.kind === "rule-removed" && f.message.includes("no-eval")));
  assert.ok(findings.some((f) => f.kind === "rule-downgraded" && f.message.includes("no-danger")));
  assert.ok(findings.some((f) => f.kind === "rule-disabled" && f.message.includes("no-raw-fetch")));
  assert.ok(findings.some((f) => f.kind === "rule-removed" && f.message.includes("cpp/no-malloc")));

  // Explicit https:// justification URL allows weakening
  const justifiedDiff = [
    "diff --git a/guard.config.mjs b/guard.config.mjs",
    "--- a/guard.config.mjs",
    "+++ b/guard.config.mjs",
    "@@ -1,1 +1,1 @@",
    '-      "no-danger": "error",',
    '+      "no-danger": "off", // https://github.com/org/repo/issues/123',
  ].join("\n");
  assert.deepEqual(analyzeDiffIntegrity(justifiedDiff), []);

  // Ticket id provenance also works when allowTicketId is enabled
  const ticketDiff = [
    "diff --git a/guard.config.mjs b/guard.config.mjs",
    "--- a/guard.config.mjs",
    "+++ b/guard.config.mjs",
    "@@ -1,1 +1,1 @@",
    '-      "no-danger": "error",',
    '+      "no-danger": "off", // tracked in PROJ-1234',
  ].join("\n");
  assert.equal(analyzeDiffIntegrity(ticketDiff).length, 1);
  assert.deepEqual(analyzeDiffIntegrity(ticketDiff, { allowTicketId: true }), []);

  // Inline comments on upgrades do not cause false positives, and downgrades still report rule-downgraded
  const commentedDiff = [
    "diff --git a/guard.config.mjs b/guard.config.mjs",
    "--- a/guard.config.mjs",
    "+++ b/guard.config.mjs",
    "@@ -1,2 +1,2 @@",
    '-      "no-raw-timers": "warn",',
    '+      "no-raw-timers": "error", // tightened',
    '-      "no-danger": "error",',
    '+      "no-danger": "warn", // temporary',
  ].join("\n");
  const commentedFindings = analyzeDiffIntegrity(commentedDiff);
  assert.equal(commentedFindings.length, 1, JSON.stringify(commentedFindings));
  assert.equal(commentedFindings[0].kind, "rule-downgraded");

  // Disabling a core rule alongside its namespaced replacement (as scaffolded by gai init) is allowed
  const scaffoldDiff = [
    "diff --git a/eslint.config.guardrails.mjs b/eslint.config.guardrails.mjs",
    "--- /dev/null",
    "+++ b/eslint.config.guardrails.mjs",
    "@@ -0,0 +1,2 @@",
    '+      "no-implied-eval": "off",',
    '+      "ui-guardrails/no-implied-eval": "error",',
  ].join("\n");
  assert.deepEqual(analyzeDiffIntegrity(scaffoldDiff), []);

  // Deleting an entire guardrail config file MUST fail
  const deletedCfgDiff = [
    "diff --git a/guard.config.mjs b/guard.config.mjs",
    "deleted file mode 100644",
    "--- a/guard.config.mjs",
    "+++ /dev/null",
    "@@ -1,2 +0,0 @@",
    '-export default { extends: ["web"] };',
  ].join("\n");
  const delFindings = analyzeDiffIntegrity(deletedCfgDiff);
  assert.equal(delFindings.length, 1, JSON.stringify(delFindings));
  assert.equal(delFindings[0].kind, "config-file-deleted");

  // Multiline customRules/boundaries severity downgrade MUST fail unless justified
  const multilineDiff = [
    "diff --git a/guard.config.mjs b/guard.config.mjs",
    "--- a/guard.config.mjs",
    "+++ b/guard.config.mjs",
    "@@ -3,1 +3,1 @@",
    '-      severity: "error",',
    '+      severity: "warn",',
  ].join("\n");
  const multiFindings = analyzeDiffIntegrity(multilineDiff);
  assert.equal(multiFindings.length, 1, JSON.stringify(multiFindings));
  assert.equal(multiFindings[0].kind, "rule-downgraded");

  // Adding RegExp / SUPPRESSION substring in a comment MUST NOT bypass bare suppression check
  const bypassDiff = [
    "diff --git a/src/app.ts b/src/app.ts",
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -1,0 +1,2 @@",
    "+// eslint-disable-next-line no-console -- RegExp check",
    "+// eslint-disable-next-line no-alert -- SUPPRESSION note",
  ].join("\n");
  const bypassFindings = analyzeDiffIntegrity(bypassDiff);
  assert.equal(bypassFindings.length, 2, JSON.stringify(bypassFindings));
  assert.ok(bypassFindings.every((f) => f.kind === "bare-suppression"));

  // Circular extends objects MUST NOT cause RangeError stack overflow
  const cyclic = { lint: { level: "recommended" } };
  cyclic.extends = [cyclic];
  const resolvedCyclic = resolveComposedConfig(cyclic).config;
  assert.equal(resolvedCyclic.lint.level, "recommended");
});

test("burn-in catch events trigger rule promotion suggestions in telemetry", () => {
  const root = makeTempDir();
  try {
    appendLog(root, { event: "catch", target: "raw-malloc", msg: "leaked buffer in core/" });
    const prompt1 = formatCatchPrompt(root, "raw-malloc", "leaked buffer in core/");
    assert.ok(prompt1.includes("guard.config.mjs"), prompt1);
    assert.ok(prompt1.includes("custom/raw-malloc"), prompt1);

    appendLog(root, { event: "catch", target: "raw-malloc", msg: "another malloc leak" });
    const report = formatReport(root);
    assert.ok(report.includes("repeated target(s) ready to promote"), report);
    assert.ok(report.includes("raw-malloc (2x)"), report);
    assert.ok(report.includes("customRules:"), report);

    const hint = formatBurnInHint(root, true, [{ ruleId: "cpp/test", severity: "error", count: 1 }]);
    assert.ok(hint.includes("propose rule: raw-malloc (2x)"), hint);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
