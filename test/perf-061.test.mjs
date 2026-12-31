import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { inspectEvidence, runCheck } from "../src/doctor.mjs";
import { runInit } from "../src/init.mjs";
import { runIntegrity } from "../src/integrity.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const binPath = path.join(repoRoot, "bin", "guard-ai.mjs");

const VALID_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(300, 1),
]);

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function git(dir, args) {
  const res = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

function initGitRepo(dir) {
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
}

function installGitShim(logFile) {
  const shimDir = makeTemp("gai-git-shim-");
  const realGit = spawnSync("which", ["git"], { encoding: "utf8" }).stdout.trim() || "/usr/bin/git";
  const shimPath = path.join(shimDir, "git");
  fs.writeFileSync(
    shimPath,
    `#!/bin/sh\necho "$*" >> "${logFile}"\nexec "${realGit}" "$@"\n`,
  );
  fs.chmodSync(shimPath, 0o755);
  return shimDir;
}

test("0.6.1 P0: inspectEvidence does O(1) git calls for 300 ignored evidence files and batches tracked git log", (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX git shim test");
    return;
  }
  const dir = makeTemp("gai-061-ev-perf-");
  const logFile = path.join(dir, ".git-calls.log");
  const shimDir = installGitShim(logFile);
  const origPath = process.env.PATH ?? "";
  try {
    initGitRepo(dir);
    fs.writeFileSync(path.join(dir, ".gitignore"), ".guardrails/evidence/\n");
    const evDir = path.join(dir, ".guardrails", "evidence");
    fs.mkdirSync(evDir, { recursive: true });
    for (let i = 0; i < 300; i += 1) {
      fs.writeFileSync(path.join(evDir, `shot-${String(i).padStart(3, "0")}.png`), VALID_PNG);
    }
    git(dir, ["add", ".gitignore"]);
    git(dir, ["commit", "-qm", "init"]);

    fs.writeFileSync(logFile, "");
    process.env.PATH = shimDir + path.delimiter + origPath;
    const res = inspectEvidence(dir, {}, {});
    process.env.PATH = origPath;

    assert.equal(res.status, "ok");
    const calls = fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean);
    const lsFilesCalls = calls.filter((c) => c.startsWith("ls-files"));
    const logCalls = calls.filter((c) => c.includes(" log "));
    assert.equal(lsFilesCalls.length, 1, `expected 1 git ls-files call, got:\n${calls.join("\n")}`);
    assert.equal(logCalls.length, 0, `expected 0 git log calls for ignored evidence, got:\n${calls.join("\n")}`);

    // Now track 2 evidence files and ensure only 1 batched git log runs
    fs.writeFileSync(path.join(dir, ".gitignore"), "");
    fs.writeFileSync(path.join(evDir, "tracked-a.png"), VALID_PNG);
    fs.writeFileSync(path.join(evDir, "tracked-b.png"), VALID_PNG);
    git(dir, ["add", ".gitignore", ".guardrails/evidence/tracked-a.png", ".guardrails/evidence/tracked-b.png"]);
    git(dir, ["commit", "-qm", "track evidence"]);

    fs.writeFileSync(logFile, "");
    process.env.PATH = shimDir + path.delimiter + origPath;
    const trackedRes = inspectEvidence(dir, {}, {});
    process.env.PATH = origPath;

    assert.equal(trackedRes.status, "ok");
    const trackedCalls = fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean);
    const trackedLogCalls = trackedCalls.filter((c) => c.includes("log --format=__GAI_CT__"));
    assert.equal(trackedLogCalls.length, 1, `expected 1 batched git log call, got:\n${trackedCalls.join("\n")}`);
  } finally {
    process.env.PATH = origPath;
    fs.rmSync(shimDir, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.6.1 P1: applyPlan formats manifest.json and skips rewriting unchanged manifest on repeat gai init", () => {
  const dir = makeTemp("gai-061-manifest-fmt-");
  try {
    fs.mkdirSync(path.join(dir, "node_modules", ".bin"), { recursive: true });
    const fmtLog = path.join(dir, ".fmt-calls.log");
    const vpShim = path.join(dir, "node_modules", ".bin", "vp");
    if (process.platform === "win32") {
      const vpScript = path.join(dir, "node_modules", ".bin", "vp.mjs");
      fs.writeFileSync(
        vpScript,
        `import fs from "node:fs";\nfs.appendFileSync(${JSON.stringify(fmtLog)}, process.argv.slice(2).join(" ") + "\\n");\n`,
      );
      fs.writeFileSync(vpShim + ".cmd", '@node "%~dp0vp.mjs" %*\r\n');
    } else {
      fs.writeFileSync(
        vpShim,
        `#!/bin/sh\necho "$*" >> "${fmtLog}"\nexit 0\n`,
      );
      fs.chmodSync(vpShim, 0o755);
    }
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "fmt-demo" }, null, 2));

    runInit(dir, { dryRun: false, stack: "web", burnIn: false });
    const firstCalls = fs.readFileSync(fmtLog, "utf8");
    assert.ok(firstCalls.includes(".guardrails/manifest.json"), firstCalls);

    const manifestAbs = path.join(dir, ".guardrails", "manifest.json");
    const beforeStat = fs.statSync(manifestAbs).mtimeMs;
    fs.writeFileSync(fmtLog, "");

    runInit(dir, { dryRun: false, stack: "web", burnIn: false });
    const secondCalls = fs.readFileSync(fmtLog, "utf8").trim();
    assert.equal(secondCalls, "", `expected no reformat on unchanged second init, got:\n${secondCalls}`);
    assert.equal(fs.statSync(manifestAbs).mtimeMs, beforeStat);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.6.1 P1: gai check --skip integrity prints SKIP and gai integrity --staged checks only staged index", async () => {
  const dir = makeTemp("gai-061-skip-staged-");
  try {
    initGitRepo(dir);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "skip-demo", type: "module" }, null, 2));
    fs.writeFileSync(path.join(dir, "src", "app.test.js"), 'it("ok", () => { expect(1).toBe(1); });\n');
    runInit(dir, { dryRun: false, stack: "web", burnIn: false });
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      'export default { kind: "ui", stack: "web", burnIn: false, integrity: { base: "origin/main" } };\n',
    );
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-qm", "single commit without remote"]);

    // Without --skip, missing origin/main still FAILs loudly
    const failCheck = await runCheck(dir);
    assert.equal(failCheck.exitCode, 1, failCheck.text);
    assert.ok(failCheck.text.includes("base ref 'origin/main' not found"), failCheck.text);

    // With --skip integrity, prints SKIP explicitly and passes
    const skipCheck = spawnSync(process.execPath, [binPath, "check", dir, "--skip", "integrity"], { encoding: "utf8" });
    const skipOut = skipCheck.stdout + skipCheck.stderr;
    assert.equal(skipCheck.status, 0, skipOut);
    assert.ok(skipOut.includes("SKIP  integrity"), skipOut);

    // Unstaged it.skip is ignored by --staged
    fs.writeFileSync(path.join(dir, "src", "app.test.js"), 'it.skip("ok", () => { expect(1).toBe(1); });\n');
    const stagedClean = runIntegrity(dir, { base: "origin/main", staged: true });
    assert.equal(stagedClean.exitCode, 0, stagedClean.text);

    // Staged it.skip is caught by --staged even when integrity.base is missing
    git(dir, ["add", "src/app.test.js"]);
    const stagedFail = spawnSync(process.execPath, [binPath, "integrity", dir, "--staged"], { encoding: "utf8" });
    assert.equal(stagedFail.status, 1, stagedFail.stdout + stagedFail.stderr);
    assert.ok((stagedFail.stdout + stagedFail.stderr).includes("it.skip"), stagedFail.stdout + stagedFail.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.6.2: drogon/no-stdout-logging skips non-Drogon CMake subprojects while flagging Drogon targets", async () => {
  const { runDrogonLint } = await import("../src/drogon-lint.mjs");
  const dir = makeTemp("gai-062-drogon-scope-");
  try {
    fs.mkdirSync(path.join(dir, "mqtt-uci-cpp", "src"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "mqtt-uci-cpp", "CMakeLists.txt"),
      "cmake_minimum_required(VERSION 3.16)\nproject(mqtt_uci)\nadd_executable(mqtt_uci src/uci.cpp)\n",
    );
    fs.writeFileSync(
      path.join(dir, "mqtt-uci-cpp", "src", "uci.cpp"),
      "#include <iostream>\nvoid log() { std::cerr << \"err\" << std::endl; }\n",
    );

    fs.mkdirSync(path.join(dir, "drogon-server", "src"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "drogon-server", "CMakeLists.txt"),
      "cmake_minimum_required(VERSION 3.16)\nfind_package(Drogon REQUIRED)\nadd_executable(srv src/app.cpp)\n",
    );
    fs.writeFileSync(
      path.join(dir, "drogon-server", "src", "app.cpp"),
      "#include <iostream>\nvoid log() { std::cout << \"hi\" << std::endl; }\n",
    );

    const res = runDrogonLint(dir);
    assert.equal(res.exitCode, 0, res.text);
    const hits = res.findings.filter((f) => f.rule === "drogon/no-stdout-logging");
    assert.equal(hits.length, 1, res.text);
    assert.equal(hits[0].file, "drogon-server/src/app.cpp");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.6.2: burn-in hint uses warning icon for warn-only findings and error icon when errors exist", async () => {
  const { formatBurnInHint } = await import("../src/telemetry.mjs");
  const { createStyler, formatBurnInOutput } = await import("../src/ui.mjs");
  const dir = makeTemp("gai-062-burnin-icon-");
  try {
    const styler = createStyler({ env: { FORCE_COLOR: "1" }, isTTY: true });
    const warnHint = formatBurnInHint(dir, true, [{ ruleId: "drogon/no-stdout-logging", severity: "warn" }]);
    assert.ok(warnHint.startsWith("burn-in: warn "), warnHint);
    const warnStyled = formatBurnInOutput(warnHint, styler);
    assert.ok(warnStyled.includes("⚠️"), warnStyled);
    assert.ok(!warnStyled.includes("❌"), warnStyled);

    const errHint = formatBurnInHint(dir, true, [{ ruleId: "drogon/no-blocking-sleep", severity: "error" }]);
    assert.ok(errHint.startsWith("burn-in: hit "), errHint);
    const errStyled = formatBurnInOutput(errHint, styler);
    assert.ok(errStyled.includes("❌"), errStyled);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
