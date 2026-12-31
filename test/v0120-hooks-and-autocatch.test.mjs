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

test("hook install/status/uninstall handles fresh repo, idempotency, existing hook preservation, and uninstall cleanup", () => {
  const dir = makeTemp("gai-hook-std-");
  try {
    initGitRepo(dir);
    assert.equal(getPrePushHookStatus(dir).installed, false);

    // Install on fresh repo
    const first = installPrePushHook(dir, { typecheck: true });
    assert.equal(first.status, "created");
    assert.equal(fs.existsSync(first.hookPath), true);
    const content = fs.readFileSync(first.hookPath, "utf8");
    assert.match(content, /# guard-ai:start/);
    assert.match(content, /check --committed --typecheck --skip evidence/);
    assert.equal(getPrePushHookStatus(dir).installed, true);

    // Idempotent re-install
    const second = installPrePushHook(dir, { typecheck: true });
    assert.equal(second.status, "unchanged");

    // Uninstall removes file when only managed block existed
    const removed = uninstallPrePushHook(dir);
    assert.equal(removed.status, "removed");
    assert.equal(fs.existsSync(first.hookPath), false);

    // Append to existing user hook without destroying user lines
    fs.mkdirSync(path.dirname(first.hookPath), { recursive: true });
    fs.writeFileSync(first.hookPath, "#!/bin/sh\necho user-hook\n", { mode: 0o755 });
    const appended = installPrePushHook(dir);
    assert.equal(appended.status, "appended");
    const merged = fs.readFileSync(first.hookPath, "utf8");
    assert.match(merged, /echo user-hook/);
    assert.match(merged, /# guard-ai:start/);

    const stripped = uninstallPrePushHook(dir);
    assert.equal(stripped.status, "stripped");
    const afterStrip = fs.readFileSync(first.hookPath, "utf8");
    assert.match(afterStrip, /echo user-hook/);
    assert.doesNotMatch(afterStrip, /# guard-ai:start/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("hook install natively targets Vite+ .vite-hooks/pre-push and skips unknown external core.hooksPath", () => {
  const dir = makeTemp("gai-hook-vp-");
  try {
    initGitRepo(dir);

    // Unknown external hook manager (e.g. Husky / custom hooks)
    spawnSync("git", ["config", "core.hooksPath", ".husky"], { cwd: dir });
    const extRes = installPrePushHook(dir);
    assert.equal(extRes.status, "skipped-custom-hooks-path");
    assert.match(extRes.text, /core\.hooksPath is set to '\.husky'/);
    assert.equal(fs.existsSync(path.join(dir, ".husky", "pre-push")), false);

    // Vite+ dispatcher layout: core.hooksPath = .vite-hooks/_ -> writes .vite-hooks/pre-push
    spawnSync("git", ["config", "core.hooksPath", ".vite-hooks/_"], { cwd: dir });
    const vpRes = installPrePushHook(dir);
    assert.equal(vpRes.status, "created");
    assert.equal(vpRes.isVitePlus, true);
    assert.equal(path.basename(path.dirname(vpRes.hookPath)), ".vite-hooks");
    assert.equal(path.basename(vpRes.hookPath), "pre-push");
    assert.equal(getPrePushHookStatus(dir).installed, true);
    assert.equal(getPrePushHookStatus(dir).isVitePlus, true);

    const cliStatus = spawnSync(process.execPath, [BIN, "hook", dir, "status"], { encoding: "utf8" });
    assert.equal(cliStatus.status, 0, cliStatus.stdout + cliStatus.stderr);
    assert.match(cliStatus.stdout, /vite\+/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("installed pre-push hook skips delete-only pushes and fails when HEAD has a committed violation even if dirty tree is clean", () => {
  const dir = makeTemp("gai-hook-exec-");
  try {
    initGitRepo(dir);
    fs.mkdirSync(path.join(dir, "core"), { recursive: true });
    fs.writeFileSync(path.join(dir, "CMakeLists.txt"), "project(demo)\n");
    fs.writeFileSync(path.join(dir, "guard.config.mjs"), 'export default { kind: "cpp", burnIn: false };\n');
    fs.writeFileSync(path.join(dir, "core/bad.cpp"), 'int f() { return system("ls"); }\n');
    spawnSync("git", ["add", "."], { cwd: dir });
    spawnSync("git", ["commit", "-q", "-m", "bad commit"], { cwd: dir });

    // Fix only in working directory (NOT committed)
    fs.writeFileSync(path.join(dir, "core/bad.cpp"), "int f() { return 0; }\n");

    // Put a local shim in PATH invoking our CLI binary
    const binDir = makeTemp("gai-hook-bin-");
    try {
      const shim = path.join(binDir, "gai");
      fs.writeFileSync(shim, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(BIN)} "$@"\n`, {
        mode: 0o755,
      });
      fs.chmodSync(shim, 0o755);
      const env = { ...process.env, PATH: binDir + path.delimiter + (process.env.PATH ?? "") };

      const installed = installPrePushHook(dir);
      assert.equal(installed.status, "created");

      // Delete-only ref push should exit 0 immediately
      const zero = "0000000000000000000000000000000000000000";
      const delRes = spawnSync("sh", [installed.hookPath], {
        cwd: dir,
        input: `refs/heads/old ${zero} refs/heads/old abcdef1234567890abcdef1234567890abcdef12\n`,
        encoding: "utf8",
        env,
      });
      assert.equal(delRes.status, 0, delRes.stdout + delRes.stderr);

      // Push with committed violation must fail even though working tree is fixed
      const headSha = spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
      const pushRes = spawnSync("sh", [installed.hookPath], {
        cwd: dir,
        input: `refs/heads/main ${headSha} refs/heads/main ${zero}\n`,
        encoding: "utf8",
        env,
      });
      assert.equal(pushRes.status, 1, pushRes.stdout + pushRes.stderr);
      assert.match(pushRes.stdout + pushRes.stderr, /committed tree/);
    } finally {
      fs.rmSync(binDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("analyzeRuleOutcomes counts real fail->fix as auto-catch, skips --changed misses and deleted files, and tracks baseline-silenced", () => {
  const existing = new Set(["src/fixed.ts", "src/other.ts", "src/baselined.ts"]);
  const entries = [
    // Run 1 (full): 3 rules fail across 3 files
    {
      ts: "2026-12-01T00:00:00.000Z",
      source: "auto",
      cmd: "check",
      exitCode: 1,
      scope: "all",
      baselined: 0,
      baselineByRule: {},
      rules: [
        { ruleId: "ui-guardrails/no-raw-timers", severity: "error", count: 1, file: "src/fixed.ts" },
        { ruleId: "ui-guardrails/no-bare-date", severity: "error", count: 1, file: "src/deleted.ts" },
        { ruleId: "ui-guardrails/no-math-random", severity: "error", count: 1, file: "src/baselined.ts" },
        { ruleId: "ui-guardrails/no-raw-fetch", severity: "error", count: 1, file: "src/other.ts" },
      ],
    },
    // Run 2 (--changed): only src/fixed.ts scanned (fixed!), src/other.ts NOT scanned
    {
      ts: "2026-12-01T01:00:00.000Z",
      source: "auto",
      cmd: "check",
      exitCode: 0,
      scope: "changed",
      scannedFiles: ["src/fixed.ts"],
      rules: [],
    },
    // Run 3 (full): src/deleted.ts gone, src/baselined.ts absorbed by baseline, src/other.ts still failing
    {
      ts: "2026-12-01T02:00:00.000Z",
      source: "auto",
      cmd: "check",
      exitCode: 1,
      scope: "all",
      baselined: 1,
      baselineByRule: { "ui-guardrails/no-math-random": 1 },
      rules: [
        { ruleId: "ui-guardrails/no-raw-fetch", severity: "error", count: 1, file: "src/other.ts" },
      ],
    },
  ];

  const { autoCatches, baselineSilenced } = analyzeRuleOutcomes(entries, {
    fileExists: (rel) => existing.has(rel),
  });
  assert.equal(autoCatches.get("ui-guardrails/no-raw-timers"), 1);
  assert.equal(autoCatches.get("ui-guardrails/no-bare-date") ?? 0, 0);
  assert.equal(autoCatches.get("ui-guardrails/no-raw-fetch") ?? 0, 0);
  assert.equal(autoCatches.get("ui-guardrails/no-math-random") ?? 0, 0);
  assert.equal(baselineSilenced.get("ui-guardrails/no-math-random"), 1);
});

test("formatReport distinguishes high-value rules, suspected noise, and protected invariant safety rules", () => {
  assert.equal(isInvariantRule("ui-guardrails/electron-boundary"), true);
  assert.equal(isInvariantRule("no-eval"), true);
  assert.equal(isInvariantRule("ui-guardrails/no-raw-timers"), false);

  const dir = makeTemp("gai-report-noise-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/good.ts"), "export const ok = 1;\n");
    const logPath = logFilePath(dir);
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const records = [
      {
        ts: "2026-12-01T00:00:00.000Z",
        source: "auto",
        cmd: "check",
        exitCode: 1,
        scope: "all",
        rules: [
          { ruleId: "ui-guardrails/no-raw-timers", severity: "error", count: 1, file: "src/good.ts" },
          { ruleId: "ui-guardrails/no-bare-date", severity: "warn", count: 2, file: "src/noisy.ts" },
          { ruleId: "ui-guardrails/electron-boundary", severity: "error", count: 1, file: "src/main.ts" },
        ],
      },
      {
        ts: "2026-12-01T01:00:00.000Z",
        source: "auto",
        cmd: "check",
        exitCode: 1,
        scope: "all",
        rules: [
          { ruleId: "ui-guardrails/no-bare-date", severity: "warn", count: 2, file: "src/noisy.ts" },
          { ruleId: "ui-guardrails/electron-boundary", severity: "error", count: 1, file: "src/main.ts" },
        ],
      },
      {
        ts: "2026-12-01T02:00:00.000Z",
        source: "auto",
        cmd: "check",
        exitCode: 1,
        scope: "all",
        rules: [
          { ruleId: "ui-guardrails/no-bare-date", severity: "warn", count: 2, file: "src/noisy.ts" },
          { ruleId: "ui-guardrails/electron-boundary", severity: "error", count: 1, file: "src/main.ts" },
        ],
      },
      {
        ts: "2026-12-01T03:00:00.000Z",
        source: "manual",
        event: "false-positive",
        target: "ui-guardrails/electron-boundary",
      },
    ];
    fs.writeFileSync(logPath, records.map((r) => JSON.stringify(r)).join("\n") + "\n");

    const report = formatReport(dir);
    assert.match(report, /High-value \(keep error\): ui-guardrails\/no-raw-timers \(auto=1\)/);
    assert.match(report, /Suspected noise .*ui-guardrails\/no-bare-date/);
    assert.match(report, /Protected safety\/boundary rule\(s\) .*ui-guardrails\/electron-boundary/);
    assert.doesNotMatch(report, /Suspected noise .*electron-boundary/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
