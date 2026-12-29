import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { loadUserConfig, patchConfigBooleans, patchConfigLintLevel, resolveComposedConfig } from "../src/config.mjs";
import { electron, react, drogon, tauri, web } from "../src/presets.mjs";
import { createOxlintConfig } from "../src/oxlint.mjs";
import { runCheck, runLint } from "../src/doctor.mjs";
import { runInit } from "../src/init.mjs";
import { buildWizardDefaults } from "../src/wizard.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
const binPath = path.join(repoRoot, "bin", "guard-ai.mjs");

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

test("0.6.0 presets and extends composition: flatten, skip falsy, right-to-left override, and fullstack promotion", () => {
  const composed = resolveComposedConfig({
    extends: [
      false,
      null,
      [electron({ main: "src/electron", preload: "src/electron/preload.ts", renderer: "src/renderer" })],
      react({ effects: "ban" }),
      { ignores: ["vendor/**"], lint: { rules: { "no-eval": "error" } } },
    ],
    lint: {
      level: "recommended",
      rules: { "ui-guardrails/no-product-use-effect": "warn" },
      ignores: ["generated/**"],
    },
    verify: { run: "npm run verify", evidence: "artifacts", features: "features.yaml" },
    agents: { tools: ["copilot", "claude"], compact: true },
    ci: "none",
  });

  assert.equal(composed.config.kind, "ui");
  assert.equal(composed.config.stack, "electron");
  assert.deepEqual(composed.config.electronLayout, {
    main: ["src/electron"],
    preload: ["src/electron/preload.ts"],
    renderer: ["src/renderer"],
  });
  assert.equal(composed.config.strictReact, true);
  assert.deepEqual(composed.config.ignores, ["vendor/**", "generated/**"]);
  assert.equal(composed.config.lint.level, "recommended");
  assert.equal(composed.config.lint.rules["no-eval"], "error");
  assert.equal(composed.config.lint.rules["ui-guardrails/no-product-use-effect"], "warn");
  assert.equal(composed.config.verify.doctorCmd, "npm run verify");
  assert.equal(composed.config.verify.evidenceDir, "artifacts");
  assert.equal(composed.config.verify.features, "features.yaml");
  assert.deepEqual(composed.config.tools, ["copilot", "claude"]);
  assert.equal(composed.config.compactAgents, true);
  assert.equal(composed.config.ci, "none");
  assert.equal(composed.sources.stack, "preset:electron");
  assert.equal(composed.sources.ci, "config");

  const fullstack = resolveComposedConfig({
    extends: [web(), drogon({ multiProduct: true, openwrt: false })],
  });
  assert.equal(fullstack.config.kind, "fullstack");
  assert.equal(fullstack.config.multiProduct, true);
  assert.equal(fullstack.config.openwrt, false);
  assert.equal(fullstack.sources.kind, "extends:combined");

  assert.equal(tauri().stack, "tauri");
});

