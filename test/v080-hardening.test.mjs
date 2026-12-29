import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

import { globToRegExp, stripJsCode, validateCustomRuleSchemas } from "../src/custom-rules.mjs";
import { runInit } from "../src/init.mjs";
import { runDoctor } from "../src/doctor.mjs";
import { readNpmrcRegistries, resolveRegistryForPackage, runVerifyDeps } from "../src/verify-deps.mjs";

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

test("stripJsCode skips regex literals so quotes inside regexes do not swallow subsequent code", () => {
  const src = `const re = /'/;\nconst bad = eval("1");\nconst r2 = /}/g;\nconst alsoBad = eval("2");\n`;
  const stripped = stripJsCode(src);
  assert.ok(stripped.includes("eval("), stripped);
  assert.equal((stripped.match(/\beval\s*\(/g) ?? []).length, 2, stripped);
  assert.ok(!stripped.includes("/'/"), stripped);
});

test("globToRegExp caps brace expansion at 128 patterns", () => {
  const big = "{a,b}{c,d}{e,f}{g,h}{i,j}{k,l}{m,n}{o,p}{q,r}.js";
  const re = globToRegExp(big);
  assert.ok(re instanceof RegExp);
  assert.ok(re.source.split("|").length <= 128, `expected <=128 branches, got ${re.source.split("|").length}`);
});

test("validateCustomRuleSchemas warns on >512 char regex and nested quantifiers", () => {
  const longPattern = "a".repeat(520);
  const warnings = validateCustomRuleSchemas({
    customRules: [
      { id: "too-long", files: "src/**/*.js", match: longPattern, message: "long" },
      { id: "redos", files: "src/**/*.js", match: "(a+)+$", message: "backtrack" },
    ],
  });
  assert.ok(warnings.some((w) => w.includes("exceeds safe limit (512)")), warnings.join("; "));
  assert.ok(warnings.some((w) => w.includes("catastrophic backtracking")), warnings.join("; "));
});

test("gai upgrade prunes unmodified stale managed files and preserves edited ones with WARN", () => {
  const dir = makeTemp("gai-v080-prune-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "prune-demo", type: "module" }, null, 2));
    fs.writeFileSync(path.join(dir, "src", "index.js"), "export const ok = 1;\n");
    runInit(dir, { dryRun: false, stack: "web", tools: ["antigravity"], burnIn: false });

    // Simulate an unmodified obsolete managed file and an edited obsolete managed file
    const staleCleanRel = ".guardrails/old-clean.md";
    const staleEditedRel = ".guardrails/old-edited.md";
    fs.writeFileSync(path.join(dir, staleCleanRel), "old clean\n");
    fs.writeFileSync(path.join(dir, staleEditedRel), "user edited\n");
    const manifestPath = path.join(dir, ".guardrails", "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.files[staleCleanRel] = { hash: sha("old clean\n"), kind: "managed" };
    manifest.files[staleEditedRel] = { hash: sha("original\n"), kind: "managed" };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

    const res = runInit(dir, { dryRun: false, stack: "web", tools: ["antigravity"], burnIn: false, prune: true });
    assert.ok(res.text.includes("prune"), res.text);
    assert.ok(res.text.includes("warn-stale"), res.text);
    assert.equal(fs.existsSync(path.join(dir, staleCleanRel)), false);
    assert.equal(fs.existsSync(path.join(dir, staleEditedRel)), true);
    assert.equal(fs.readFileSync(path.join(dir, staleEditedRel), "utf8"), "user edited\n");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("doctor warns on nested .github/workflows/ui-guardrails.yml and guides to gai upgrade", () => {
  const gitRoot = makeTemp("gai-v080-nested-wf-");
  try {
    spawnSync("git", ["init", "-q"], { cwd: gitRoot });
    const sub = path.join(gitRoot, "apps", "web");
    fs.mkdirSync(path.join(sub, ".github", "workflows"), { recursive: true });
    fs.mkdirSync(path.join(sub, "src"), { recursive: true });
    fs.writeFileSync(path.join(sub, "package.json"), JSON.stringify({ name: "sub", type: "module" }, null, 2));
    fs.writeFileSync(path.join(sub, "src", "index.js"), "export const ok = 1;\n");
    fs.writeFileSync(path.join(sub, ".github", "workflows", "ui-guardrails.yml"), "name: old\n");
    fs.mkdirSync(path.join(sub, ".guardrails"), { recursive: true });
    fs.writeFileSync(path.join(sub, ".guardrails", "manifest.json"), JSON.stringify({ version: 1, cliVersion: "0.4.0", files: {} }));

    const doc = runDoctor(sub);
    assert.ok(doc.text.includes("WARN  nested CI workflow"), doc.text);
    assert.ok(doc.text.includes("run gai upgrade"), doc.text);
  } finally {
    fs.rmSync(gitRoot, { recursive: true, force: true });
  }
});

test("verify-deps reads .npmrc registries (ignoring tokens) and supports --base merge-base diff", async () => {
  const dir = makeTemp("gai-v080-verify-deps-");
  try {
    spawnSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
    spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    spawnSync("git", ["config", "user.name", "Test"], { cwd: dir });
    spawnSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir });

    fs.writeFileSync(
      path.join(dir, ".npmrc"),
      [
        "registry=https://registry.example.com/",
        "@corp:registry=https://npm.corp.internal/",
        "//npm.corp.internal/:_authToken=SECRET_SHOULD_NOT_BE_READ",
      ].join("\n"),
    );
    const registries = readNpmrcRegistries(dir);
    assert.equal(registries.defaultRegistry, "https://registry.example.com");
    assert.equal(registries.scoped["@corp"], "https://npm.corp.internal");
    assert.equal(JSON.stringify(registries).includes("SECRET_SHOULD_NOT_BE_READ"), false);
    assert.equal(resolveRegistryForPackage("@corp/ui", registries), "https://npm.corp.internal");
    assert.equal(resolveRegistryForPackage("lodash", registries), "https://registry.example.com");

    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "dep-demo", dependencies: { lodash: "^4.17.21" } }, null, 2));
    spawnSync("git", ["add", "."], { cwd: dir });
    spawnSync("git", ["commit", "-qm", "base"], { cwd: dir });

    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "dep-demo", dependencies: { lodash: "^4.17.21", "@corp/widget": "^1.0.0" } }, null, 2),
    );
    spawnSync("git", ["add", "."], { cwd: dir });
    spawnSync("git", ["commit", "-qm", "add corp widget"], { cwd: dir });

    const requested = [];
    const res = await runVerifyDeps(dir, {
      base: "HEAD~1",
      fetchImpl: async (url) => {
        requested.push(url);
        return {
          ok: true,
          status: 200,
          json: async () => ({ "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": {} } }),
        };
      },
    });
    assert.equal(res.exitCode, 0, res.text);
    assert.deepEqual(requested, ["https://npm.corp.internal/@corp%2Fwidget"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
