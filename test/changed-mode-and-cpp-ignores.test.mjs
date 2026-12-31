import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isIgnoredCppPath } from "../src/cpp-scan.mjs";
import { runDrogonLint } from "../src/drogon-lint.mjs";
import { collectChangedFiles } from "../src/changed-files.mjs";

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

function initGitRepo(dir) {
  spawnSync("git", ["init", "-q"], { cwd: dir });
  spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  spawnSync("git", ["config", "user.name", "Tester"], { cwd: dir });
}

test("isIgnoredCppPath ignores 3rdparty by default, keeps kernel unignored, and respects cfg.ignores", () => {
  assert.equal(isIgnoredCppPath("3rdparty/zlib/foo.c"), true);
  assert.equal(isIgnoredCppPath("deps/3rdparty/bar.hpp"), true);
  assert.equal(isIgnoredCppPath("third_party/baz.cpp"), true);
  assert.equal(isIgnoredCppPath("kernel/net/core.c"), false);
  assert.equal(isIgnoredCppPath("kernel/net/core.c", ["kernel/"]), true);
  assert.equal(isIgnoredCppPath("kernel/net/core.c", ["kernel"]), true);
  assert.equal(isIgnoredCppPath("src/gen/proto.pb.cc", ["**/*.pb.cc"]), true);
  assert.equal(isIgnoredCppPath("src/app.cpp", ["kernel/", "**/*.pb.cc"]), false);
});

