import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runDoctor } from "../src/doctor.mjs";
import { checkReadmeLinks } from "../scripts/release-check.mjs";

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

function assertNormalizedJson(stdout, expectedCmd) {
  assert.doesNotMatch(stdout, /\x1b\[/);
  assert.doesNotMatch(stdout, /gai v\d/);
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.command, expectedCmd);
  assert.equal(typeof parsed.ok, "boolean");
  assert.equal(typeof parsed.exitCode, "number");
  assert.equal(typeof parsed.summary?.fail, "number");
  assert.equal(typeof parsed.summary?.warn, "number");
  assert.ok(Array.isArray(parsed.findings));
  for (const f of parsed.findings) {
    assert.equal(typeof f.ruleId, "string");
    assert.ok(f.severity === "error" || f.severity === "warn", `unexpected severity: ${f.severity}`);
    assert.equal(typeof f.file, "string");
    if (f.line !== undefined) assert.equal(typeof f.line, "number");
    if (f.message !== undefined) assert.equal(typeof f.message, "string");
  }
  return parsed;
}

test("all commands emit normalized --json with zero banner noise", () => {
  const dir = makeTemp("gai-v100-json-all-");
  try {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "json-all" }, null, 2));

    const lint = runCli(["lint", dir, "--json", "--no-burn-in"]);
    assertNormalizedJson(lint.stdout, "lint");

    const check = runCli(["check", dir, "--json", "--no-burn-in"]);
    assertNormalizedJson(check.stdout, "check");

    const doctor = runCli(["doctor", dir, "--json", "--no-burn-in"]);
    const docJson = assertNormalizedJson(doctor.stdout, "doctor");
    assert.ok(docJson.findings.length > 0);
    assert.ok(docJson.findings.every((f) => f.ruleId.startsWith("doctor/")));

    const verifyDeps = runCli(["verify-deps", dir, "--json", "--no-burn-in"]);
    assertNormalizedJson(verifyDeps.stdout, "verify-deps");

    // Seed a git repo with a test tampering finding to exercise non-empty integrity JSON mapping
    spawnSync("git", ["init", "-q"], { cwd: dir });
    spawnSync("git", ["config", "user.email", "t@example.com"], { cwd: dir });
    spawnSync("git", ["config", "user.name", "Tester"], { cwd: dir });
    fs.mkdirSync(path.join(dir, "test"), { recursive: true });
    const testFile = path.join(dir, "test", "a.test.js");
    fs.writeFileSync(testFile, 'test("ok", () => {});\n');
    spawnSync("git", ["add", "."], { cwd: dir });
    spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
    fs.writeFileSync(testFile, 'test.skip("ok", () => {});\n');

    const integrity = runCli(["integrity", dir, "--json", "--no-burn-in"]);
    const intJson = assertNormalizedJson(integrity.stdout, "integrity");
    assert.equal(intJson.exitCode, 1);
    assert.ok(intJson.findings.length > 0);
    assert.ok(intJson.findings.some((f) => f.severity === "error" && f.ruleId.length > 0 && f.file.includes("a.test.js")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("non-TTY gai init and gai upgrade without --yes exit with code 2", () => {
  const dir = makeTemp("gai-non-tty-exit2-");
  try {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "non-tty" }, null, 2));

    const initRes = runCli(["init", dir]);
    assert.equal(initRes.status, 2, initRes.stdout + initRes.stderr);
    assert.match(initRes.stderr, /--yes/);

    const upRes = runCli(["upgrade", dir]);
    assert.equal(upRes.status, 2, upRes.stdout + upRes.stderr);
    assert.match(upRes.stderr, /--yes/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("package.json files include docs and checkReadmeLinks catches missing or unpackaged links", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  assert.ok(pkg.files.includes("docs"));
  assert.ok(checkReadmeLinks(REPO_ROOT, pkg.files).ok);

  const dir = makeTemp("gai-readme-links-");
  try {
    fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "docs", "guide.md"), "# guide\n");
    fs.writeFileSync(path.join(dir, "README.md"), "See [guide](docs/guide.md) and [missing](docs/missing.md).\n");

    const missing = checkReadmeLinks(dir, ["README.md", "docs"]);
    assert.equal(missing.ok, false);
    assert.ok(missing.errors.some((e) => e.includes("does not exist")));

    const unpackaged = checkReadmeLinks(dir, ["README.md"]);
    assert.equal(unpackaged.ok, false);
    assert.ok(unpackaged.errors.some((e) => e.includes("not included in package.json files")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("doctor accepts tool-scoped Electron instructions when all enabled adapters have them", () => {
  const dir = makeTemp("gai-doctor-electron-tools-");
  try {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "elec-app", devDependencies: { electron: "^30.0.0" } }, null, 2),
    );
    fs.writeFileSync(path.join(dir, "AGENTS.md"), "<!-- ui-guardrails:start -->\n<!-- ui-guardrails:end -->\n");
    fs.mkdirSync(path.join(dir, ".guardrails"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".guardrails", "BACKGROUND.md"), "# bg\n");
    fs.writeFileSync(
      path.join(dir, ".guardrails", "manifest.json"),
      JSON.stringify({ version: 1, tools: ["copilot", "cursor"] }, null, 2),
    );

    const domains = ["electron-main", "electron-preload-ipc", "electron-renderer"];
    // Missing everywhere -> FAIL
    const failDoc = runDoctor(dir, { kind: "ui", stack: "electron", tools: ["copilot", "cursor"], burnIn: false });
    const failRow = failDoc.rows.find((r) => r.label === "Electron instructions");
    assert.equal(failRow?.status, "FAIL");

    // Present only in copilot (cursor missing) -> still FAIL
    fs.mkdirSync(path.join(dir, ".github", "instructions"), { recursive: true });
    for (const id of domains) {
      fs.writeFileSync(path.join(dir, ".github", "instructions", `${id}.instructions.md`), `# ${id}\n`);
    }
    const partialDoc = runDoctor(dir, { kind: "ui", stack: "electron", tools: ["copilot", "cursor"], burnIn: false });
    assert.equal(partialDoc.rows.find((r) => r.label === "Electron instructions")?.status, "FAIL");

    // Present in both copilot and cursor -> PASS without .guardrails/instructions/
    fs.mkdirSync(path.join(dir, ".cursor", "rules"), { recursive: true });
    for (const id of domains) {
      fs.writeFileSync(path.join(dir, ".cursor", "rules", `${id}.mdc`), `# ${id}\n`);
    }
    const passDoc = runDoctor(dir, { kind: "ui", stack: "electron", tools: ["copilot", "cursor"], burnIn: false });
    const passRow = passDoc.rows.find((r) => r.label === "Electron instructions");
    assert.equal(passRow?.status, "PASS", passDoc.text);
    assert.match(passRow?.detail ?? "", /tool-scoped/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
