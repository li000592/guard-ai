import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ESLint } from "eslint";
import { loadUserConfig, readConfigSync, renderConfigSource } from "../src/config.mjs";
import { analyzeDiffIntegrity } from "../src/integrity.mjs";
import { runInit } from "../src/init.mjs";
import { runCheck, runDoctor } from "../src/doctor.mjs";
import plugin from "../src/eslint-plugin.mjs";
import { buildGuardrailsRules } from "../src/rules-preset.mjs";
import { createOxlintConfig } from "../src/oxlint.mjs";
import { SKILL_IDS } from "../src/prompts.mjs";

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writePkg(dir, extra = {}) {
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "skills-070", scripts: { dev: "vite" }, devDependencies: { "guard-ai": "0.6.1" }, ...extra }, null, 2),
  );
}

test("init respects verify.run/features and does not point agents at a parallel verify.mjs harness", async () => {
  const dir = makeTemp("gai-verify-cfg-");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "index.ts"), "export const ok = 1;\n");
  writePkg(dir);
  fs.writeFileSync(
    path.join(dir, "guard.config.mjs"),
    `export default {
  kind: "ui",
  stack: "web",
  tools: ["antigravity"],
  verify: { run: "npm run verify", features: "features.yaml", evidence: "artifacts" },
};\n`,
  );

  const loaded = await loadUserConfig(dir);
  assert.equal(loaded.config.verify.doctorCmd, "npm run verify");
  assert.equal(loaded.config.verify.features, "features.yaml");
  assert.equal(readConfigSync(dir).config.verify.features, "features.yaml");
  assert.equal(readConfigSync(dir).config.verify.doctorCmd, "npm run verify");

  runInit(dir, { dryRun: false, userConfig: loaded.config, tools: ["antigravity"], stack: "web" });

  assert.equal(fs.existsSync(path.join(dir, "scripts", "verify.mjs")), false);
  assert.equal(fs.existsSync(path.join(dir, "docs", "feature-map.md")), false);
  assert.equal(fs.existsSync(path.join(dir, "features.yaml")), true);

  const agents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
  assert.ok(agents.includes("npm run verify"), agents);
  assert.ok(agents.includes("features.yaml"), agents);
  assert.ok(!agents.includes("scripts/verify.mjs --screenshot"), agents);
  assert.ok(agents.includes("`execute`"), agents);
  assert.ok(agents.includes("`quality`"), agents);
  assert.ok(agents.includes("Scoped Verification"), agents);

  const skill = fs.readFileSync(path.join(dir, ".agents", "skills", "create-verification-skill", "SKILL.md"), "utf8");
  assert.ok(skill.includes("features.yaml"), skill);
  assert.ok(skill.includes("npm run verify"), skill);
  assert.ok(skill.includes("Write only to the configured harness paths above"), skill);
  assert.ok(!skill.includes("scripts/verify.mjs"), skill);
  assert.ok(!skill.includes("docs/feature-map.md"), skill);

  const rendered = renderConfigSource({
    kind: "ui",
    stack: "web",
    tools: ["antigravity"],
    burnIn: true,
    strictReact: false,
    explanatoryComments: false,
    verify: loaded.config.verify,
  });
  assert.ok(rendered.includes('features: "features.yaml"'), rendered);

  const doc = runDoctor(dir, loaded.config);
  assert.ok(doc.text.includes("WARN  features.yaml"), doc.text);
  assert.ok(!doc.text.includes("docs/feature-map.md"), doc.text);

  fs.unlinkSync(path.join(dir, "features.yaml"));
  const missing = runDoctor(dir, loaded.config);
  assert.ok(missing.text.includes("FAIL  features.yaml"), missing.text);

  fs.writeFileSync(path.join(dir, "features.yaml"), "features:\n  - id: home\n    description: Home\n    route: /\n");
  const check = await runCheck(dir, { userConfig: loaded.config });
  assert.ok(check.text.includes("PASS  features.yaml — populated"), check.text);
});

