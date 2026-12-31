import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Linter } from "eslint";
import tsParser from "@typescript-eslint/parser";
import plugin from "../src/eslint-plugin.mjs";
import { TS_SAFETY_RULES, createOxlintConfig } from "../src/oxlint.mjs";
import { typescript } from "../src/presets.mjs";
import { resolveComposedConfig, collectUnknownKeyWarnings } from "../src/config.mjs";
import { runCustomRules } from "../src/custom-rules.mjs";
import { isTypecheckEnabled, runCheck, runLint, runTypecheck } from "../src/doctor.mjs";
import { withCommittedTree } from "../src/committed-tree.mjs";
import {
  formatBurnInHint,
  formatReport,
  logFilePath,
  parseSince,
  resetLogs,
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

function lintRule(ruleName, code, filename = "src/app.ts", ruleOption = undefined) {
  const linter = new Linter();
  const entry = ruleOption !== undefined ? ["error", ruleOption] : "error";
  return linter.verify(
    code,
    [
      {
        files: ["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"],
        languageOptions: {
          parser: tsParser,
          ecmaVersion: "latest",
          sourceType: "module",
          parserOptions: { ecmaFeatures: { jsx: true } },
        },
        plugins: { "ui-guardrails": plugin },
        rules: { [`ui-guardrails/${ruleName}`]: entry },
      },
    ],
    filename,
  );
}

test("3.1: typecheck runs tsc --noEmit via guard.config, parses TS errors, and respects --skip typecheck", async () => {
  assert.equal(isTypecheckEnabled({}), false);
  assert.equal(isTypecheckEnabled({ typecheck: true }), true);
  assert.equal(isTypecheckEnabled({ typecheck: { enabled: false, cmd: "echo ok" } }), false);
  assert.equal(isTypecheckEnabled({ typecheck: { tsconfig: "tsconfig.json" } }), true);
  assert.equal(isTypecheckEnabled({ typecheck: false }, true), true);

  const dir = makeTemp("gai-typecheck-");
  try {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "tc-demo", type: "module" }));
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/index.ts"), "export const x: number = 1;\n");

    const bad = runTypecheck(dir, {
      cfg: {
        typecheck: {
          cmd: `node -e "console.error('src/index.ts(1,14): error TS2322: Type string is not assignable to number.'); process.exit(2);"`,
        },
      },
    });
    assert.equal(bad.exitCode, 1);
    assert.match(bad.text, /FAIL\s+typecheck/);
    assert.equal(bad.findings[0].ruleId, "tsc/TS2322");
    assert.equal(bad.findings[0].file, "src/index.ts");
    assert.equal(bad.findings[0].line, 1);

    const good = runTypecheck(dir, {
      cfg: { typecheck: { cmd: `node -e "process.exit(0)"` } },
    });
    assert.equal(good.exitCode, 0);
    assert.match(good.text, /PASS\s+typecheck/);

    const skipped = await runCheck(dir, {
      userConfig: { kind: "ui", stack: "web", typecheck: { cmd: `node -e "process.exit(1)"` } },
      skip: ["lint", "integrity", "docs", "verify", "typecheck"],
    });
    assert.equal(skipped.exitCode, 0);
    assert.match(skipped.text, /SKIP\s+typecheck/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("3.4: TS_SAFETY_RULES and typescript() preset enforce no-explicit-any and no-unsafe-cast", () => {
  assert.deepEqual(Object.keys(TS_SAFETY_RULES).sort(), [
    "ui-guardrails/no-explicit-any",
    "ui-guardrails/no-unsafe-cast",
  ]);
  const composed = resolveComposedConfig({ extends: [typescript({ typecheck: true })] }).config;
  assert.equal(composed.typecheck, true);
  assert.equal(composed.lint.rules["ui-guardrails/no-explicit-any"], "error");
  assert.equal(composed.lint.rules["ui-guardrails/no-unsafe-cast"], "error");

  assert.equal(lintRule("no-explicit-any", "export const x: any = 1;").length, 1);
  assert.equal(lintRule("no-explicit-any", "export const x: any = 1;", "src/app.test.ts").length, 0);
  assert.equal(lintRule("no-explicit-any", "export const x: unknown = 1;").length, 0);

  assert.equal(lintRule("no-unsafe-cast", "export const x = foo as unknown as string;").length, 1);
  assert.equal(lintRule("no-unsafe-cast", "export const x = foo as never;").length, 1);
  assert.equal(lintRule("no-unsafe-cast", "export const x = foo as unknown as string;", "src/a.spec.ts").length, 0);
  assert.equal(lintRule("no-unsafe-cast", "export const x = foo as string;").length, 0);
});

test("3.5: customRules preserveStrings (JS & C++), ignoreMatch allowlist, and boundary exclude", () => {
  const dir = makeTemp("gai-custom-strings-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "core"), { recursive: true });
    fs.mkdirSync(path.join(dir, "src/router"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "src/a.ts"),
      [
        "// status/secret in comment",
        'export const bad = "status/secret";',
        'export const ok = "status/secret"; // allowed-legacy',
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(dir, "core/a.cpp"),
      'const char* s = "SELECT * FROM users";\nconst char* r = R"(SELECT * FROM logs)";\n',
    );
    fs.writeFileSync(path.join(dir, "src/router/x.ts"), "export const r = 1;\n");
    fs.writeFileSync(path.join(dir, "src/b-allowed.ts"), 'import { r } from "./router/x";\nexport const x = r;\n');
    fs.writeFileSync(path.join(dir, "src/b-bad.ts"), 'import { r } from "./router/x";\nexport const x = r;\n');

    // Default preserveStrings=false skips strings in JS and C++
    const stripped = runCustomRules(dir, {
      customRules: [
        { id: "no-secret", files: "src/*.ts", match: "status/secret", message: "no raw topic" },
        { id: "no-select", files: "core/*.cpp", match: "SELECT \\*", message: "no raw SQL" },
      ],
    });
    assert.equal(stripped.findings.length, 0);

    // preserveStrings=true matches strings (not comments) and respects ignoreMatch
    const kept = runCustomRules(dir, {
      customRules: [
        {
          id: "no-secret",
          files: "src/*.ts",
          match: "status/secret",
          preserveStrings: true,
          ignoreMatch: "allowed-legacy",
          message: "no raw topic",
        },
        {
          id: "no-select",
          files: "core/*.cpp",
          match: "SELECT \\*",
          preserveStrings: true,
          message: "no raw SQL",
        },
      ],
      boundaries: [
        {
          id: "no-router",
          from: "src/*.ts",
          exclude: "src/b-allowed.ts",
          forbidImportFrom: ["src/router/**"],
          message: "forbidden router import",
        },
      ],
    });
    const secretHits = kept.findings.filter((f) => f.ruleId === "no-secret");
    assert.equal(secretHits.length, 1);
    assert.equal(secretHits[0].line, 2);
    assert.equal(kept.findings.filter((f) => f.ruleId === "no-select").length, 2);
    const boundaryHits = kept.findings.filter((f) => f.ruleId === "no-router");
    assert.deepEqual(boundaryHits.map((f) => f.file), ["src/b-bad.ts"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("3.7: --committed checks HEAD via git archive and catches uncommitted fixes hiding committed failures", async () => {
  const dir = makeTemp("gai-committed-test-");
  try {
    initGitRepo(dir);
    fs.mkdirSync(path.join(dir, "core"), { recursive: true });
    fs.writeFileSync(path.join(dir, "CMakeLists.txt"), "project(demo)\n");
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      'export default { kind: "cpp", burnIn: false };\n',
    );
    fs.writeFileSync(path.join(dir, "core/bad.cpp"), 'int f() { return system("ls"); }\n');
    spawnSync("git", ["add", "."], { cwd: dir });
    spawnSync("git", ["commit", "-q", "-m", "bad commit"], { cwd: dir });

    // Fix ONLY in the working directory (not committed).
    fs.writeFileSync(path.join(dir, "core/bad.cpp"), "int f() { return 0; }\n");

    const dirtyCheck = spawnSync(
      process.execPath,
      [BIN, "check", dir, "--no-burn-in", "--skip", "integrity,docs,verify"],
      { cwd: dir, encoding: "utf8" },
    );
    assert.equal(dirtyCheck.status, 0, dirtyCheck.stdout + dirtyCheck.stderr);

    const committedCheck = spawnSync(
      process.execPath,
      [BIN, "check", dir, "--committed", "--no-burn-in", "--skip", "integrity,docs,verify"],
      { cwd: dir, encoding: "utf8" },
    );
    assert.equal(committedCheck.status, 1, committedCheck.stdout + committedCheck.stderr);
    assert.match(committedCheck.stdout, /committed tree \(git archive HEAD\)/);

    // Helper cleans up temp directory after callback returns.
    let capturedTmp = null;
    await withCommittedTree(dir, ({ tmpDir, workRoot }) => {
      capturedTmp = tmpDir;
      assert.equal(
        fs.readFileSync(path.join(workRoot, "core/bad.cpp"), "utf8").replace(/\r\n/g, "\n"),
        'int f() { return system("ls"); }\n',
      );
    });
    assert.equal(fs.existsSync(capturedTmp), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("#3: lint.changedLevel and lint.changedRules apply only in --changed mode and keep full oxlint config safe", async () => {
  const cfg = {
    kind: "ui",
    stack: "web",
    lint: {
      level: "essential",
      changedLevel: "strict",
      changedRules: { "no-raw-timers": "error" },
    },
  };
  const ox = createOxlintConfig(cfg);
  assert.equal("ui-guardrails/no-raw-timers" in ox.rules, false);
  assert.equal("ui-guardrails/no-math-random" in ox.rules, false);

  const badWarnings = collectUnknownKeyWarnings({
    lint: { changedLevel: "ultra", changedRules: { "unknown-rule": "error" } },
  });
  assert.ok(badWarnings.some((w) => w.includes("invalid lint.changedLevel")));
  assert.ok(badWarnings.some((w) => w.includes("unknown lint.changedRules rule 'unknown-rule'")));

  const dir = makeTemp("gai-changed-rules-");
  try {
    initGitRepo(dir);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
    fs.writeFileSync(path.join(dir, "eslint.config.guardrails.mjs"), "export default [];\n");
    fs.writeFileSync(path.join(dir, "src/index.js"), "export const run = (fn) => setTimeout(fn, 10);\n");
    spawnSync("git", ["add", "."], { cwd: dir });
    spawnSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir });

    // Full mode uses essential level -> passes on setTimeout
    const fullRes = await runLint(dir, { userConfig: cfg, changed: false });
    assert.equal(fullRes.exitCode, 0, fullRes.text);

    // Changed mode enforces changedLevel/changedRules -> fails on setTimeout
    fs.writeFileSync(path.join(dir, "src/index.js"), "export const run = (fn) => setTimeout(fn, 20);\n");
    const changedRes = await runLint(dir, { userConfig: cfg, changed: true });
    assert.equal(changedRes.exitCode, 1, changedRes.text);
    assert.match(changedRes.text, /no-raw-timers/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("#4: no-excuse-comments, no-exposed-ipc-renderer, and no-raw-ipc-channel catch bad patterns and pass clean code", () => {
  assert.equal(lintRule("no-excuse-comments", "// quick fix for now\nexport const x = 1;\n").length, 1);
  assert.equal(lintRule("no-excuse-comments", "// workaround: https://example.com/issue/1\nexport const x = 1;\n").length, 0);
  assert.equal(lintRule("no-excuse-comments", "// temporary ABC-123\nexport const x = 1;\n", "src/a.ts", { allowTicketId: true }).length, 0);
  assert.equal(lintRule("no-excuse-comments", "// normal comment\nexport const x = 1;\n").length, 0);

  assert.equal(
    lintRule("no-exposed-ipc-renderer", 'contextBridge.exposeInMainWorld("ipc", ipcRenderer);\n').length,
    1,
  );
  assert.equal(
    lintRule(
      "no-exposed-ipc-renderer",
      'contextBridge.exposeInMainWorld("api", { invoke: (channel, data) => ipcRenderer.invoke(channel, data) });\n',
    ).length,
    1,
  );
  assert.equal(
    lintRule(
      "no-exposed-ipc-renderer",
      'contextBridge.exposeInMainWorld("api", { read: (id) => ipcRenderer.invoke(CHANNELS.READ, id) });\n',
    ).length,
    0,
  );

  assert.equal(lintRule("no-raw-ipc-channel", 'ipcRenderer.invoke("app:read", id);\n').length, 1);
  assert.equal(lintRule("no-raw-ipc-channel", "ipcMain.handle(`app:write`, fn);\n").length, 1);
  assert.equal(
    lintRule("no-raw-ipc-channel", 'ipcRenderer.invoke("app:read", id);\n', "src/a.ts", { allow: ["app:read"] }).length,
    0,
  );
  assert.equal(lintRule("no-raw-ipc-channel", "ipcRenderer.invoke(IPC.READ, id);\n").length, 0);
  assert.equal(lintRule("no-raw-ipc-channel", 'ipcRenderer.invoke("app:read", id);\n', "src/a.test.ts").length, 0);
});

test("#7: formatBurnInHint pre-fills top rule, report --since filters dates, and burn-in reset clears log", () => {
  const dir = makeTemp("gai-burnin-v0110-");
  try {
    const oldTs = "2026-01-01T00:00:00.000Z";
    const recentTs = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const logPath = logFilePath(dir);
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.writeFileSync(
      logPath,
      [
        JSON.stringify({ ts: oldTs, source: "auto", cmd: "lint", exitCode: 1, rules: [{ ruleId: "old/rule", severity: "error", count: 3, file: "a.ts" }] }),
        JSON.stringify({ ts: recentTs, source: "auto", cmd: "lint", exitCode: 1, rules: [{ ruleId: "new/rule", severity: "error", count: 2, file: "b.ts" }] }),
      ].join("\n") + "\n",
    );

    const hint = formatBurnInHint(dir, true, [
      { ruleId: "minor/rule", severity: "warn", count: 1 },
      { ruleId: "top/rule", severity: "error", count: 5 },
    ]);
    assert.match(hint, /--target top\/rule/);

    assert.ok(parseSince("7d"));
    assert.equal(parseSince("2026-12-01").label, "2026-12-01");
    assert.throws(() => parseSince("not-a-date"), /Invalid --since/);

    const recentReport = formatReport(dir, { since: "7d" });
    assert.match(recentReport, /\[since=7d\]/);
    assert.match(recentReport, /new\/rule/);
    assert.doesNotMatch(recentReport, /old\/rule/);

    const badSinceCli = spawnSync(process.execPath, [BIN, "report", dir, "--since", "bogus"], { encoding: "utf8" });
    assert.equal(badSinceCli.status, 2);

    const resetRes = spawnSync(process.execPath, [BIN, "burn-in", dir, "reset"], { encoding: "utf8" });
    assert.equal(resetRes.status, 0, resetRes.stdout + resetRes.stderr);
    assert.match(resetRes.stdout, /removed 2 record/);
    assert.equal(fs.existsSync(logPath), false);
    assert.deepEqual(resetLogs(dir), { removed: false, count: 0 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
