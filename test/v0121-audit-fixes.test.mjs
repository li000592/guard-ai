import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  getPrePushHookStatus,
  installPrePushHook,
  renderPrePushBlock,
  uninstallPrePushHook,
} from "../src/hooks.mjs";
import {
  analyzeRuleOutcomes,
  formatReport,
  isInvariantRule,
  logFilePath,
} from "../src/telemetry.mjs";

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(REPO_ROOT, "bin", "guard-ai.mjs");

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initGitRepo(dir) {
  spawnSync("git", ["init", "-q"], { cwd: dir });
  spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  spawnSync("git", ["config", "user.name", "Tester"], { cwd: dir });
  spawnSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir });
}

test("isInvariantRule protects real emitted integrity, openwrt, cpp, and drogon security/boundary rules", () => {
  const mustProtect = [
    "no-eval",
    "ui-guardrails/electron-boundary",
    "ui-guardrails/no-suppression-comments",
    "openwrt/no-system-or-popen",
    "openwrt/no-direct-uci-write-outside-writer",
    "cpp/no-shell-exec",
    "cpp/gtest-integrity",
    "cpp/no-mixed-test-frameworks",
    "drogon/no-platform-include-in-shared",
    "drogon/no-sync-db-and-orm",
    "drogon/no-sync-http-and-redis",
    "drogon/no-sync-future-wait",
    "drogon/test-integrity",
    "drogon/unit-test-no-drogon",
    "skipped-or-focused-test",
    "lowered-coverage",
    "bare-suppression",
    "rule-removed",
    "rule-disabled",
    "rule-downgraded",
    "config-file-deleted",
    "weakened-assertions",
    "tsc/TS2322",
  ];
  for (const id of mustProtect) {
    assert.equal(isInvariantRule(id), true, `expected invariant protection for ${id}`);
  }

  // Non-invariant / dead legacy typo strings must not match
  for (const id of [
    "ui-guardrails/no-raw-timers",
    "ui-guardrails/no-bare-date",
    "drogon/no-system",
    "skip-test",
    "only-test",
    "coverage-lowered",
  ]) {
    assert.equal(isInvariantRule(id), false, `expected ${id} not to match INVARIANT_RULE_RE`);
  }
});

