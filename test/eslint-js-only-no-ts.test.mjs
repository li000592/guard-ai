import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { renderEslintConfigSource } from "../src/eslint-config.mjs";
import { runInit } from "../src/init.mjs";
import { createOxlintConfig } from "../src/oxlint.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runWithoutOptionalPeers(scriptBody, extra = {}) {
  const pkgDir = makeTemp("gai-no-peers-pkg-");
  try {
    fs.writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name: "guard-ai", type: "module" }));
    fs.cpSync(path.join(repoRoot, "src"), path.join(pkgDir, "src"), { recursive: true });
    const moduleUrl = pathToFileURL(path.join(pkgDir, "src", "eslint-config.mjs")).href;
    const runner = path.join(pkgDir, "check.mjs");
    fs.writeFileSync(
      runner,
      `import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildEslintConfigObject, resolveBundledTsParser } from ${JSON.stringify(moduleUrl)};
const extra = ${JSON.stringify(extra)};
${scriptBody}
`,
    );
    const res = spawnSync(process.execPath, [runner], { cwd: pkgDir, encoding: "utf8" });
    assert.equal(res.status, 0, res.stdout + res.stderr);
  } finally {
    fs.rmSync(pkgDir, { recursive: true, force: true });
  }
}

test("resolveBundledTsParser returns null with { optional: true } when peers are absent and throws by default", () => {
  const dir = makeTemp("gai-ts-parser-opt-");
  try {
    runWithoutOptionalPeers(
      `
assert.equal(resolveBundledTsParser(extra.dir, { optional: true }), null);
assert.throws(() => resolveBundledTsParser(extra.dir), /TypeScript parser needs typescript >=5 <7/);
`,
      { dir },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("buildEslintConfigObject falls back to Espree for pure JS/JSX repos without typescript", () => {
  const dir = makeTemp("gai-js-only-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "App.jsx"), "export function App() { return <div />; }\n");
    runWithoutOptionalPeers(
      `
const info = {
  root: extra.dir,
  stack: { kind: "react" },
  dirs: { main: [], preload: [], renderer: ["src"] },
};
const cfg = buildEslintConfigObject(info, false, undefined, false, false, []);
assert.deepEqual(cfg.files, ["**/*.{js,mjs,cjs,jsx}"]);
assert.equal(cfg.languageOptions.parser, undefined);
assert.equal(cfg.languageOptions.parserOptions?.ecmaFeatures?.jsx, true);
`,
      { dir },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("buildEslintConfigObject still fails clearly when TS files exist without typescript installed", () => {
  const dir = makeTemp("gai-ts-missing-peer-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "index.ts"), "export const x: number = 1;\n");
    runWithoutOptionalPeers(
      `
const info = {
  root: extra.dir,
  stack: { kind: "web" },
  dirs: { main: [], preload: [], renderer: ["src"] },
};
assert.throws(
  () => buildEslintConfigObject(info, false, undefined, false, false, []),
  /TypeScript parser needs typescript >=5 <7/,
);
`,
      { dir },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("renderEslintConfigSource uses optional TS parser and separates JS/JSX from TS", () => {
  const dir = makeTemp("gai-render-eslint-");
  try {
    const info = {
      root: dir,
      stack: { kind: "react" },
      dirs: { main: [], preload: [], renderer: ["src"] },
    };
    const src = renderEslintConfigSource(info, false, false, false, []);
    assert.match(src, /resolveBundledTsParser\(null,\s*\{\s*optional:\s*true\s*\}\)/);
    assert.match(src, /files:\s*\["\*\*\/\*\.\{js,mjs,cjs,jsx\}"\]/);
    assert.match(src, /files:\s*\["\*\*\/\*\.\{ts,mts,cts,tsx\}"\]/);
    assert.match(src, /\.\.\.\(tsParser\s*\?/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("upgrade --dry-run skips regenerating canonical Electron instructions when tool-scoped files exist", () => {
  const dir = makeTemp("gai-upgrade-elec-sym-");
  try {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "elec-sym", devDependencies: { electron: "^30.0.0" } }, null, 2),
    );
    fs.mkdirSync(path.join(dir, ".github", "instructions"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".cursor", "rules"), { recursive: true });
    for (const id of ["electron-main", "electron-preload-ipc", "electron-renderer"]) {
      fs.writeFileSync(path.join(dir, ".github", "instructions", `${id}.instructions.md`), `# ${id}\n`);
      fs.writeFileSync(path.join(dir, ".cursor", "rules", `${id}.mdc`), `# ${id}\n`);
    }

    const res = runInit(dir, {
      dryRun: true,
      prune: true,
      stack: "electron",
      tools: ["copilot", "cursor"],
      burnIn: false,
    });
    for (const id of ["electron-main", "electron-preload-ipc", "electron-renderer"]) {
      const rel = `.guardrails/instructions/${id}.md`;
      const planItem = res.plan.plans.find((p) => p.rel === rel);
      assert.equal(planItem?.action, "skip-existing", `expected skip-existing for ${rel}, got ${planItem?.action}`);
      assert.equal(fs.existsSync(path.join(dir, rel)), false);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("init skips optional eslint.config.guardrails.mjs when oxlint parity passes and never runs oxlint on dry-run", () => {
  const dir = makeTemp("gai-oxlint-skip-");
  try {
    const binDir = path.join(dir, "node_modules", ".bin");
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "index.js"), "export const ok = 1;\n");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "ox-sym", devDependencies: { oxlint: "^1.0.0" } }, null, 2),
    );
    const oxCfg = createOxlintConfig({ stack: "web" });
    oxCfg.jsPlugins = ["guard-ai/eslint-plugin"];
    fs.writeFileSync(path.join(dir, ".oxlintrc.json"), JSON.stringify(oxCfg, null, 2));

    const callLog = path.join(dir, ".ox-calls.json");
    const oxBin = path.join(binDir, "oxlint");
    fs.writeFileSync(
      oxBin,
      `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const prev = fs.existsSync(${JSON.stringify(callLog)}) ? JSON.parse(fs.readFileSync(${JSON.stringify(callLog)}, "utf8")) : [];
prev.push(args);
fs.writeFileSync(${JSON.stringify(callLog)}, JSON.stringify(prev));
if (args.includes("--print-config")) {
  process.stdout.write(${JSON.stringify(JSON.stringify(oxCfg))});
} else {
  process.stdout.write(JSON.stringify({ number_of_files: 1, diagnostics: [] }));
}
`,
    );
    fs.chmodSync(oxBin, 0o755);
    if (process.platform === "win32") {
      fs.writeFileSync(path.join(binDir, "oxlint.cmd"), '@node "%~dp0oxlint" %*\r\n');
    }

    const dry = runInit(dir, {
      dryRun: true,
      prune: true,
      stack: "web",
      tools: ["antigravity"],
      burnIn: false,
    });
    assert.equal(fs.existsSync(callLog), false, "dry-run must not spawn oxlint");
    assert.ok(dry.text.includes("dry-run:"));
    const dryEslintPlan = dry.plan.plans.find((p) => p.rel === "eslint.config.guardrails.mjs");
    assert.match(dryEslintPlan?.note ?? "", /skipped if oxlint parity gate passes \(not spawned during --dry-run\)/);

    const real = runInit(dir, {
      dryRun: false,
      prune: true,
      stack: "web",
      tools: ["antigravity"],
      burnIn: false,
    });
    const eslintPlan = real.plan.plans.find((p) => p.rel === "eslint.config.guardrails.mjs");
    assert.equal(eslintPlan?.action, "skip-existing");
    assert.match(eslintPlan?.note ?? "", /parity gate active/);
    assert.equal(fs.existsSync(path.join(dir, "eslint.config.guardrails.mjs")), false);
    assert.equal(fs.existsSync(callLog), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("gai lint --changed reports actual runner label (oxlint / vp lint / eslint) when 0 JS/TS files changed", async () => {
  const { runLint } = await import("../src/doctor.mjs");
  const { spawnSync } = await import("node:child_process");
  const dir = makeTemp("gai-skip-label-");
  try {
    spawnSync("git", ["init", "-q"], { cwd: dir });
    spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    spawnSync("git", ["config", "user.name", "Tester"], { cwd: dir });
    spawnSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir });
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "skip-lbl", type: "module" }));
    fs.writeFileSync(path.join(dir, "src", "index.js"), "export const x = 1;\n");
    spawnSync("git", ["add", "."], { cwd: dir });
    spawnSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir });

    const eslintSkip = await runLint(dir, { changed: true });
    assert.match(eslintSkip.text, /SKIP\s+guardrails eslint \(changed\)/);

    const binDir = path.join(dir, "node_modules", ".bin");
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(path.join(binDir, "oxlint"), "#!/usr/bin/env node\n");
    fs.writeFileSync(path.join(binDir, "oxlint.cmd"), "@echo off\r\n");
    const oxSkip = await runLint(dir, { changed: true });
    assert.match(oxSkip.text, /SKIP\s+guardrails oxlint \(changed\)/);

    fs.writeFileSync(path.join(binDir, "vp"), "#!/usr/bin/env node\n");
    fs.writeFileSync(path.join(binDir, "vp.cmd"), "@echo off\r\n");
    const vpSkip = await runLint(dir, { changed: true });
    assert.match(vpSkip.text, /SKIP\s+guardrails vp lint \(changed\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
