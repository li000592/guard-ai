import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadUserConfig, readConfigSync } from "../src/config.mjs";
import { detect, detectExistingTools, detectGitRemoteHost, findGitRoot, findNestedPackageJson, realPath } from "../src/detect.mjs";
import { filterUnknownRuleDisableResults, runCheck, runDoctor, runLint } from "../src/doctor.mjs";
import { runInit } from "../src/init.mjs";
import { parseArgs } from "../src/cli-args.mjs";

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runGit(cwd, args) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  return res;
}

function initGitRepo(dir, remoteUrl = null) {
  runGit(dir, ["init", "-b", "main"]);
  runGit(dir, ["config", "user.email", "dev@example.com"]);
  runGit(dir, ["config", "user.name", "Dev"]);
  if (remoteUrl) {
    runGit(dir, ["remote", "add", "origin", remoteUrl]);
  }
}

function makeFakePng(size = 320) {
  const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([header, Buffer.alloc(size - header.length, 1)]);
}

test("1. per-kind docs/feature-map.md templates for cpp, ui, and fullstack", async () => {
  const cppDir = makeTemp("gai-fmap-cpp-");
  const uiDir = makeTemp("gai-fmap-ui-");
  const fullDir = makeTemp("gai-fmap-full-");
  try {
    fs.writeFileSync(path.join(cppDir, "CMakeLists.txt"), "find_package(Drogon REQUIRED)\n");
    fs.mkdirSync(path.join(cppDir, "controllers"), { recursive: true });
    fs.writeFileSync(path.join(cppDir, "controllers", "Health.cc"), "int ok() { return 1; }\n");
    runInit(cppDir, { dryRun: false });
    const cppMap = fs.readFileSync(path.join(cppDir, "docs", "feature-map.md"), "utf8");
    assert.ok(cppMap.includes("compile_commands.json"), cppMap);
    assert.ok(cppMap.includes("HTTP controllers / routes"), cppMap);
    assert.ok(cppMap.includes("MQTT topics"), cppMap);
    assert.ok(!cppMap.includes("UCI sections"), cppMap);
    assert.ok(cppMap.includes("Event-Loop & Async Boundaries"), cppMap);
    assert.ok(cppMap.includes("Daemon Ownership"), cppMap);

    const cppDocWarn = runDoctor(cppDir);
    assert.equal(cppDocWarn.fail, 0, cppDocWarn.text);
    assert.ok(cppDocWarn.text.includes("WARN  docs/feature-map.md"), cppDocWarn.text);

    fs.writeFileSync(path.join(cppDir, "docs", "feature-map.md"), "# Feature Map\n\n## Entry Points\n/api/health\n");
    const cppDocPass = runDoctor(cppDir);
    assert.ok(cppDocPass.text.includes("PASS  docs/feature-map.md — populated"), cppDocPass.text);
    const cppCheckPass = await runCheck(cppDir);
    assert.equal(cppCheckPass.exitCode, 0, cppCheckPass.text);
    assert.ok(cppCheckPass.text.includes("PASS  docs/feature-map.md — populated"), cppCheckPass.text);

    fs.mkdirSync(path.join(uiDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(uiDir, "package.json"), JSON.stringify({ name: "ui-only", dependencies: { react: "19.0.0" } }));
    runInit(uiDir, { dryRun: false, stack: "web" });
    const uiMap = fs.readFileSync(path.join(uiDir, "docs", "feature-map.md"), "utf8");
    assert.ok(uiMap.includes("Core User Flows"), uiMap);
    assert.ok(!uiMap.includes("UCI sections"), uiMap);

    fs.writeFileSync(path.join(fullDir, "CMakeLists.txt"), "find_package(Drogon REQUIRED)\n");
    fs.writeFileSync(path.join(fullDir, "package.json"), JSON.stringify({ name: "full-app", dependencies: { react: "19.0.0" } }));
    fs.mkdirSync(path.join(fullDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(fullDir, "src", "App.tsx"), "export const App = () => null;\n");
    runInit(fullDir, { dryRun: false });
    const fullMap = fs.readFileSync(path.join(fullDir, "docs", "feature-map.md"), "utf8");
    assert.ok(fullMap.includes("Core User Flows"), fullMap);
    assert.ok(fullMap.includes("Backend Entry Points & Contracts"), fullMap);
    assert.ok(fullMap.includes("MQTT topics"), fullMap);
    assert.ok(fullMap.includes("UCI sections"), fullMap);
    assert.ok(fullMap.includes("Event-loop / async boundaries"), fullMap);
  } finally {
    fs.rmSync(cppDir, { recursive: true, force: true });
    fs.rmSync(uiDir, { recursive: true, force: true });
    fs.rmSync(fullDir, { recursive: true, force: true });
  }
});

test("2. detectExistingTools walks up from deep subdirectory to git root", () => {
  const repo = makeTemp("gai-mono-tools-");
  try {
    initGitRepo(repo);
    fs.mkdirSync(path.join(repo, ".github", "instructions"), { recursive: true });
    fs.mkdirSync(path.join(repo, ".cursor"), { recursive: true });
    fs.mkdirSync(path.join(repo, ".claude"), { recursive: true });
    const deep = path.join(repo, "apps", "sdwebadmin", "src", "assets", "vite");
    fs.mkdirSync(deep, { recursive: true });
    fs.writeFileSync(path.join(deep, "package.json"), JSON.stringify({ name: "vite-ui" }));

    assert.equal(findGitRoot(deep), realPath(repo));
    const tools = detectExistingTools(deep);
    assert.ok(tools.includes("copilot"), JSON.stringify(tools));
    assert.ok(tools.includes("cursor"), JSON.stringify(tools));
    assert.ok(tools.includes("claude"), JSON.stringify(tools));

    const initRes = runInit(deep, { dryRun: false, stack: "web" });
    assert.deepEqual(initRes.plan.tools, tools);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("3. smart CI workflow skips nested subdirs, non-GitHub remotes, and --no-ci with clear notes", () => {
  const ghRepo = makeTemp("gai-ci-gh-");
  const bbRepo = makeTemp("gai-ci-bb-");
  try {
    initGitRepo(ghRepo, "https://github.com/org/monorepo.git");
    const sub = path.join(ghRepo, "apps", "web");
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, "package.json"), JSON.stringify({ name: "sub-web" }));

    const subInit = runInit(sub, { dryRun: false, stack: "web" });
    const subCi = subInit.plan.plans.find((p) => p.rel === ".github/workflows/ui-guardrails.yml");
    assert.equal(subCi?.action, "skip-existing");
    assert.ok(subCi?.note?.includes("subdirectory of git repo"), subCi?.note);
    assert.equal(fs.existsSync(path.join(sub, ".github", "workflows", "ui-guardrails.yml")), false);

    fs.writeFileSync(path.join(ghRepo, "package.json"), JSON.stringify({ name: "root-web" }));
    assert.equal(parseArgs(["node", "gai", "init", "--no-ci"]).ci, false);
    const noCiInit = runInit(ghRepo, { dryRun: false, stack: "web", ci: false });
    const noCiPlan = noCiInit.plan.plans.find((p) => p.rel === ".github/workflows/ui-guardrails.yml");
    assert.equal(noCiPlan?.action, "skip-existing");
    assert.ok(noCiPlan?.note?.includes("--no-ci"), noCiPlan?.note);
    assert.equal(fs.existsSync(path.join(ghRepo, ".github", "workflows", "ui-guardrails.yml")), false);

    initGitRepo(bbRepo, "ssh://git@bitbucket.example.com:7999/team/repo.git");
    assert.equal(detectGitRemoteHost(bbRepo), "bitbucket");
    fs.writeFileSync(path.join(bbRepo, "package.json"), JSON.stringify({ name: "bb-web" }));
    const bbInit = runInit(bbRepo, { dryRun: false, stack: "web" });
    const bbCi = bbInit.plan.plans.find((p) => p.rel === ".github/workflows/ui-guardrails.yml");
    assert.equal(bbCi?.action, "skip-existing");
    assert.ok(bbCi?.note?.includes("bitbucket"), bbCi?.note);
    assert.equal(fs.existsSync(path.join(bbRepo, ".github", "workflows", "ui-guardrails.yml")), false);
  } finally {
    fs.rmSync(ghRepo, { recursive: true, force: true });
    fs.rmSync(bbRepo, { recursive: true, force: true });
  }
});

test("4. standalone gai lint filters unknown-rule disable-comment errors while keeping no-suppression-comments", async () => {
  const sample = [
    {
      filePath: "/repo/src/App.tsx",
      messages: [
        { ruleId: null, severity: 2, message: "Definition for rule 'react-hooks/exhaustive-deps' was not found." },
        { ruleId: "ui-guardrails/no-suppression-comments", severity: 2, message: "Suppression 'eslint-disable-next-line' hides a checker" },
      ],
      errorCount: 2,
      warningCount: 0,
      fatalErrorCount: 0,
    },
  ];
  const filtered = filterUnknownRuleDisableResults(sample);
  assert.equal(filtered[0].errorCount, 1);
  assert.equal(filtered[0].messages.length, 1);
  assert.equal(filtered[0].messages[0].ruleId, "ui-guardrails/no-suppression-comments");

  const dir = makeTemp("gai-unknown-rule-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "hooks-demo", dependencies: { react: "19.0.0" } }));
    const disableLine = ["eslint", "disable-next-line"].join("-");
    fs.writeFileSync(
      path.join(dir, "src", "App.tsx"),
      `// ${disableLine} react-hooks/exhaustive-deps\nexport const x = 1;\n`,
    );
    runInit(dir, { dryRun: false, stack: "web" });

    const lint = await runLint(dir);
    assert.equal(lint.exitCode, 1, lint.text);
    assert.ok(lint.text.includes("ui-guardrails/no-suppression-comments"), lint.text);
    assert.ok(!lint.text.includes("Definition for rule 'react-hooks/exhaustive-deps' was not found"), lint.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("5. verify.screenshotCmd captures offline PNG evidence without starting dev server", async () => {
  const dir = makeTemp("gai-shot-cmd-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "offline-ui", type: "module" }));
    fs.writeFileSync(
      path.join(dir, "make-shot.mjs"),
      `import fs from "node:fs";
import path from "node:path";
fs.mkdirSync(".guardrails/evidence", { recursive: true });
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(312, 7)]);
fs.writeFileSync(path.join(".guardrails", "evidence", "offline.png"), png);
`,
    );
    runInit(dir, { dryRun: false, stack: "web" });
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      `export default {
  kind: "ui",
  stack: "web",
  verify: {
    screenshotCmd: "node make-shot.mjs",
  },
};
`,
    );
    const loaded = await loadUserConfig(dir);
    assert.equal(loaded.config.verify.screenshotCmd, "node make-shot.mjs");
    assert.equal(readConfigSync(dir).config.verify.screenshotCmd, "node make-shot.mjs");

    const okRes = spawnSync(process.execPath, [path.join(dir, "scripts", "verify.mjs"), "--screenshot"], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(okRes.status, 0, okRes.stdout + okRes.stderr);
    assert.ok(okRes.stdout.includes("PASS  screenshot"), okRes.stdout);
    assert.ok(okRes.stdout.includes("offline.png"), okRes.stdout);
    assert.ok(okRes.stdout.includes("engine=screenshotCmd"), okRes.stdout);

    fs.rmSync(path.join(dir, ".guardrails", "evidence"), { recursive: true, force: true });
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      `export default { kind: "ui", stack: "web", verify: { screenshotCmd: "node -e 'process.exit(0)'" } };\n`,
    );
    const noPng = spawnSync(process.execPath, [path.join(dir, "scripts", "verify.mjs"), "--screenshot"], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(noPng.status, 1, noPng.stdout + noPng.stderr);
    assert.ok(noPng.stderr.includes("no valid PNG found"), noPng.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("6. deep subdirectory fullstack auto-detects nested package.json and honors explicit uiDir/cppDir", async () => {
  const dir = makeTemp("gai-deep-full-");
  try {
    fs.writeFileSync(path.join(dir, "CMakeLists.txt"), "find_package(Drogon REQUIRED)\n");
    fs.mkdirSync(path.join(dir, "controllers"), { recursive: true });
    fs.writeFileSync(path.join(dir, "controllers", "Api.cc"), "int api() { return 0; }\n");
    const nested = path.join(dir, "src", "assets", "vite");
    fs.mkdirSync(path.join(nested, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(nested, "package.json"),
      JSON.stringify({ name: "embedded-ui", dependencies: { react: "19.0.0" }, devDependencies: { vite: "6.0.0" } }),
    );
    fs.writeFileSync(path.join(nested, "vite.config.ts"), "export default { server: { port: 5488 } };\n");
    fs.writeFileSync(path.join(nested, "src", "App.tsx"), "export const App = () => null;\n");

    assert.equal(findNestedPackageJson(dir, 3), "src/assets/vite");
    const info = detect(dir);
    assert.equal(info.uiDir, "src/assets/vite");
    assert.equal(info.capabilities.js, true);
    assert.equal(info.capabilities.cpp, true);
    assert.equal(info.devUrl, "http://127.0.0.1:5488");
    assert.deepEqual(info.dirs.renderer, ["src/assets/vite/src"]);

    runInit(dir, { dryRun: false });
    const cfgText = fs.readFileSync(path.join(dir, "guard.config.mjs"), "utf8");
    assert.ok(cfgText.includes('extends: ["react","drogon"]'), cfgText);
    assert.ok(cfgText.includes('uiDir: "src/assets/vite"'), cfgText);
    assert.ok(fs.readFileSync(path.join(dir, "docs", "feature-map.md"), "utf8").includes("Backend Entry Points & Contracts"));

    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      `export default {
  kind: "fullstack",
  stack: "drogon",
  uiDir: "src/assets/vite",
  cppDir: "controllers",
  verify: { screenshotCmd: "node -e 'process.exit(0)'" },
};
`,
    );
    const loaded = await loadUserConfig(dir);
    assert.equal(loaded.config.uiDir, "src/assets/vite");
    assert.equal(loaded.config.cppDir, "controllers");
    const syncCfg = readConfigSync(dir).config;
    assert.equal(syncCfg.uiDir, "src/assets/vite");
    assert.equal(syncCfg.cppDir, "controllers");

    const explicitInfo = detect(dir, null, loaded.config);
    assert.equal(explicitInfo.uiDir, "src/assets/vite");
    assert.equal(explicitInfo.cppDir, "controllers");
    assert.equal(explicitInfo.capabilities.js, true);
    assert.equal(explicitInfo.capabilities.cpp, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