test("analyzeRuleOutcomes prevents false auto-catch across check->lint, --skip, rulesTruncated, committed mismatch, and baseline creation", () => {
  const baseEntries = [
    // Run 1: check finds check-only + lint findings on dirty tree
    {
      ts: "2026-12-01T00:00:00.000Z",
      source: "auto",
      cmd: "check",
      exitCode: 1,
      scope: "all",
      baselined: 0,
      baselineByRule: {},
      rules: [
        { ruleId: "tsc/TS2322", severity: "error", count: 1, file: "src/a.ts" },
        { ruleId: "clang-tidy/bugprone-use-after-move", severity: "error", count: 1, file: "src/a.cpp" },
        { ruleId: "skipped-or-focused-test", severity: "error", count: 1, file: "src/a.test.ts" },
        { ruleId: "verify/stale-ui-evidence", severity: "error", count: 1, file: "src/App.tsx" },
        { ruleId: "ui-guardrails/no-raw-timers", severity: "error", count: 1, file: "src/t.ts" },
      ],
    },
    // Run 2: plain lint (cannot cover check-only rules)
    {
      ts: "2026-12-01T01:00:00.000Z",
      source: "auto",
      cmd: "lint",
      exitCode: 1,
      scope: "all",
      rules: [{ ruleId: "ui-guardrails/no-raw-timers", severity: "error", count: 1, file: "src/t.ts" }],
    },
    // Run 3: check --committed (dirty failure must not count as fixed in HEAD archive)
    {
      ts: "2026-12-01T02:00:00.000Z",
      source: "auto",
      cmd: "check",
      committed: true,
      exitCode: 0,
      scope: "all",
      rules: [],
    },
    // Run 4: check with --skip lint,typecheck,integrity,evidence
    {
      ts: "2026-12-01T03:00:00.000Z",
      source: "auto",
      cmd: "check",
      exitCode: 0,
      scope: "all",
      skipped: ["lint", "typecheck", "integrity", "evidence"],
      rules: [],
    },
    // Run 5: truncated rules list (missing rule might be past cap)
    {
      ts: "2026-12-01T04:00:00.000Z",
      source: "auto",
      cmd: "check",
      exitCode: 1,
      scope: "all",
      rulesTruncated: 5,
      rules: [],
    },
  ];
  const guarded = analyzeRuleOutcomes(baseEntries, { fileExists: () => true });
  assert.equal(guarded.autoCatches.size, 0);

  // Separate sequence: baseline created while raw hit remains, then genuinely fixed
  const baselineEntries = [
    {
      ts: "2026-12-01T00:00:00.000Z",
      source: "auto",
      cmd: "check",
      exitCode: 1,
      scope: "all",
      baselined: 0,
      baselineByRule: {},
      rules: [
        { ruleId: "ui-guardrails/no-raw-timers", severity: "error", count: 1, file: "src/t.ts" },
        { ruleId: "ui-guardrails/no-bare-date", severity: "error", count: 1, file: "src/d.ts" },
      ],
    },
    {
      ts: "2026-12-01T01:00:00.000Z",
      source: "auto",
      cmd: "check",
      exitCode: 0,
      scope: "all",
      baselined: 1,
      baselineByRule: { "ui-guardrails/no-raw-timers": 1 },
      rules: [
        { ruleId: "ui-guardrails/no-raw-timers", severity: "error", count: 1, file: "src/t.ts" },
        { ruleId: "ui-guardrails/no-bare-date", severity: "error", count: 1, file: "src/d.ts" },
      ],
    },
    {
      ts: "2026-12-01T02:00:00.000Z",
      source: "auto",
      cmd: "check",
      exitCode: 1,
      scope: "all",
      baselined: 1,
      baselineByRule: { "ui-guardrails/no-raw-timers": 1 },
      rules: [{ ruleId: "ui-guardrails/no-bare-date", severity: "error", count: 1, file: "src/d.ts" }],
    },
  ];
  const afterBaseline = analyzeRuleOutcomes(baselineEntries, { fileExists: () => true });
  assert.equal(afterBaseline.autoCatches.get("ui-guardrails/no-bare-date") ?? 0, 0);
  assert.equal(afterBaseline.autoCatches.get("ui-guardrails/no-raw-timers"), 1);
});