test("0.6.0 lint.level (essential / recommended / strict) and lint.rules overrides work in ESLint and createOxlintConfig", async () => {
  const dir = makeTemp("gai-060-levels-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "levels-demo" }, null, 2));
    // Triggers no-empty (recommended) and no-raw-json-parse (strict), but not eval (essential)
    fs.writeFileSync(
      path.join(dir, "src", "app.js"),
      'export function f(x) { try { return JSON.parse(x); } catch {} }\n',
    );
    runInit(dir, { dryRun: false, stack: "web", burnIn: false });

    const essentialRes = await runLint(dir, {
      userConfig: { kind: "ui", stack: "web", lint: { level: "essential" } },
    });
    assert.equal(essentialRes.exitCode, 0, essentialRes.text);

    const recommendedRes = await runLint(dir, {
      userConfig: { kind: "ui", stack: "web", lint: { level: "recommended" } },
    });
    assert.equal(recommendedRes.exitCode, 1, recommendedRes.text);
    assert.ok(recommendedRes.text.includes("no-empty"), recommendedRes.text);
    assert.ok(!recommendedRes.text.includes("no-raw-json-parse"), recommendedRes.text);

    const strictRes = await runLint(dir, {
      userConfig: { kind: "ui", stack: "web", lint: { level: "strict" } },
    });
    assert.equal(strictRes.exitCode, 1, strictRes.text);
    assert.ok(strictRes.text.includes("no-raw-json-parse"), strictRes.text);

    const overriddenRes = await runLint(dir, {
      userConfig: {
        kind: "ui",
        stack: "web",
        lint: {
          level: "recommended",
          rules: { "no-empty": "off" },
        },
      },
    });
    assert.equal(overriddenRes.exitCode, 0, overriddenRes.text);

    const oxCfg = createOxlintConfig({
      extends: [
        electron({ main: "src/electron", preload: "src/electron/preload.ts", renderer: "src/renderer" }),
        react({ effects: "ban" }),
      ],
      lint: {
        level: "recommended",
        rules: { "ui-guardrails/no-product-use-effect": "warn" },
      },
    });
    assert.deepEqual(oxCfg.rules["ui-guardrails/electron-boundary"][1].main, ["src/electron"]);
    assert.equal(oxCfg.rules["ui-guardrails/no-product-use-effect"], "warn");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
const supportsNativeTsConfig = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 18);

test(
  "0.6.0 native guard.config.ts loads cleanly via loadUserConfig and gai lint",
  { skip: supportsNativeTsConfig ? false : "native TypeScript config requires Node.js >= 22.18" },
  async () => {
  const dir = makeTemp("gai-060-ts-config-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "ts-cfg-demo", type: "module" }, null, 2));
    fs.writeFileSync(path.join(dir, "src", "a.js"), 'export const x = JSON.parse("1");\n');
    runInit(dir, { dryRun: false, stack: "web", burnIn: false });
    fs.rmSync(path.join(dir, "guard.config.mjs"));
    fs.writeFileSync(
      path.join(dir, "guard.config.ts"),
      `interface Local { strict: boolean }\nconst extra: Local = { strict: true };\nexport default { kind: "ui", stack: "web", burnIn: false, ...extra } as const;\n`,
    );

    const loaded = await loadUserConfig(dir);
    assert.equal(loaded.file, "guard.config.ts");
    assert.equal(loaded.config.strict, true);
    assert.equal(loaded.warnings.length, 0);

    const lintRes = await runLint(dir);
    assert.equal(lintRes.exitCode, 1, lintRes.text);
    assert.ok(lintRes.text.includes("no-raw-json-parse"), lintRes.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.6.0 init respects ci: 'none', --no-agent, --no-verify, --level, and gai upgrade preserves edited files", () => {
  const dir = makeTemp("gai-060-optouts-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "optout-demo" }, null, 2));
    fs.writeFileSync(path.join(dir, "src", "index.ts"), "export const a = 1;\n");

    const res = runInit(dir, {
      dryRun: false,
      stack: "web",
      agent: false,
      verify: false,
      level: "essential",
      userConfig: { ci: "none" },
    });
    assert.ok(res.text.includes("skipped via --no-agent"), res.text);
    assert.ok(res.text.includes("skipped via --no-verify"), res.text);
    assert.ok(res.text.includes('ci: "none"'), res.text);
    assert.equal(fs.existsSync(path.join(dir, "AGENTS.md")), false);
    assert.equal(fs.existsSync(path.join(dir, "scripts", "verify.mjs")), false);
    assert.equal(fs.existsSync(path.join(dir, ".github", "workflows", "ui-guardrails.yml")), false);
    assert.ok(fs.readFileSync(path.join(dir, "guard.config.mjs"), "utf8").includes('level: "essential"'));

    // Verify gai upgrade --yes works non-interactively and preserves user-edited files
    fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
    fs.writeFileSync(path.join(dir, "docs", "feature-map.md"), "# Custom Feature Map\n");
    const up = spawnSync(process.execPath, [binPath, "upgrade", dir, "--yes"], { encoding: "utf8" });
    assert.equal(up.status, 0, up.stdout + up.stderr);
    assert.equal(fs.readFileSync(path.join(dir, "docs", "feature-map.md"), "utf8"), "# Custom Feature Map\n");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.6.0 clean first-run gai check passes with TODO, while modified UI without evidence still FAILs", async () => {
  const dir = makeTemp("gai-060-first-run-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "clean-demo", type: "module" }, null, 2));
    fs.writeFileSync(path.join(dir, "src", "App.tsx"), "export function App() { return <div />; }\n");
    initGitRepo(dir);
    runInit(dir, { dryRun: false, stack: "web", burnIn: false });
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-qm", "init guard-ai"]);

    const cleanCheck = await runCheck(dir);
    assert.equal(cleanCheck.exitCode, 0, cleanCheck.text);
    assert.ok(cleanCheck.text.includes("TODO  docs/feature-map.md"), cleanCheck.text);
    assert.ok(cleanCheck.text.includes("TODO  verification evidence"), cleanCheck.text);

    // Now edit a UI file without capturing evidence -> must FAIL
    fs.writeFileSync(path.join(dir, "src", "App.tsx"), "export function App() { return <main>Hi</main>; }\n");
    const editedCheck = await runCheck(dir);
    assert.equal(editedCheck.exitCode, 1, editedCheck.text);
    assert.ok(editedCheck.text.includes("FAIL  verification evidence"), editedCheck.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.6.0 wizard defaults include strictness level and detection provenance", () => {
  const dir = makeTemp("gai-060-wizard-");
  try {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "wiz-demo", devDependencies: { electron: "30.0.0" } }, null, 2),
    );
    const defaults = buildWizardDefaults(dir, { level: "essential" });
    assert.equal(defaults.level, "essential");
    assert.equal(defaults.strictReact, false);
    fs.writeFileSync(path.join(dir, "guard.config.mjs"), 'export default { lint: { level: "strict" } };\n');
    assert.equal(buildWizardDefaults(dir).level, "strict");
    assert.ok(Array.isArray(defaults.detections) && defaults.detections.length >= 2);
    assert.ok(defaults.detections.some((d) => d.label === "Stack" && d.value.includes("Electron") && d.source === "package.json"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.6.0 patchConfigBooleans ignores commented-out keys and nested keys, patching only top-level properties", () => {
  const src = `// strictReact: false
/* export default { strictReact: false } */
export default {
  kind: "ui",
  nested: {
    strictReact: false,
  },
  // strictReact: false
  strictReact: false,
};
`;
  const patched = patchConfigBooleans(src, { strictReact: true });
  assert.equal(patched.ok, true);
  assert.deepEqual(patched.changed, ["strictReact"]);
  // Commented lines and nested property stay false; top-level property becomes true
  assert.ok(patched.text.includes("// strictReact: false"), patched.text);
  assert.ok(patched.text.includes("/* export default { strictReact: false } */"), patched.text);
  assert.ok(patched.text.includes("nested: {\n    strictReact: false,\n  },"), patched.text);
  assert.ok(patched.text.includes("// strictReact: false\n  strictReact: true,"), patched.text);
});

test("patchConfigBooleans handles comments between key and value, ternaries, and regex braces", () => {
  const commentSrc = `export default {\n  strict: /* off */ false,\n};\n`;
  const commentPatched = patchConfigBooleans(commentSrc, { strict: true });
  assert.equal(commentPatched.ok, true);
  assert.equal(commentPatched.text, `export default {\n  strict: /* off */ true,\n};\n`);
  assert.equal((commentPatched.text.match(/\bstrict\s*:/g) ?? []).length, 1);

  const ternarySrc = `export default {\n  mode: isProd ? strict : false,\n  strict: false,\n};\n`;
  const ternaryPatched = patchConfigBooleans(ternarySrc, { strict: true });
  assert.equal(ternaryPatched.ok, true);
  assert.ok(ternaryPatched.text.includes("mode: isProd ? strict : false,"), ternaryPatched.text);
  assert.ok(ternaryPatched.text.includes("strict: true,"), ternaryPatched.text);

  const regexSrc = `export default {\n  pattern: /}/,\n  strict: false,\n};\n`;
  const regexPatched = patchConfigBooleans(regexSrc, { strict: true });
  assert.equal(regexPatched.ok, true);
  assert.equal(regexPatched.text, `export default {\n  pattern: /}/,\n  strict: true,\n};\n`);
  assert.equal((regexPatched.text.match(/\bstrict\s*:/g) ?? []).length, 1);
});

test("patchConfigLintLevel reuses lexical scanning for comments, nested keys, and regex braces", () => {
  const src = `// lint: { level: "strict" }
export default {
  nested: {
    lint: { level: "strict" },
  },
  pattern: /}/,
  lint: {
    // level: "strict"
    level: /* keep */ "recommended",
  },
};
`;
  const patched = patchConfigLintLevel(src, "essential");
  assert.equal(patched.ok, true);
  assert.deepEqual(patched.changed, ["lint.level"]);
  assert.ok(patched.text.includes('// lint: { level: "strict" }'), patched.text);
  assert.ok(patched.text.includes('nested: {\n    lint: { level: "strict" },\n  },'), patched.text);
  assert.ok(patched.text.includes('level: /* keep */ "essential",'), patched.text);
  assert.ok(patched.text.includes("pattern: /}/,"), patched.text);

  const missing = patchConfigLintLevel(`export default {\n  kind: "ui",\n};\n`, "strict");
  assert.equal(missing.ok, true);
  assert.ok(missing.text.includes('lint: { level: "strict" },'), missing.text);

  const invalid = patchConfigLintLevel(`export default {\n  lint: { level: "recommended" },\n};\n`, "loud");
  assert.equal(invalid.ok, false);
  assert.equal(invalid.failedKey, "lint.level");
  assert.equal(invalid.text, `export default {\n  lint: { level: "recommended" },\n};\n`);
});

test("gai init --level persists lint.level into an existing config without rewriting expressions", () => {
  const dir = makeTemp("gai-060-level-persist-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "level-demo", type: "module" }, null, 2));
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      `export default {\n  kind: "ui",\n  stack: "web",\n  pattern: /}/,\n  lint: {\n    level: /* keep */ "recommended",\n  },\n};\n`,
    );

    const unchanged = runInit(dir, { dryRun: false, stack: "web", agent: false, verify: false });
    const unchangedPlan = unchanged.plan.plans.find((p) => p.rel === "guard.config.mjs");
    assert.equal(unchangedPlan?.action, "unchanged");
    assert.ok(fs.readFileSync(path.join(dir, "guard.config.mjs"), "utf8").includes('level: /* keep */ "recommended"'));

    const res = runInit(dir, { dryRun: false, stack: "web", agent: false, verify: false, level: "essential" });
    const cfgPlan = res.plan.plans.find((p) => p.rel === "guard.config.mjs");
    assert.equal(cfgPlan?.action, "merge");
    const next = fs.readFileSync(path.join(dir, "guard.config.mjs"), "utf8");
    assert.ok(next.includes('level: /* keep */ "essential"'), next);
    assert.ok(next.includes("pattern: /}/,"), next);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("0.6.2 feedback: verify.run with {feature}, short rule names, nested warnings, --skip validation, init --level, and verify.features in AGENTS.md", async () => {
  const dir = makeTemp("gai-062-feedback-");
  try {
    initGitRepo(dir);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "fb-demo", type: "module" }, null, 2));
    fs.writeFileSync(path.join(dir, "src", "app.js"), "setTimeout(() => {}, 10);\n");

    // 1. Short rule name works (no-raw-timers -> ui-guardrails/no-raw-timers) and unknown rule / nested typos warn
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      `export default {
  kind: "ui",
  stack: "web",
  burnIn: false,
  lint: {
    level: "strcit",
    lebel: "recommended",
    rules: { "no-raw-timers": "error", "no-such-rule": "warn" },
  },
  verify: {
    run: "npm run verify -- {feature}",
    features: "features.yaml",
    evidense: "artifacts",
  },
};
`,
    );
    const loaded = await loadUserConfig(dir);
    assert.ok(loaded.warnings.some((w) => w.includes("lint.lebel")), loaded.warnings.join("; "));
    assert.ok(loaded.warnings.some((w) => w.includes("invalid lint.level")), loaded.warnings.join("; "));
    assert.ok(loaded.warnings.some((w) => w.includes("unknown lint rule 'no-such-rule'")), loaded.warnings.join("; "));
    assert.ok(loaded.warnings.some((w) => w.includes("verify.evidense")), loaded.warnings.join("; "));
    assert.equal(loaded.config.verify.doctorCmd, undefined);
    assert.equal(loaded.config.verify.run, "npm run verify -- {feature}");

    // 2. Short rule name actually enforces
    runInit(dir, { dryRun: false, stack: "web", burnIn: false, userConfig: loaded.config });
    const lintRes = await runLint(dir, { userConfig: loaded.config });
    assert.equal(lintRes.exitCode, 1, lintRes.text);
    assert.ok(lintRes.text.includes("no-raw-timers"), lintRes.text);

    // 3. AGENTS.md points to features.yaml instead of docs/feature-map.md
    const agents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    assert.ok(agents.includes("features.yaml"), agents);
    assert.ok(!agents.includes("docs/feature-map.md"), agents);

    // 4. verify.run with {feature} warns instead of passing literal {feature} to shell
    const checkRes = await runCheck(dir, { skip: ["lint", "integrity"], userConfig: loaded.config });
    assert.equal(checkRes.exitCode, 0, checkRes.text);
    assert.ok(checkRes.text.includes("requires {feature}"), checkRes.text);

    // 5. Unknown --skip name exits non-zero and lists allowed values
    const badSkip = spawnSync(process.execPath, [binPath, "check", dir, "--skip", "bogus"], { encoding: "utf8" });
    assert.notEqual(badSkip.status, 0);
    assert.ok((badSkip.stderr + badSkip.stdout).includes("Allowed values: integrity, lint, verify, docs"), badSkip.stderr + badSkip.stdout);

    // 6. init --level strict persists into existing guard.config.mjs
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      'export default {\n  kind: "ui",\n  stack: "web",\n  burnIn: false,\n};\n',
    );
    const loaded2 = await loadUserConfig(dir);
    runInit(dir, { dryRun: false, stack: "web", level: "strict", userConfig: loaded2.config });
    const updated = fs.readFileSync(path.join(dir, "guard.config.mjs"), "utf8");
    assert.ok(updated.includes('level: "strict"'), updated);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
