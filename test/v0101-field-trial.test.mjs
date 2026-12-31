import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInit } from "../src/init.mjs";
import { runCustomRules } from "../src/custom-rules.mjs";
import { analyzeDiffIntegrity } from "../src/integrity.mjs";
import { runCheck, runDoctor, runLint } from "../src/doctor.mjs";
import { saveBaseline } from "../src/baseline.mjs";
import { collectUnknownKeyWarnings, loadUserConfig } from "../src/config.mjs";

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initGitRepo(dir) {
  spawnSync("git", ["init", "-q"], { cwd: dir });
  spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  spawnSync("git", ["config", "user.name", "Tester"], { cwd: dir });
  spawnSync("git", ["config", "commit.gpgsign", "false"], { cwd: dir });
}

test("P0 #1: gai upgrade prunes absent skipped entries from manifest.json", () => {
  const dir = makeTemp("gai-prune-skipped-");
  try {
    fs.mkdirSync(path.join(dir, "src", "main"), { recursive: true });
    fs.mkdirSync(path.join(dir, "src", "renderer"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".guardrails"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "electron-demo", type: "module", devDependencies: { electron: "^35.0.0", react: "^19.0.0" } }),
    );
    fs.writeFileSync(path.join(dir, "src", "main", "index.ts"), "export const main = 1;\n");
    fs.writeFileSync(path.join(dir, "src", "renderer", "App.tsx"), "export function App() { return null; }\n");

    // First init with copilot so tool-scoped Electron instructions are generated.
    runInit(dir, {
      dryRun: false,
      stack: "electron",
      tools: ["copilot"],
      burnIn: false,
    });

    // Configure custom verify.doctorCmd so scripts/verify.mjs is skipped on upgrade,
    // and add absent legacy entries to manifest.json.
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      [
        "export default {",
        '  kind: "ui",',
        '  stack: "electron",',
        '  agents: { tools: ["copilot"], compact: true },',
        '  verify: { doctorCmd: "node -e 0" },',
        "  burnIn: false,",
        "};",
        "",
      ].join("\n"),
    );

    // Delete scripts/verify.mjs and .guardrails/instructions/electron-main.md, keeping them in manifest.json.
    for (const rel of [
      "scripts/verify.mjs",
      "eslint.config.guardrails.mjs",
      ".guardrails/instructions/electron-main.md",
    ]) {
      const abs = path.join(dir, rel);
      if (fs.existsSync(abs)) fs.rmSync(abs);
    }

    const manifestPath = path.join(dir, ".guardrails", "manifest.json");
    const manifestBefore = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifestBefore.files["scripts/verify.mjs"] = { hash: "deadbeef" };
    manifestBefore.files["eslint.config.guardrails.mjs"] = { hash: "deadbeef" };
    manifestBefore.files[".guardrails/instructions/electron-main.md"] = { hash: "deadbeef" };
    fs.writeFileSync(manifestPath, JSON.stringify(manifestBefore, null, 2));

    // Also add an existing file matching skip-existing (eslint.config.guardrails.mjs is absent,
    // so verify.mjs + electron-main.md are definitely skipped & absent).
    const res = runInit(dir, {
      dryRun: false,
      upgrade: true,
      prune: true,
      stack: "electron",
      tools: ["copilot"],
      burnIn: false,
    });

    const manifestAfter = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    assert.equal(
      "scripts/verify.mjs" in (manifestAfter.files ?? {}),
      false,
      `expected scripts/verify.mjs to be pruned, got plan: ${JSON.stringify(res.plan.plans.filter((p) => p.rel === "scripts/verify.mjs"))}`,
    );
    assert.equal(
      ".guardrails/instructions/electron-main.md" in (manifestAfter.files ?? {}),
      false,
      `expected electron-main.md to be pruned, got plan: ${JSON.stringify(res.plan.plans.filter((p) => p.rel.includes("electron-main")))}`,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P0 #2: peerDependencies.typescript allows TypeScript 7+", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  assert.equal(pkg.peerDependencies.typescript, ">=5");
});