test("default init still scaffolds the stock verify harness and feature map", async () => {
  const dir = makeTemp("gai-verify-default-");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "index.ts"), "export const ok = 1;\n");
  writePkg(dir);
  runInit(dir, { dryRun: false, tools: ["antigravity"], stack: "web" });

  assert.equal(fs.existsSync(path.join(dir, "scripts", "verify.mjs")), true);
  assert.equal(fs.existsSync(path.join(dir, "docs", "feature-map.md")), true);
  const agents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
  assert.ok(agents.includes("scripts/verify.mjs --screenshot"), agents);
  const check = await runCheck(dir);
  assert.ok(check.text.includes("TODO  docs/feature-map.md"), check.text);
});

test("Copilot reuses .agents/skills when Antigravity is also selected, and writes .github/skills otherwise", () => {
  const shared = makeTemp("gai-copilot-shared-");
  fs.mkdirSync(path.join(shared, "src"), { recursive: true });
  writePkg(shared);
  runInit(shared, { dryRun: false, tools: ["antigravity", "copilot"], stack: "web" });
  assert.equal(fs.existsSync(path.join(shared, ".agents", "skills", "execute", "SKILL.md")), true);
  assert.equal(fs.existsSync(path.join(shared, ".github", "prompts", "execute.prompt.md")), false);
  assert.equal(fs.existsSync(path.join(shared, ".github", "skills", "execute", "SKILL.md")), false);
  const sharedDoc = runDoctor(shared);
  assert.ok(sharedDoc.text.includes(`PASS  Copilot skills — ${SKILL_IDS.length} workflows reused from .agents/skills`), sharedDoc.text);

  const copilotOnly = makeTemp("gai-copilot-only-");
  fs.mkdirSync(path.join(copilotOnly, "src"), { recursive: true });
  writePkg(copilotOnly);
  runInit(copilotOnly, { dryRun: false, tools: ["copilot"], stack: "web" });
  assert.equal(fs.existsSync(path.join(copilotOnly, ".github", "skills", "quality", "SKILL.md")), true);
  assert.equal(fs.existsSync(path.join(copilotOnly, ".github", "prompts", "quality.prompt.md")), false);
  const onlyDoc = runDoctor(copilotOnly);
  assert.ok(onlyDoc.text.includes(`PASS  Copilot skills — ${SKILL_IDS.length} workflows in .github/skills`), onlyDoc.text);

  fs.unlinkSync(path.join(copilotOnly, ".github", "skills", "quality", "SKILL.md"));
  const broken = runDoctor(copilotOnly);
  assert.ok(broken.text.includes("FAIL  Copilot skills"), broken.text);
});