test("formatReport handles manual catches, invariant-only FPs, and legacy passing-baselined runs without false noise hints", () => {
  const dir = makeTemp("gai-report-v0121-");
  try {
    const logPath = logFilePath(dir);
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const records = [
      // Legacy passing-baselined rule appearing 3 times (6 total hits, exitCode 0)
      ...[0, 1, 2].map((i) => ({
        ts: `2026-12-01T0${i}:00:00.000Z`,
        source: "auto",
        cmd: "check",
        exitCode: 0,
        scope: "all",
        baselined: 2,
        baselineByRule: { "ui-guardrails/no-bare-date": 2 },
        rules: [{ ruleId: "ui-guardrails/no-bare-date", severity: "error", count: 2, file: "src/legacy.ts" }],
      })),
      // Invariant rule with manual catch AND manual FP -> must be High-value (manual=1), NOT noisyInvariants, and NO generic remove FP hint
      { ts: "2026-12-01T04:00:00.000Z", source: "manual", event: "catch", target: "openwrt/no-system-or-popen", msg: "caught system()" },
      { ts: "2026-12-01T05:00:00.000Z", source: "manual", event: "false-positive", target: "openwrt/no-system-or-popen" },
    ];
    fs.writeFileSync(logPath, records.map((r) => JSON.stringify(r)).join("\n") + "\n");

    const report = formatReport(dir);
    assert.match(report, /High-value \(keep error\): openwrt\/no-system-or-popen \(auto=0, manual=1\)/);
    assert.doesNotMatch(report, /Suspected noise .*no-bare-date/);
    assert.doesNotMatch(report, /Protected safety\/boundary rule\(s\) .*openwrt\/no-system-or-popen/);
    assert.doesNotMatch(report, /false positive\(s\): tighten or remove noisy rules/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("hooks.mjs anchors subproject markers, avoids $ expansion, handles hoisted bin & SHA-256 zero, and runs after stdin-reading hooks", () => {
  const dir = makeTemp("gai-hook-v0121-");
  try {
    initGitRepo(dir);
    const subDir = path.join(dir, "apps", "web");
    fs.mkdirSync(subDir, { recursive: true });

    // Install subproject hook first; root status must NOT falsely match `# guard-ai:start:apps/web`
    const subInstall = installPrePushHook(subDir);
    assert.equal(subInstall.status, "created");
    assert.equal(getPrePushHookStatus(subDir).installed, true);
    assert.equal(getPrePushHookStatus(dir).installed, false);

    // Installing root hook must keep subproject block intact
    const rootInstall = installPrePushHook(dir, { base: "origin/$&main" });
    assert.equal(rootInstall.status, "appended");
    assert.equal(getPrePushHookStatus(dir).installed, true);
    assert.equal(getPrePushHookStatus(subDir).installed, true);
    const merged = fs.readFileSync(subInstall.hookPath, "utf8");
    assert.match(merged, /# guard-ai:start:apps\/web/);
    assert.match(merged, /# guard-ai:start\r?\n/);
    assert.match(merged, /origin\/\$&main/);

    // Uninstalling root must preserve subproject hook
    const rmRoot = uninstallPrePushHook(dir);
    assert.equal(rmRoot.status, "stripped");
    assert.equal(getPrePushHookStatus(dir).installed, false);
    assert.equal(getPrePushHookStatus(subDir).installed, true);
    uninstallPrePushHook(subDir);

    // Appending after an existing stdin-reading hook must NOT silently exit 0 on EOF
    const hookPath = path.join(dir, ".git", "hooks", "pre-push");
    fs.writeFileSync(hookPath, "#!/bin/sh\nwhile read -r l; do :; done\n", { mode: 0o755 });
    const appended = installPrePushHook(dir);
    assert.equal(appended.status, "appended");
    assert.match(appended.text, /read stdin/i);
    const body = fs.readFileSync(hookPath, "utf8");
    assert.match(body, /Preceding hook may already have consumed stdin/);
    assert.match(body, /\$GAI_REPO_ROOT\/node_modules\/\.bin\/gai/);
    assert.match(body, /ZERO64=/);

    // Verify rendered block has hoisted bin and SHA-256 zero
    const rendered = renderPrePushBlock({ subPrefix: "apps/web" });
    assert.match(rendered, /\$GAI_REPO_ROOT\/node_modules\/\.bin\/gai/);
    assert.match(rendered, /ZERO64=/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("gai init --hook previews under --dry-run, forwards --base/--skip, and fails outside git repo", () => {
  const nonGit = makeTemp("gai-init-hook-nogit-");
  try {
    fs.writeFileSync(path.join(nonGit, "CMakeLists.txt"), "project(demo)\n");
    const dry = spawnSync(process.execPath, [BIN, "init", nonGit, "--yes", "--dry-run", "--hook"], {
      encoding: "utf8",
    });
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.match(dry.stdout, /PLAN\s+hook pre-push/);

    const fail = spawnSync(process.execPath, [BIN, "init", nonGit, "--yes", "--hook"], {
      encoding: "utf8",
    });
    assert.equal(fail.status, 1, fail.stdout + fail.stderr);
    assert.match(fail.stdout, /not a git repository/);
  } finally {
    fs.rmSync(nonGit, { recursive: true, force: true });
  }

  const repo = makeTemp("gai-init-hook-git-");
  try {
    initGitRepo(repo);
    fs.writeFileSync(path.join(repo, "CMakeLists.txt"), "project(demo)\n");
    const res = spawnSync(
      process.execPath,
      [BIN, "init", repo, "--yes", "--hook", "--base", "origin/develop", "--skip", "docs,evidence"],
      { encoding: "utf8" },
    );
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const hookContent = fs.readFileSync(path.join(repo, ".git", "hooks", "pre-push"), "utf8");
    assert.match(hookContent, /origin\/develop/);
    assert.match(hookContent, /--skip docs,evidence/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
