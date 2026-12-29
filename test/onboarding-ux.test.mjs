import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { runInit } from "../src/init.mjs";
import { runDoctor } from "../src/doctor.mjs";
import { renderConfigSource } from "../src/config.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.resolve(HERE, "..", "bin", "guard-ai.mjs");

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runCli(args, cwd) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: "utf8",
  });
}

test("CLI --help and init --yes --dry-run exit 0 and clarify --tools fallback and local-only burn-in", () => {
  const dir = makeTemp("gai-onboarding-cli-");
  try {
    fs.writeFileSync(path.join(dir, "CMakeLists.txt"), "find_package(Drogon REQUIRED)\n");

    const help = runCli(["--help"], dir);
    assert.equal(help.status, 0, help.stderr);
    assert.ok(help.stdout.includes("(default: detected, or antigravity)"), help.stdout);
    assert.ok(help.stdout.includes("local-only"), help.stdout);
    assert.ok(help.stdout.includes("no upload"), help.stdout);

    const dryRun = runCli(["init", dir, "--yes", "--dry-run"], dir);
    assert.equal(dryRun.status, 0, dryRun.stderr);
    assert.ok(dryRun.stdout.includes("presets: drogon"), dryRun.stdout);
    assert.ok(dryRun.stdout.includes("local-only logging to .guardrails/log.jsonl"), dryRun.stdout);
    assert.ok(dryRun.stdout.includes("--no-burn-in"), dryRun.stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("--stack react,drogon and --stack openwrt are accepted cleanly and emit JSDoc-typed extends config", () => {
  const fullstackDir = makeTemp("gai-onboarding-react-drogon-");
  const openwrtDir = makeTemp("gai-onboarding-openwrt-");
  try {
    const full = runInit(fullstackDir, { dryRun: false, stack: "react,drogon" });
    assert.ok(full.text.includes("presets: react, drogon"), full.text);
    const fullCfg = fs.readFileSync(path.join(fullstackDir, "guard.config.mjs"), "utf8");
    assert.ok(fullCfg.includes("@type {import(\"guard-ai\").FullstackGuardConfig}"), fullCfg);
    assert.ok(fullCfg.includes("export default {"), fullCfg);
    assert.ok(fullCfg.includes('extends: ["react","drogon"]'), fullCfg);
    assert.ok(!fullCfg.includes('import { defineConfig } from "guard-ai"'), fullCfg);

    const owrt = runInit(openwrtDir, { dryRun: false, stack: "openwrt" });
    assert.ok(owrt.text.includes("presets: openwrt"), owrt.text);
    const owrtCfg = fs.readFileSync(path.join(openwrtDir, "guard.config.mjs"), "utf8");
    assert.ok(owrtCfg.includes("export default {"), owrtCfg);
    assert.ok(owrtCfg.includes('extends: ["openwrt"]'), owrtCfg);

    const owrtDoc = runDoctor(openwrtDir, { kind: "cpp", openwrt: true, burnIn: false });
    assert.ok(owrtDoc.text.includes("UCI keys"), owrtDoc.text);

    const rendered = renderConfigSource({
      kind: "cpp",
      stack: "drogon",
      presets: ["cpp", "openwrt"],
      tools: ["antigravity"],
      burnIn: true,
    });
    assert.ok(rendered.includes('extends: ["cpp","openwrt"]'), rendered);
    assert.ok(!rendered.includes("kind:"), rendered);
  } finally {
    fs.rmSync(fullstackDir, { recursive: true, force: true });
    fs.rmSync(openwrtDir, { recursive: true, force: true });
  }
});

test("plain Drogon project omits nonexistent dirs and omits UCI keys", () => {
  const dir = makeTemp("gai-onboarding-drogon-");
  try {
    fs.writeFileSync(path.join(dir, "CMakeLists.txt"), "find_package(Drogon REQUIRED)\n");
    const init = runInit(dir, { dryRun: false });
    assert.ok(init.text.includes("local-only"), init.text);
    assert.ok(init.text.includes("--no-burn-in"), init.text);

    const cfgText = fs.readFileSync(path.join(dir, "guard.config.mjs"), "utf8");
    assert.ok(cfgText.includes('extends: ["drogon"]'), cfgText);
    assert.ok(!cfgText.includes("dirs:"), cfgText);
    assert.ok(!cfgText.includes("platforms"), cfgText);

    const featureMap = fs.readFileSync(path.join(dir, "docs", "feature-map.md"), "utf8");
    assert.ok(!featureMap.includes("UCI keys"), featureMap);
    assert.ok(!featureMap.includes("UCI sections"), featureMap);

    const doc = runDoctor(dir, { kind: "cpp", stack: "drogon", openwrt: false, burnIn: true });
    assert.ok(!doc.text.includes("UCI keys"), doc.text);
    assert.ok(doc.text.includes("populate routes and topics"), doc.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