test("Electron init writes path-scoped instructions from electronLayout", () => {
  const dir = makeTemp("gai-elec-inst-");
  fs.mkdirSync(path.join(dir, "src", "electron"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src", "renderer"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "electron", "main.ts"), "export const main = 1;\n");
  fs.writeFileSync(path.join(dir, "src", "electron", "preload.ts"), "export const preload = 1;\n");
  fs.writeFileSync(path.join(dir, "src", "renderer", "app.tsx"), "export const app = 1;\n");
  writePkg(dir, { devDependencies: { "guard-ai": "0.6.1", electron: "35.0.0" } });
  fs.writeFileSync(
    path.join(dir, "guard.config.mjs"),
    `export default {
  kind: "ui",
  stack: "electron",
  tools: ["cursor", "copilot"],
  electronLayout: { main: ["src/electron"], preload: ["src/electron/preload.ts"], renderer: ["src/renderer"] },
};\n`,
  );
  const cfg = readConfigSync(dir).config;
  runInit(dir, { dryRun: false, userConfig: cfg, tools: ["cursor", "copilot"], stack: "electron" });

  const mainInst = fs.readFileSync(path.join(dir, ".github", "instructions", "electron-main.instructions.md"), "utf8");
  assert.ok(mainInst.includes('applyTo: "src/electron/**"'), mainInst);
  assert.ok(mainInst.includes("contextIsolation: true"), mainInst);

  const preloadRule = fs.readFileSync(path.join(dir, ".cursor", "rules", "electron-preload-ipc.mdc"), "utf8");
  assert.ok(preloadRule.includes("globs: src/electron/preload.ts"), preloadRule);
  assert.ok(preloadRule.includes("contextBridge.exposeInMainWorld"), preloadRule);

  const agents = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
  assert.ok(agents.includes(".guardrails/instructions/electron-renderer.md"), agents);

  const doc = runDoctor(dir, cfg);
  assert.equal(doc.exitCode, 0, doc.text);
  assert.ok(doc.text.includes("PASS  Electron instructions"), doc.text);

  fs.unlinkSync(path.join(dir, ".guardrails", "instructions", "electron-main.md"));
  const stillOk = runDoctor(dir, cfg);
  assert.ok(stillOk.text.includes("PASS  Electron instructions"), stillOk.text);

  fs.unlinkSync(path.join(dir, ".cursor", "rules", "electron-main.mdc"));
  const broken = runDoctor(dir, cfg);
  assert.ok(broken.text.includes("FAIL  Electron instructions"), broken.text);
});

test("allowTicketId accepts ticket provenance and still rejects bare suppressions", async () => {
  const rule = plugin.rules["no-suppression-comments"];
  const run = (comments, options) => {
    const reports = [];
    const visitor = rule.create({
      options,
      sourceCode: { getAllComments: () => comments },
      report: (r) => reports.push(r),
    });
    visitor.Program();
    return reports;
  };

  const ticketComment = [{ type: "Line", value: " eslint-disable-next-line no-console -- legacy (PROJ-1234)", loc: { start: { line: 1 } } }];
  const bareComment = [{ type: "Line", value: " eslint-disable-next-line no-console", loc: { start: { line: 1 } } }];

  assert.equal(run(ticketComment, []).length, 1);
  assert.equal(run(ticketComment, [{ allowTicketId: true }]).length, 0);
  assert.equal(run(bareComment, [{ allowTicketId: true }]).length, 1);

  const ticketDiff = `diff --git a/src/app.ts b/src/app.ts
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,0 +1,1 @@
+// eslint-disable-next-line no-console -- tracked in PROJ-1234
`;
  assert.equal(analyzeDiffIntegrity(ticketDiff).some((f) => f.kind === "bare-suppression"), true);
  assert.equal(analyzeDiffIntegrity(ticketDiff, { allowTicketId: true }).some((f) => f.kind === "bare-suppression"), false);
  assert.equal(
    analyzeDiffIntegrity(
      `diff --git a/src/app.ts b/src/app.ts
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,0 +1,1 @@
+// eslint-disable-next-line no-console
`,
      { allowTicketId: true },
    ).some((f) => f.kind === "bare-suppression"),
    true,
  );

  const rules = buildGuardrailsRules({ allowTicketId: true });
  assert.deepEqual(rules["ui-guardrails/no-suppression-comments"], ["error", { allowTicketId: true }]);
  const ox = createOxlintConfig({ allowTicketId: true });
  assert.deepEqual(ox.rules["ui-guardrails/no-suppression-comments"], ["error", { allowTicketId: true }]);

  const dir = makeTemp("gai-ticket-");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "app.ts"), "export const n = 1;\n// eslint-disable-next-line no-console -- PROJ-1234\nconsole.log(n);\n");
  writePkg(dir);
  const eslint = new ESLint({
    cwd: dir,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.ts"],
        plugins: { "ui-guardrails": plugin },
        rules: { "ui-guardrails/no-suppression-comments": ["error", { allowTicketId: true }] },
      },
    ],
  });
  const results = await eslint.lintFiles(["src/app.ts"]);
  assert.equal(results[0].errorCount, 0, JSON.stringify(results[0].messages));
});