test("runDrogonLint honors explicit files whitelist and cfg.ignores (skips deleted and ignored entries)", () => {
  const dir = makeTemp("gai-drogon-files-");
  try {
    fs.mkdirSync(path.join(dir, "core"), { recursive: true });
    fs.mkdirSync(path.join(dir, "3rdparty"), { recursive: true });
    fs.mkdirSync(path.join(dir, "kernel"), { recursive: true });

    fs.writeFileSync(path.join(dir, "core", "bad.cpp"), "int f() { return system(\"ls\"); }\n");
    fs.writeFileSync(path.join(dir, "core", "clean.cpp"), "int ok() { return 42; }\n");
    fs.writeFileSync(path.join(dir, "3rdparty", "vendor.cpp"), "int v() { return system(\"id\"); }\n");
    fs.writeFileSync(path.join(dir, "kernel", "legacy.cpp"), "int k() { return system(\"uname\"); }\n");

    // Full scan ignores 3rdparty by default and kernel via ignores
    const full = runDrogonLint(dir, { ignores: ["kernel/"], checkStdoutLogging: false });
    assert.equal(full.fail > 0, true);
    assert.ok(full.findings.every((f) => f.file === "core/bad.cpp"), JSON.stringify(full.findings));

    // Whitelist only clean.cpp + deleted.cpp + ignored 3rdparty/vendor.cpp -> PASS (0 findings)
    const whitelisted = runDrogonLint(dir, {
      files: ["core/clean.cpp", "core/deleted.cpp", "3rdparty/vendor.cpp", "kernel/legacy.cpp"],
      ignores: ["kernel/"],
      checkStdoutLogging: false,
    });
    assert.equal(whitelisted.exitCode, 0, whitelisted.text);
    assert.equal(whitelisted.findings.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("gai lint --changed and gai check --changed scan only modified files and ignore untouched legacy bad C++", () => {
  const dir = makeTemp("gai-changed-mode-");
  try {
    initGitRepo(dir);
    fs.mkdirSync(path.join(dir, "core"), { recursive: true });
    fs.writeFileSync(path.join(dir, "CMakeLists.txt"), "project(demo)\n");
    fs.writeFileSync(path.join(dir, "core", "legacy_bad.cpp"), "int legacy() { return system(\"ls\"); }\n");
    fs.writeFileSync(path.join(dir, "core", "touched.cpp"), "int init_fn() { return 1; }\n");
    spawnSync("git", ["add", "."], { cwd: dir });
    spawnSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir });

    // Modify only touched.cpp cleanly
    fs.writeFileSync(path.join(dir, "core", "touched.cpp"), "int init_fn() { return 2; }\n");
    const changed = collectChangedFiles(dir);
    assert.deepEqual(changed, ["core/touched.cpp"]);

    // Full lint fails on legacy_bad.cpp
    const fullLint = runCli(["lint", dir, "--no-burn-in"]);
    assert.equal(fullLint.status, 1, fullLint.stdout + fullLint.stderr);

    // --changed lint ignores untouched legacy_bad.cpp and passes
    const changedLint = runCli(["lint", dir, "--changed", "--no-burn-in"]);
    assert.equal(changedLint.status, 0, changedLint.stdout + changedLint.stderr);

    // --changed check also passes on clean modified file
    const changedCheck = runCli(["check", dir, "--changed", "--no-burn-in", "--skip", "docs,verify"]);
    assert.equal(changedCheck.status, 0, changedCheck.stdout + changedCheck.stderr);

    // scope: "changed" in guard.config.mjs behaves the same without CLI flag
    fs.writeFileSync(path.join(dir, "guard.config.mjs"), 'export default { kind: "cpp", scope: "changed", burnIn: false };\n');
    const cfgChangedLint = runCli(["lint", dir, "--no-burn-in"]);
    assert.equal(cfgChangedLint.status, 0, cfgChangedLint.stdout + cfgChangedLint.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("changed mode scopes customRules, skips whole-repo lintCmd, validates scope, and supports --skip evidence", async () => {
  const { runCustomRules } = await import("../src/custom-rules.mjs");
  const { collectUnknownKeyWarnings } = await import("../src/config.mjs");
  const warnings = collectUnknownKeyWarnings({ scope: "partial" });
  assert.ok(warnings.some((w) => w.includes("invalid scope 'partial'")), JSON.stringify(warnings));

  const dir = makeTemp("gai-changed-followups-");
  try {
    initGitRepo(dir);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "demo", type: "module", dependencies: { react: "^19.0.0" } }, null, 2) + "\n",
    );
    fs.writeFileSync(path.join(dir, "src", "legacy.js"), "const x = FORBIDDEN_CALL();\n");
    fs.writeFileSync(path.join(dir, "src", "clean.jsx"), "export function Clean() { return <div/>; }\n");
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      [
        "export default {",
        '  kind: "ui",',
        '  scope: "changed",',
        "  burnIn: false,",
        '  lintCmd: "node -e \\"process.exit(1)\\"",',
        '  customRules: [{ id: "no-forbidden", files: "src/**/*.js", match: "FORBIDDEN_CALL", message: "forbidden" }],',
        "};",
        "",
      ].join("\n"),
    );
    spawnSync("git", ["add", "."], { cwd: dir });
    spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });

    // Direct runCustomRules whitelist ignores legacy.js and catches it when listed
    const skipped = runCustomRules(dir, {
      customRules: [{ id: "no-forbidden", files: "src/**/*.js", match: "FORBIDDEN_CALL", message: "forbidden" }],
      files: ["src/clean.jsx"],
    });
    assert.equal(skipped.exitCode, 0);
    assert.equal(skipped.findings.length, 0);

    const caught = runCustomRules(dir, {
      customRules: [{ id: "no-forbidden", files: "src/**/*.js", match: "FORBIDDEN_CALL", message: "forbidden" }],
      files: ["src/legacy.js"],
    });
    assert.equal(caught.exitCode, 1);
    assert.equal(caught.findings.length, 1);

    // Touch clean.jsx only -> customRules & lintCmd must not fail in --changed mode
    fs.writeFileSync(path.join(dir, "src", "clean.jsx"), "export function Clean() { return <span>ok</span>; }\n");
    const chk = runCli(["check", dir, "--changed", "--no-burn-in", "--skip", "docs,evidence"]);
    assert.match(chk.stdout, /PASS\s+custom rules.*0 violations/);
    assert.match(chk.stdout, /SKIP\s+verification evidence/);
    assert.doesNotMatch(chk.stdout, /no-forbidden/);
    assert.doesNotMatch(chk.stdout, /FAIL\s+external lint/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
