import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Linter } from "eslint";
import plugin from "../src/eslint-plugin.mjs";
import { runVerifyDeps, verifyNpmPackages } from "../src/verify-deps.mjs";
import { normalizeEslintResults } from "../src/diagnostics.mjs";
import { summarizeRuleHits } from "../src/telemetry.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const binPath = path.join(repoRoot, "bin", "guard-ai.mjs");

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("package.json keeps heavy linting deps as optional peerDependencies", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  assert.deepEqual(Object.keys(pkg.dependencies), ["@clack/prompts"]);
  for (const name of ["eslint", "@typescript-eslint/parser", "typescript"]) {
    assert.ok(pkg.devDependencies?.[name], `expected ${name} in devDependencies`);
    assert.ok(pkg.peerDependencies?.[name], `expected ${name} in peerDependencies`);
    assert.equal(pkg.peerDependenciesMeta?.[name]?.optional, true, `expected ${name} peer to be optional`);
  }
});

test("verify-deps supports --offline mode and gracefully degrades network errors while still failing 404", async () => {
  const dir = makeTemp("gai-verify-offline-");
  try {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "offline-demo", dependencies: { lodash: "^4.17.21" } }),
    );

    let fetchCalled = false;
    const offlineRes = await runVerifyDeps(dir, {
      offline: true,
      fetchImpl: async () => {
        fetchCalled = true;
        throw new Error("should not be called");
      },
    });
    assert.equal(fetchCalled, false);
    assert.equal(offlineRes.exitCode, 0);
    assert.equal(offlineRes.fail, 0);
    assert.equal(offlineRes.warn, 1);
    assert.equal(offlineRes.offline, true);
    assert.ok(offlineRes.text.includes("offline — skipped registry"), offlineRes.text);

    const cliOffline = spawnSync(
      process.execPath,
      [binPath, "verify-deps", dir, "lodash", "--offline", "--json"],
      { encoding: "utf8" },
    );
    assert.equal(cliOffline.status, 0, cliOffline.stderr);
    const parsed = JSON.parse(cliOffline.stdout);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.summary.fail, 0);
    assert.equal(parsed.summary.warn, 1);

    const netErr = new TypeError("fetch failed");
    netErr.cause = Object.assign(new Error("getaddrinfo ENOTFOUND registry.npmjs.org"), { code: "ENOTFOUND" });
    const netRes = await verifyNpmPackages(["lodash"], {
      fetchImpl: async () => {
        throw netErr;
      },
    });
    assert.equal(netRes[0].status, "WARN");
    assert.equal(netRes[0].offline, true);
    assert.ok(netRes[0].reason.includes("--offline"), netRes[0].reason);

    const notFound = await verifyNpmPackages(["definitely-hallucinated-pkg-xyz"], {
      fetchImpl: async () => ({ status: 404, ok: false }),
    });
    assert.equal(notFound[0].status, "FAIL");
    assert.ok(notFound[0].reason.includes("404"), notFound[0].reason);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Windows backslash relative paths work in eslint-plugin, diagnostics, and telemetry", () => {
  const linter = new Linter({ configType: "flat" });
  const cfg = [
    {
      files: ["**/*.{ts,tsx}"],
      plugins: { "ui-guardrails": plugin },
      rules: {
        "ui-guardrails/no-raw-timers": "error",
        "ui-guardrails/no-product-use-effect": ["error", { renderer: ["src/renderer"], allow: ["src\\renderer\\legacy"] }],
      },
    },
  ];

  // Relative Windows test and hook paths should be exempted
  assert.equal(linter.verify("setTimeout(fn, 10);", cfg, { filename: "tests\\timer.ts" }).length, 0);
  assert.equal(linter.verify("setTimeout(fn, 10);", cfg, { filename: "__tests__\\timer.ts" }).length, 0);
  assert.equal(linter.verify("useEffect(() => {}, []);", cfg, { filename: "hooks\\useAuth.ts" }).length, 0);
  // Allow pattern with backslashes matches normalized renderer path
  assert.equal(
    linter.verify("useEffect(() => {}, []);", cfg, { filename: "src\\renderer\\legacy\\Widget.tsx" }).length,
    0,
  );
  // Product renderer file outside allow list still fails
  assert.equal(
    linter.verify("useEffect(() => {}, []);", cfg, { filename: "src\\renderer\\App.tsx" }).length,
    1,
  );

  // Diagnostics & telemetry normalize backslash relative paths even on POSIX hosts
  const diags = normalizeEslintResults("/repo", [
    {
      filePath: "src\\renderer\\App.tsx",
      messages: [{ ruleId: "ui-guardrails/no-raw-timers", severity: 2, line: 3, message: "timer" }],
    },
  ]);
  assert.equal(diags[0].file, "src/renderer/App.tsx");

  const hits = summarizeRuleHits("/repo", [
    { ruleId: "ui-guardrails/no-raw-timers", severity: "error", file: "src\\renderer\\App.tsx" },
  ]);
  assert.equal(hits.rules[0].file, "src/renderer/App.tsx");
});
