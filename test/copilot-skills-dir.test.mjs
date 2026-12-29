import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { runInit } from "../src/init.mjs";
import { runDoctor } from "../src/doctor.mjs";
import {
  collectUnknownKeyWarnings,
  loadUserConfig,
  readConfigSync,
  renderConfigSource,
  resolveCopilotSkillsDir,
} from "../src/config.mjs";
import { detectExistingTools } from "../src/detect.mjs";
import { SKILL_IDS } from "../src/prompts.mjs";

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writePkg(dir, extra = {}) {
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "fixture-app", version: "0.0.0", private: true, ...extra }, null, 2) + "\n",
  );
}

test("Test 1: Copilot-only with explicit skillsDir: '.agents/skills' writes to .agents/skills/ and passes doctor", async () => {
  const dir = makeTemp("gai-copilot-explicit-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    writePkg(dir);
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      `export default {
  kind: "ui",
  stack: "web",
  agents: {
    tools: ["copilot"],
    skillsDir: ".agents/skills",
  },
};\n`,
    );

    const loaded = await loadUserConfig(dir);
    assert.deepEqual(loaded.warnings, []);
    assert.equal(loaded.config.agents?.skillsDir, ".agents/skills");
    assert.equal(readConfigSync(dir).config.agents?.skillsDir, ".agents/skills");

    const rendered = renderConfigSource({
      kind: "ui",
      stack: "web",
      tools: ["copilot"],
      agents: loaded.config.agents,
    });
    assert.ok(rendered.includes('skillsDir: ".agents/skills"'), rendered);
    assert.ok(!rendered.includes("defineConfig"), rendered);

    runInit(dir, { dryRun: false });

    for (const id of SKILL_IDS) {
      assert.equal(fs.existsSync(path.join(dir, ".agents", "skills", id, "SKILL.md")), true, `missing .agents/skills/${id}/SKILL.md`);
      assert.equal(fs.existsSync(path.join(dir, ".github", "skills", id, "SKILL.md")), false);
      assert.equal(fs.existsSync(path.join(dir, ".github", "prompts", `${id}.prompt.md`)), false);
    }
    assert.equal(fs.existsSync(path.join(dir, ".github", "skills")), false);
    assert.equal(fs.existsSync(path.join(dir, ".github", "prompts")), false);

    const copilotInstructions = fs.readFileSync(path.join(dir, ".github", "copilot-instructions.md"), "utf8");
    assert.ok(copilotInstructions.includes("Skills in `.agents/skills/`."), copilotInstructions);

    const doc = runDoctor(dir, loaded.config, loaded.warnings);
    assert.ok(doc.text.includes(`PASS  Copilot skills — ${SKILL_IDS.length} workflows in .agents/skills`), doc.text);
    assert.ok(!doc.text.includes("Antigravity skills"), doc.text);

    assert.deepEqual(detectExistingTools(dir), ["copilot"]);
    assert.deepEqual(collectUnknownKeyWarnings({ agents: { tools: ["copilot"], skillsDir: ".agents/skills" } }), []);
    assert.throws(() => resolveCopilotSkillsDir(dir, { agents: { skillsDir: "../escape" } }, ["copilot"]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Test 2: Copilot-only with pre-existing .agents/skills/ and vendored .github/skills/ reuses .agents/skills/ untouched", () => {
  const dir = makeTemp("gai-copilot-existing-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    writePkg(dir);

    const customSkill = path.join(dir, ".agents", "skills", "custom", "SKILL.md");
    fs.mkdirSync(path.dirname(customSkill), { recursive: true });
    fs.writeFileSync(customSkill, "# Custom Agent Skill\n");

    const vendoredSkill = path.join(dir, ".github", "skills", "vendored", "SKILL.md");
    fs.mkdirSync(path.dirname(vendoredSkill), { recursive: true });
    fs.writeFileSync(vendoredSkill, "# Vendored GitHub Skill\n");

    runInit(dir, { dryRun: false, tools: ["copilot"], stack: "web" });

    assert.equal(fs.readFileSync(customSkill, "utf8"), "# Custom Agent Skill\n");
    assert.equal(fs.readFileSync(vendoredSkill, "utf8"), "# Vendored GitHub Skill\n");
    for (const id of SKILL_IDS) {
      assert.equal(fs.existsSync(path.join(dir, ".agents", "skills", id, "SKILL.md")), true);
      assert.equal(fs.existsSync(path.join(dir, ".github", "skills", id, "SKILL.md")), false);
    }

    const copilotInstructions = fs.readFileSync(path.join(dir, ".github", "copilot-instructions.md"), "utf8");
    assert.ok(copilotInstructions.includes("Skills in `.agents/skills/`."), copilotInstructions);

    const doc = runDoctor(dir);
    assert.ok(doc.text.includes(`PASS  Copilot skills — ${SKILL_IDS.length} workflows in .agents/skills`), doc.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Test 3: Copilot-only on clean repo defaults to .github/skills/", () => {
  const dir = makeTemp("gai-copilot-clean-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    writePkg(dir);

    runInit(dir, { dryRun: false, tools: ["copilot"], stack: "web" });

    for (const id of SKILL_IDS) {
      assert.equal(fs.existsSync(path.join(dir, ".github", "skills", id, "SKILL.md")), true);
    }
    assert.equal(fs.existsSync(path.join(dir, ".agents")), false);
    assert.equal(fs.existsSync(path.join(dir, ".github", "prompts")), false);

    const copilotInstructions = fs.readFileSync(path.join(dir, ".github", "copilot-instructions.md"), "utf8");
    assert.ok(copilotInstructions.includes("Skills in `.github/skills/`."), copilotInstructions);

    const doc = runDoctor(dir);
    assert.ok(doc.text.includes(`PASS  Copilot skills — ${SKILL_IDS.length} workflows in .github/skills`), doc.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Test 4: Backward compatibility with agents: { tools: ['antigravity', 'copilot'] } has no duplicate files", async () => {
  const dir = makeTemp("gai-copilot-compat-");
  try {
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    writePkg(dir);
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      `export default {
  kind: "ui",
  stack: "web",
  agents: {
    tools: ["antigravity", "copilot"],
  },
};\n`,
    );

    const loaded = await loadUserConfig(dir);
    runInit(dir, { dryRun: false, userConfig: loaded.config });

    for (const id of SKILL_IDS) {
      assert.equal(fs.existsSync(path.join(dir, ".agents", "skills", id, "SKILL.md")), true);
      assert.equal(fs.existsSync(path.join(dir, ".github", "skills", id, "SKILL.md")), false);
      assert.equal(fs.existsSync(path.join(dir, ".github", "prompts", `${id}.prompt.md`)), false);
    }

    const doc = runDoctor(dir, loaded.config, loaded.warnings);
    assert.ok(doc.text.includes(`PASS  Antigravity skills — ${SKILL_IDS.length} workflows`), doc.text);
    assert.ok(doc.text.includes(`PASS  Copilot skills — ${SKILL_IDS.length} workflows reused from .agents/skills`), doc.text);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Test 5: skillsDir rejects absolute paths, Windows paths, and traversal; root !== gitRoot reuses root .agents/skills", () => {
  const gitRoot = makeTemp("gai-copilot-monorepo-");
  try {
    spawnSync("git", ["init", "-q"], { cwd: gitRoot });
    fs.mkdirSync(path.join(gitRoot, ".agents", "skills"), { recursive: true });
    const sub = path.join(gitRoot, "apps", "web");
    fs.mkdirSync(path.join(sub, "src"), { recursive: true });
    writePkg(sub);

    assert.throws(() => resolveCopilotSkillsDir(sub, { agents: { skillsDir: "/etc/skills" } }, ["copilot"]));
    assert.throws(() => resolveCopilotSkillsDir(sub, { agents: { skillsDir: "C:\\skills" } }, ["copilot"]));
    assert.throws(() => resolveCopilotSkillsDir(sub, { agents: { skillsDir: "a/../b" } }, ["copilot"]));
    assert.throws(() => resolveCopilotSkillsDir(sub, { agents: { skillsDir: "." } }, ["copilot"]));
    assert.equal(resolveCopilotSkillsDir(sub, {}, ["copilot"]), ".agents/skills");
    assert.equal(
      resolveCopilotSkillsDir(sub, { agents: { skillsDir: ".custom\\skills/" } }, ["copilot"]),
      ".custom/skills",
    );
  } finally {
    fs.rmSync(gitRoot, { recursive: true, force: true });
  }
});
