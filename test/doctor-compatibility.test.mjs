import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  findStaleCommandRefs,
  findStaleDocCommands,
  findStaleDocPaths,
  runCheck,
  runDoctor,
} from "../src/doctor.mjs";
import { runInit } from "../src/init.mjs";

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(REPO_ROOT, "bin", "guard-ai.mjs");

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("findStaleDocPaths checks expanded extensions and directories while ignoring third-party headers and template dirs", () => {
  const dir = makeTemp("gai-doc-paths-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".cursor", "rules"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "main.cpp"), "int main() { return 0; }\n");
    fs.writeFileSync(path.join(dir, "src", "util.h"), "#pragma once\n");
    fs.writeFileSync(
      path.join(dir, "AGENTS.md"),
      [
        "Valid: `src/main.cpp`, `src/util.h`, `src/`, `.cursor/rules/`.",
        "Ignored headers: `gtest/gtest.h`, `drogon/drogon_test.h`, `trantor/utils/Logger.h`.",
        "Ignored template dirs: `components/ui/`, `apps/web/components/ui/`, `packages/ui/src/generated/`, `src/generated/`, `tests/unit/`, `core/`, `hal/`, `infra/`.",
        "Stale: `src/missing.cpp`, `src/missing.py`, `src/missing.h`, `tools/gone/`, `apps/web/missing-dir/`, `.claude/missing/`.",
      ].join("\n"),
    );

    const stale = findStaleDocPaths(dir, ["AGENTS.md"]);
    const refs = stale.map((s) => s.ref).sort();
    assert.deepEqual(refs, [
      ".claude/missing/",
      "apps/web/missing-dir/",
      "src/missing.cpp",
      "src/missing.h",
      "src/missing.py",
      "tools/gone/",
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("findStaleCommandRefs detects missing npm scripts and script files while skipping inline evals and cd subdirs", () => {
  const dir = makeTemp("gai-cmd-refs-");
  try {
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(dir, "sub"), { recursive: true });
    fs.writeFileSync(path.join(dir, "scripts", "ok.mjs"), "console.log('ok');\n");
    fs.writeFileSync(path.join(dir, "scripts", "ok.sh"), "#!/bin/sh\necho ok\n");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "cmd-demo", scripts: { build: "echo build", lint: "echo lint" } }),
    );
    fs.writeFileSync(
      path.join(dir, "sub", "package.json"),
      JSON.stringify({ name: "sub-demo", scripts: { dev: "echo sub-dev" } }),
    );

    assert.deepEqual(findStaleCommandRefs("npm run build", dir), []);
    assert.deepEqual(findStaleCommandRefs("node scripts/ok.mjs", dir), []);
    assert.deepEqual(findStaleCommandRefs("FOO=1 node scripts/ok.mjs --flag", dir), []);
    assert.deepEqual(findStaleCommandRefs("./scripts/ok.sh", dir), []);
    assert.deepEqual(findStaleCommandRefs('node -e "console.log(1); missing.mjs"', dir), []);
    assert.deepEqual(findStaleCommandRefs("python3 -m pytest tests", dir), []);
    assert.deepEqual(findStaleCommandRefs("python3 -c 'import sys; print(sys.version)'", dir), []);
    assert.deepEqual(findStaleCommandRefs("cd sub && npm run dev", dir), []);
    assert.deepEqual(findStaleCommandRefs("cd unknown-dir && npm run nope", dir), []);
    assert.deepEqual(findStaleCommandRefs("pnpm run <script>", dir), []);
    assert.deepEqual(findStaleCommandRefs("node $SCRIPT_PATH", dir), []);

    const missingScript = findStaleCommandRefs("npm run missing-task", dir);
    assert.equal(missingScript.length, 1);
    assert.equal(missingScript[0].kind, "missing-script");
    assert.equal(missingScript[0].ref, "npm run missing-task");

    const missingFile = findStaleCommandRefs("node scripts/gone.mjs --doctor", dir);
    assert.equal(missingFile.length, 1);
    assert.equal(missingFile[0].kind, "missing-file");
    assert.equal(missingFile[0].ref, "scripts/gone.mjs");

    const missingDirect = findStaleCommandRefs("./scripts/gone.sh", dir);
    assert.equal(missingDirect.length, 1);
    assert.equal(missingDirect[0].kind, "missing-file");
    assert.equal(missingDirect[0].ref, "./scripts/gone.sh");

    const missingSub = findStaleCommandRefs("cd sub && npm run missing-sub", dir);
    assert.equal(missingSub.length, 1);
    assert.equal(missingSub[0].ref, "npm run missing-sub");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runDoctor scans agent docs and flags broken verify.* commands while passing valid ones", async () => {
  const dir = makeTemp("gai-doc-compat-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".cursor", "rules"), { recursive: true });
    fs.writeFileSync(path.join(dir, "scripts", "doctor.mjs"), "console.log('ok');\n");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "compat-demo", type: "module", scripts: { dev: "echo dev" } }),
    );
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      `export default {
  kind: "ui",
  stack: "web",
  verify: {
    cmd: "npm run dead-dev",
    doctorCmd: "node scripts/dead-doctor.mjs",
    screenshotCmd: "node scripts/dead-shot.mjs",
    fuzzCmd: "node scripts/dead-fuzz.mjs",
  },
};\n`,
    );
    runInit(dir, { dryRun: false, stack: "web", tools: "cursor,claude,copilot" });
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), "Run `npm run ghost-claude` and inspect `docs/gone.md`.\n");
    fs.writeFileSync(
      path.join(dir, ".cursor", "rules", "custom.mdc"),
      "Helper: `node scripts/gone-rule.mjs`.\n",
    );

    const badDoc = runDoctor(dir);
    assert.equal(badDoc.exitCode, 1, badDoc.text);
    assert.match(badDoc.text, /WARN\s+verify cmd — npm run dead-dev/);
    assert.match(badDoc.text, /FAIL\s+verify doctorCmd — node scripts\/dead-doctor\.mjs/);
    assert.match(badDoc.text, /FAIL\s+verify screenshotCmd — node scripts\/dead-shot\.mjs/);
    assert.match(badDoc.text, /FAIL\s+verify fuzzCmd — node scripts\/dead-fuzz\.mjs/);
    assert.match(badDoc.text, /WARN\s+doc path refs .*CLAUDE\.md -> docs\/gone\.md/);
    assert.match(badDoc.text, /WARN\s+doc command refs .*CLAUDE\.md -> npm run ghost-claude/);
    assert.match(badDoc.text, /WARN\s+doc command refs .*\.cursor\/rules\/custom\.mdc -> scripts\/gone-rule\.mjs/);

    const jsonRes = spawnSync(process.execPath, [BIN, "doctor", dir, "--json"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    assert.equal(jsonRes.status, 1, jsonRes.stdout + jsonRes.stderr);
    const parsed = JSON.parse(jsonRes.stdout);
    assert.ok(parsed.findings.some((f) => f.ruleId === "doctor/verify doctorCmd" && f.severity === "error"));
    assert.ok(parsed.findings.some((f) => f.ruleId === "doctor/doc command refs" && f.severity === "warn"));

    // Fix all refs (including regenerating AGENTS.md with the updated doctorCmd) and verify clean doctor + check output
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), "Run `npm run dev` and `node scripts/doctor.mjs`.\n");
    fs.writeFileSync(path.join(dir, ".cursor", "rules", "custom.mdc"), "Helper: `node scripts/doctor.mjs`.\n");
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      `export default {
  kind: "ui",
  stack: "web",
  verify: {
    cmd: "npm run dev",
    doctorCmd: "node scripts/doctor.mjs",
    screenshotCmd: "node scripts/doctor.mjs",
    fuzzCmd: "node scripts/doctor.mjs",
  },
};\n`,
    );
    runInit(dir, { dryRun: false, stack: "web", tools: "cursor,claude,copilot", force: true });
    fs.writeFileSync(path.join(dir, "CLAUDE.md"), "Run `npm run dev` and `node scripts/doctor.mjs`.\n");

    assert.deepEqual(findStaleDocCommands(dir, ["CLAUDE.md", ".cursor/rules/custom.mdc"]), []);
    const goodDoc = runDoctor(dir);
    assert.match(goodDoc.text, /PASS\s+verify doctorCmd — node scripts\/doctor\.mjs/);
    assert.match(goodDoc.text, /PASS\s+verify fuzzCmd — node scripts\/doctor\.mjs/);
    assert.match(goodDoc.text, /PASS\s+doc path refs — all referenced files exist/);
    assert.match(goodDoc.text, /PASS\s+doc command refs — all referenced scripts exist/);
    assert.doesNotMatch(goodDoc.text, /verify cmd/);

    const check = await runCheck(dir, { skip: ["lint", "integrity", "verify"] });
    assert.doesNotMatch(check.text, /WARN\s+doc/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("findStaleCommandRefs respects uiDir package.json fallback for monorepos", () => {
  const dir = makeTemp("gai-cmd-uidir-");
  try {
    fs.mkdirSync(path.join(dir, "apps", "web", "scripts"), { recursive: true });
    fs.writeFileSync(path.join(dir, "apps", "web", "scripts", "check.mjs"), "console.log('ok');\n");
    fs.writeFileSync(
      path.join(dir, "apps", "web", "package.json"),
      JSON.stringify({ name: "web", scripts: { dev: "vite" } }),
    );
    assert.deepEqual(findStaleCommandRefs("npm run dev", dir, "apps/web"), []);
    assert.deepEqual(findStaleCommandRefs("node scripts/check.mjs", dir, "apps/web"), []);
    assert.equal(findStaleCommandRefs("npm run nope", dir, "apps/web").length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
