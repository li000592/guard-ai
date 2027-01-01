import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import plugin from "../src/eslint-plugin.mjs";
import { buildGuardrailsRules } from "../src/rules-preset.mjs";
import { createOxlintConfig } from "../src/oxlint.mjs";
import { resolveBundledTsParser } from "../src/eslint-config.mjs";
import { analyzeDiffIntegrity } from "../src/integrity.mjs";
import { evaluatePerfMetrics, parsePerfMetricsJson, runPerf } from "../src/perf.mjs";
import { runCheck, runDoctor } from "../src/doctor.mjs";
import { runInit } from "../src/init.mjs";

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(REPO_ROOT, "bin", "guard-ai.mjs");

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("electron-boundary forbidTypeImports blocks type-only cross-process imports only when opted in", async () => {
  const dir = makeTemp("gai-elec-forbid-types-");
  try {
    const code = 'import type { Config } from "./electron/types";\nexport type X = Config;\n';
    const filePath = path.join(dir, "src", "App.tsx");
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, code);

    const lintWith = async (forbidTypeImports) => {
      const rules = buildGuardrailsRules({
        stackKind: "electron",
        dirs: {
          main: ["src/electron"],
          preload: ["src/electron/preload.ts"],
          renderer: ["src"],
          ...(forbidTypeImports ? { forbidTypeImports: true } : {}),
        },
      });
      const eslint = new ESLint({
        cwd: dir,
        overrideConfigFile: true,
        overrideConfig: [
          {
            files: ["**/*.{ts,tsx}"],
            languageOptions: {
              parser: resolveBundledTsParser(),
              parserOptions: { ecmaVersion: "latest", sourceType: "module", ecmaFeatures: { jsx: true } },
            },
            plugins: { "ui-guardrails": plugin },
            rules: { "ui-guardrails/electron-boundary": rules["ui-guardrails/electron-boundary"] },
          },
        ],
      });
      return (await eslint.lintFiles([filePath]))[0].messages;
    };

    const allowed = await lintWith(false);
    assert.equal(allowed.length, 0, JSON.stringify(allowed));

    const blocked = await lintWith(true);
    assert.equal(blocked.length, 1, JSON.stringify(blocked));
    assert.equal(blocked[0].ruleId, "ui-guardrails/electron-boundary");

    const oxCfg = createOxlintConfig({
      stack: "electron",
      electronLayout: { main: ["src/electron"], preload: ["src/electron/preload.ts"], renderer: ["src"], forbidTypeImports: true },
    });
    assert.equal(oxCfg.rules["ui-guardrails/electron-boundary"][1].forbidTypeImports, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("no-hot-path-allocations flags allocations inside functions only in *.hot.* files", async () => {
  const dir = makeTemp("gai-hot-path-");
  try {
    const eslint = new ESLint({
      cwd: dir,
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ["**/*.{ts,js}"],
          languageOptions: {
            parser: resolveBundledTsParser(),
            parserOptions: { ecmaVersion: "latest", sourceType: "module" },
          },
          plugins: { "ui-guardrails": plugin },
          rules: { "ui-guardrails/no-hot-path-allocations": "error" },
        },
      ],
    });

    const badHot = `
const sharedBuf = new Float32Array(16);
const scratch = { x: 0 };
export function tick() {
  const tmp = { y: 1 };
  const arr = [1, 2];
  const vec = new Float32Array(4);
  return tmp.y + arr[0] + vec[0] + sharedBuf[0] + scratch.x;
}
`;
    const normalFile = `export function tick() { return { y: [1, 2] }; }\n`;
    const cleanHot = `
const scratch = { y: 0 };
export function tick(v) {
  if (v < 0) throw new Error("negative");
  scratch.y = v;
  return scratch.y;
}
`;

    const badRes = (await eslint.lintText(badHot, { filePath: path.join(dir, "src/sim/tick.hot.ts") }))[0];
    assert.equal(badRes.errorCount, 3, JSON.stringify(badRes.messages));

    const normalRes = (await eslint.lintText(normalFile, { filePath: path.join(dir, "src/sim/tick.ts") }))[0];
    assert.equal(normalRes.errorCount, 0, JSON.stringify(normalRes.messages));

    const cleanRes = (await eslint.lintText(cleanHot, { filePath: path.join(dir, "src/sim/clean.hot.ts") }))[0];
    assert.equal(cleanRes.errorCount, 0, JSON.stringify(cleanRes.messages));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("perf baseline saves metrics and flags regressions or budget violations", () => {
  const dir = makeTemp("gai-perf-");
  try {
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      `export default { kind: "ui", stack: "web", verify: { perfBudgets: { typingP90Ms: { max: 16.6 }, coldLaunchMs: { maxRegressionPct: 5 } } } };\n`,
    );
    const benchPath = path.join(dir, "bench.json");
    fs.writeFileSync(benchPath, JSON.stringify({ coldLaunchMs: 1000, typingP90Ms: 8.5 }));

    const saveRes = spawnSync(process.execPath, [BIN, "perf", dir, "--input", "bench.json", "--update", "--json"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    assert.equal(saveRes.status, 0, saveRes.stdout + saveRes.stderr);
    assert.equal(fs.existsSync(path.join(dir, ".guardrails", "perf-baseline.json")), true);

    const passRes = runPerf(dir, {
      cfg: { verify: { perfBudgets: { typingP90Ms: { max: 16.6 }, coldLaunchMs: { maxRegressionPct: 5 } } } },
      inputPath: "bench.json",
    });
    assert.equal(passRes.exitCode, 0, passRes.text);

    fs.writeFileSync(benchPath, JSON.stringify({ coldLaunchMs: 1120, typingP90Ms: 18.2 }));
    const failRes = spawnSync(process.execPath, [BIN, "perf", dir, "--input", "bench.json", "--json"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    assert.equal(failRes.status, 1, failRes.stdout + failRes.stderr);
    const parsed = JSON.parse(failRes.stdout);
    assert.equal(parsed.summary.fail, 2);
    assert.ok(parsed.findings.some((f) => f.ruleId === "perf/coldLaunchMs"));
    assert.ok(parsed.findings.some((f) => f.ruleId === "perf/typingP90Ms"));

    assert.deepEqual(parsePerfMetricsJson("info line\n{\"metrics\":{\"fps\":60}}"), { fps: 60 });
    assert.equal(evaluatePerfMetrics({ a: 120 }, { baseline: { metrics: { a: 100 } } }).exitCode, 1);
    assert.equal(evaluatePerfMetrics({ errors: 1 }, { baseline: { metrics: { errors: 0 } } }).exitCode, 1);
    assert.equal(evaluatePerfMetrics({ errors: 0 }, { baseline: { metrics: { errors: 0 } } }).exitCode, 0);
    assert.equal(
      evaluatePerfMetrics({ errors: 1 }, { baseline: { metrics: { errors: 0 } }, budgets: { errors: { max: 2 } } }).exitCode,
      0,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("integrity catches added secrets without echoing raw values and ignores placeholders", () => {
  const fakeAws = ["AKIA", "IOSFODNN7EXAMPLE"].join(""); // placeholder token ignored
  const realShapeAws = ["AKIA", "1234567890ABCDEF"].join("");
  const privKey = ["-----BEGIN ", "RSA PRIVATE KEY-----"].join("");
  const diff = [
    "diff --git a/src/config.ts b/src/config.ts",
    "--- a/src/config.ts",
    "+++ b/src/config.ts",
    "@@ -0,0 +1,5 @@",
    `+const sample = "${fakeAws}";`,
    `+const leaked = "${realShapeAws}";`,
    `+const disguised = "${realShapeAws}"; // example`,
    `+const key = "${privKey}";`,
    `+const normal = "hello";`,
    "diff --git a/config/app.json b/config/app.json",
    "--- a/config/app.json",
    "+++ b/config/app.json",
    "@@ -0,0 +1,3 @@",
    "{",
    `+  "awsKey": "${realShapeAws}"`,
    "}",
  ].join("\n");

  const findings = analyzeDiffIntegrity(diff);
  const secrets = findings.filter((f) => f.kind === "secret-detected");
  assert.equal(secrets.length, 4, JSON.stringify(secrets));
  assert.ok(secrets.some((f) => f.file === "config/app.json" && f.message.includes("aws-access-key")));
  assert.ok(secrets.some((f) => f.message.includes("private-key")));
  for (const f of secrets) {
    assert.equal(f.message.includes(realShapeAws), false, "secret value must be redacted");
  }
});

test("verify.formalCmd is checked by doctor and executed by gai check when configured", async () => {
  const dir = makeTemp("gai-formal-");
  try {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "formal-demo", scripts: { dev: "vite" } }));
    runInit(dir, { dryRun: false, stack: "web" });

    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      `export default { kind: "ui", stack: "web", verify: { cmd: "npm run dev", formalCmd: "node scripts/missing-formal.mjs" } };\n`,
    );
    const badDoc = runDoctor(dir);
    assert.match(badDoc.text, /FAIL\s+verify formalCmd — node scripts\/missing-formal\.mjs/);

    fs.writeFileSync(path.join(dir, "scripts", "formal.mjs"), `console.log("TLC ok");\nprocess.exit(process.env.FORMAL_FAIL ? 1 : 0);\n`);
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      `export default { kind: "ui", stack: "web", verify: { cmd: "npm run dev", formalCmd: "node scripts/formal.mjs" } };\n`,
    );
    const goodDoc = runDoctor(dir);
    assert.match(goodDoc.text, /PASS\s+verify formalCmd — node scripts\/formal\.mjs/);

    const checkOk = await runCheck(dir, { skip: ["lint", "integrity", "docs"], userConfig: { verify: { formalCmd: "node scripts/formal.mjs" } } });
    assert.match(checkOk.text, /PASS\s+verify formalCmd/);
    assert.match(checkOk.text, /TLC ok/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("scripts/verify.mjs supports --snapshot and --aria-click via Playwright semantic locators", async () => {
  const dir = makeTemp("gai-aria-");
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<button>Settings</button>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  const url = `http://127.0.0.1:${port}`;
  try {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "aria-demo", type: "module", scripts: { dev: "vite" } }));
    runInit(dir, { dryRun: false, stack: "web" });

    // Missing --accessible-name exits 2
    const badArgs = spawnSync(process.execPath, [path.join(dir, "scripts", "verify.mjs"), "--aria-click"], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(badArgs.status, 2, badArgs.stderr);

    // Install minimal fake playwright shim to exercise snapshot + aria-click end-to-end
    const pwDir = path.join(dir, "node_modules", "playwright");
    fs.mkdirSync(pwDir, { recursive: true });
    fs.writeFileSync(path.join(pwDir, "package.json"), JSON.stringify({ name: "playwright", main: "index.cjs" }));
    fs.writeFileSync(
      path.join(pwDir, "index.cjs"),
      `let clicked = false;
exports.chromium = {
  async launch() {
    return {
      async newPage() {
        return {
          on() {},
          async goto() {},
          async waitForTimeout() {},
          url() { return "${url}"; },
          locator() {
            return {
              async ariaSnapshot() { return clicked ? '- heading "Settings Open"' : '- button "Settings"'; },
            };
          },
          getByRole(_role, opts) {
            const match = opts && opts.name === "Settings";
            return {
              async count() { return match ? 1 : 0; },
              first() { return { async click() { clicked = true; } }; },
            };
          },
          getByLabel() { return { or() { return this; }, async count() { return 0; } }; },
        };
      },
      async close() {},
    };
  },
};\n`,
    );

    const runNodeAsync = (scriptArgs) =>
      new Promise((resolve) => {
        execFile(process.execPath, scriptArgs, { cwd: dir, encoding: "utf8" }, (err, stdout, stderr) => {
          const status = err && typeof err === "object" && "code" in err && Number.isInteger(err.code) ? err.code : err ? 1 : 0;
          resolve({ status, stdout: stdout ?? "", stderr: stderr ?? "" });
        });
      });

    const snap = await runNodeAsync([
      path.join(dir, "scripts", "verify.mjs"),
      "--snapshot",
      url,
      "--out",
      "snap.txt",
      "--wait",
      "0",
      "--no-launch",
    ]);
    assert.equal(snap.status, 0, snap.stdout + snap.stderr);
    assert.match(snap.stdout, /PASS\s+snapshot — \.guardrails\/evidence\/snap\.txt/);
    assert.match(fs.readFileSync(path.join(dir, ".guardrails", "evidence", "snap.txt"), "utf8"), /button "Settings"/);

    const miss = await runNodeAsync([
      path.join(dir, "scripts", "verify.mjs"),
      "--aria-click",
      url,
      "--role",
      "button",
      "--accessible-name",
      "Missing",
      "--wait",
      "0",
      "--no-launch",
    ]);
    assert.equal(miss.status, 1, miss.stderr);
    assert.match(miss.stderr, /no element matched/);

    const hit = await runNodeAsync([
      path.join(dir, "scripts", "verify.mjs"),
      "--aria-click",
      url,
      "--role",
      "button",
      "--accessible-name",
      "Settings",
      "--snapshot",
      "--wait",
      "0",
      "--no-launch",
    ]);
    assert.equal(hit.status, 0, hit.stdout + hit.stderr);
    assert.match(hit.stdout, /PASS\s+aria-click/);
    assert.match(hit.stdout, /Settings Open/);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