test("3.2: boundaries resolve relative imports, barrel directories, and tsconfig paths aliases", () => {
  const dir = makeTemp("gai-boundary-resolve-");
  try {
    fs.mkdirSync(path.join(dir, "src", "modem"), { recursive: true });
    fs.mkdirSync(path.join(dir, "src", "router"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: {
            "@/*": ["src/*"],
          },
        },
      }),
    );
    fs.writeFileSync(path.join(dir, "src", "router", "index.ts"), "export const r = 1;\n");
    fs.writeFileSync(path.join(dir, "src", "router", "a.ts"), "export const a = 1;\n");
    fs.writeFileSync(path.join(dir, "src", "modem", "util.ts"), "export const u = 1;\n");
    fs.writeFileSync(
      path.join(dir, "src", "modem", "bad-rel.ts"),
      'import { a } from "../router/a";\nexport const x = a;\n',
    );
    fs.writeFileSync(
      path.join(dir, "src", "modem", "bad-barrel.ts"),
      'import { r } from "../router";\nexport const x = r;\n',
    );
    fs.writeFileSync(
      path.join(dir, "src", "modem", "bad-alias.ts"),
      'import { a } from "@/router/a";\nexport const x = a;\n',
    );
    fs.writeFileSync(
      path.join(dir, "src", "modem", "ok.ts"),
      'import { u } from "./util";\nexport const x = u;\n',
    );

    const res = runCustomRules(dir, {
      boundaries: [
        {
          id: "modem-no-router",
          from: "src/modem/**",
          forbidImportFrom: ["src/router/**"],
          message: "Modem must not import Router.",
        },
      ],
    });

    const hitFiles = res.findings.map((f) => f.file).sort();
    assert.deepEqual(hitFiles, [
      "src/modem/bad-alias.ts",
      "src/modem/bad-barrel.ts",
      "src/modem/bad-rel.ts",
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("3.3 & 3.6: --changed reports SKIP with --base hint on 0 files and hides baseline improvement notice", async () => {
  const dir = makeTemp("gai-changed-skip-");
  try {
    initGitRepo(dir);
    fs.mkdirSync(path.join(dir, "core"), { recursive: true });
    fs.writeFileSync(path.join(dir, "CMakeLists.txt"), "project(demo)\n");
    fs.writeFileSync(path.join(dir, "core", "a.cpp"), "int ok() { return 1; }\n");
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      'export default { kind: "cpp", burnIn: false };\n',
    );
    saveBaseline(dir, { "drogon/no-system": { "core/legacy.cpp": 2 } });
    spawnSync("git", ["add", "."], { cwd: dir });
    spawnSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir });

    // 0 changed files -> SKIP with --base hint, no baseline improvement notice
    const zeroRes = await runLint(dir, { changed: true });
    assert.equal(zeroRes.exitCode, 0);
    assert.match(zeroRes.text, /SKIP\s+drogon lint \(changed\)/);
    assert.match(zeroRes.text, /--base <ref>/);
    assert.doesNotMatch(zeroRes.text, /improved by -/);

    // 1 clean changed file -> no baseline improvement notice on partial scan
    fs.writeFileSync(path.join(dir, "core", "a.cpp"), "int ok() { return 2; }\n");
    const partialRes = await runLint(dir, { changed: true });
    assert.equal(partialRes.exitCode, 0);
    assert.doesNotMatch(partialRes.text, /improved by -/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("#5: doctor ignores managed block for AGENTS.md bloat, respects maxLines/maxBytes, and avoids redundant --compact hint", async () => {
  const dir = makeTemp("gai-agents-bloat-");
  try {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "demo", type: "module", devDependencies: { react: "^19.0.0" } }),
    );
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "index.ts"), "export const x = 1;\n");
    runInit(dir, { dryRun: false, tools: ["antigravity"], stack: "web", burnIn: false });

    const agentsPath = path.join(dir, "AGENTS.md");
    const managed = fs.readFileSync(agentsPath, "utf8");
    // Huge managed block + tiny user text should NOT trigger bloat warning.
    const bigManaged = managed.replace(
      "<!-- ui-guardrails:end -->",
      `${"- managed line\n".repeat(180)}<!-- ui-guardrails:end -->`,
    );
    fs.writeFileSync(agentsPath, `${bigManaged}\n# Repo notes\nShort note.\n`);
    const docManaged = runDoctor(dir);
    assert.match(docManaged.text, /PASS\s+AGENTS\.md/);
    assert.doesNotMatch(docManaged.text, /bloated/);

    // Custom agents.maxLines triggers warning without suggesting --compact when compact is already active.
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      'export default { kind: "ui", stack: "web", agents: { compact: true, maxLines: 5 }, burnIn: false };\n',
    );
    const loaded = await loadUserConfig(dir);
    assert.equal(loaded.config.agents?.maxLines, 5);
    assert.equal(loaded.warnings.length, 0);

    fs.writeFileSync(agentsPath, `${managed}\n${"- repo note\n".repeat(10)}`);
    const docCompactWarn = runDoctor(dir);
    assert.match(docCompactWarn.text, /WARN\s+AGENTS\.md.*bloated/);
    assert.doesNotMatch(docCompactWarn.text, /gai init --compact/);
    assert.match(docCompactWarn.text, /trim repo prose/);

    // Invalid maxLines/maxBytes warn during config validation.
    const badWarnings = collectUnknownKeyWarnings({ agents: { maxLines: 0, maxBytes: -10 } });
    assert.ok(badWarnings.some((w) => w.includes("invalid agents.maxLines")));
    assert.ok(badWarnings.some((w) => w.includes("invalid agents.maxBytes")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("#6: weakened-assertions skips net-new deep assertions replacing scattered checks, still flags real removals", () => {
  const refactoredDiff = [
    "diff --git a/test/example.test.mjs b/test/example.test.mjs",
    "--- a/test/example.test.mjs",
    "+++ b/test/example.test.mjs",
    "@@ -1,6 +1,3 @@",
    "-  assert.equal(res.a, 1);",
    "-  assert.equal(res.b, 2);",
    "-  assert.equal(res.c, 3);",
    "-  assert.equal(res.d, 4);",
    "-  assert.ok(res.e);",
    "+  assert.deepEqual(res, { a: 1, b: 2, c: 3, d: 4, e: true });",
    "+  assert.deepStrictEqual(meta, { ok: true });",
  ].join("\n");
  const refactored = analyzeDiffIntegrity(refactoredDiff);
  assert.equal(
    refactored.some((f) => f.kind === "weakened-assertions"),
    false,
    JSON.stringify(refactored),
  );

  const deletedDiff = [
    "diff --git a/test/example.test.mjs b/test/example.test.mjs",
    "--- a/test/example.test.mjs",
    "+++ b/test/example.test.mjs",
    "@@ -1,5 +1,2 @@",
    "-  assert.equal(res.a, 1);",
    "-  assert.equal(res.b, 2);",
    "-  assert.equal(res.c, 3);",
    "-  assert.equal(res.d, 4);",
    "+  assert.ok(res);",
  ].join("\n");
  const deleted = analyzeDiffIntegrity(deletedDiff);
  assert.equal(
    deleted.some((f) => f.kind === "weakened-assertions"),
    true,
    JSON.stringify(deleted),
  );

  const commentedDiff = [
    "diff --git a/test/example.test.mjs b/test/example.test.mjs",
    "--- a/test/example.test.mjs",
    "+++ b/test/example.test.mjs",
    "@@ -1,5 +1,5 @@",
    "-  assert.equal(res.a, 1);",
    "-  assert.equal(res.b, 2);",
    "-  assert.equal(res.c, 3);",
    "-  assert.equal(res.d, 4);",
    "+  // assert.deepEqual(res, { a: 1 });",
  ].join("\n");
  const commented = analyzeDiffIntegrity(commentedDiff);
  assert.equal(
    commented.some((f) => f.kind === "weakened-assertions"),
    true,
    JSON.stringify(commented),
  );
});

test("#8: gai check --changed skips verify.doctorCmd on non-UI/non-verify changes and runs it on UI or feature changes", async () => {
  const dir = makeTemp("gai-verify-skip-");
  try {
    initGitRepo(dir);
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: "ui-demo", type: "module", devDependencies: { react: "^19.0.0" } }),
    );
    fs.writeFileSync(path.join(dir, "src", "util.ts"), "export const v = 1;\n");
    fs.writeFileSync(path.join(dir, "src", "App.tsx"), "export function App() { return null; }\n");
    fs.writeFileSync(path.join(dir, "scripts", "custom-check.mjs"), 'console.log("DOCTOR_RAN");\n');
    fs.writeFileSync(
      path.join(dir, "features.yaml"),
      "features:\n  - id: home\n    route: /\n",
    );
    const userConfig = {
      kind: "ui",
      stack: "web",
      burnIn: false,
      verify: {
        doctorCmd: "node scripts/custom-check.mjs",
        features: "features.yaml",
      },
    };
    spawnSync("git", ["add", "."], { cwd: dir });
    spawnSync("git", ["commit", "-q", "-m", "initial"], { cwd: dir });

    // Non-UI/non-verify change -> skip verify.doctorCmd
    fs.writeFileSync(path.join(dir, "src", "util.ts"), "export const v = 2;\n");
    const skipRes = await runCheck(dir, {
      userConfig,
      changed: true,
      skip: ["lint", "integrity", "docs", "evidence"],
    });
    assert.equal(skipRes.exitCode, 0);
    assert.match(skipRes.text, /verify doctorCmd — skipped/);
    assert.doesNotMatch(skipRes.text, /DOCTOR_RAN/);

    // UI change -> run verify.doctorCmd
    fs.writeFileSync(path.join(dir, "src", "App.tsx"), "export function App() { return 1; }\n");
    const uiRes = await runCheck(dir, {
      userConfig,
      changed: true,
      skip: ["lint", "integrity", "docs", "evidence"],
    });
    assert.equal(uiRes.exitCode, 0);
    assert.match(uiRes.text, /DOCTOR_RAN/);

    // Restore App.tsx, change features.yaml -> run verify.doctorCmd
    spawnSync("git", ["checkout", "--", "src/App.tsx", "src/util.ts"], { cwd: dir });
    fs.writeFileSync(path.join(dir, "features.yaml"), "features:\n  - id: home\n    route: /home\n");
    const featRes = await runCheck(dir, {
      userConfig,
      changed: true,
      skip: ["lint", "integrity", "docs", "evidence"],
    });
    assert.equal(featRes.exitCode, 0);
    assert.match(featRes.text, /DOCTOR_RAN/);

    // Full mode with clean tree -> always runs verify.doctorCmd
    spawnSync("git", ["checkout", "--", "features.yaml"], { cwd: dir });
    const fullRes = await runCheck(dir, {
      userConfig,
      changed: false,
      skip: ["lint", "integrity", "docs", "evidence"],
    });
    assert.equal(fullRes.exitCode, 0);
    assert.match(fullRes.text, /DOCTOR_RAN/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
