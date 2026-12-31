import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runInit } from "../src/init.mjs";
import { renderSkills } from "../src/prompts.mjs";

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("all generated SKILL.md files properly quote YAML frontmatter description (including shift-left)", () => {
  const dir = makeTemp("gai-skill-yaml-");
  try {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "skill-yaml-demo", type: "module" }, null, 2));
    runInit(dir, {
      dryRun: false,
      stack: "web",
      tools: ["antigravity", "cursor", "copilot"],
      burnIn: false,
    });

    const skills = renderSkills({ info: { dirs: {} } });
    const byId = new Map(skills.map((s) => [s.id, s]));
    const skillDirs = [
      path.join(dir, ".agents", "skills"),
      path.join(dir, ".cursor", "skills"),
    ];
    let checked = 0;
    for (const base of skillDirs) {
      for (const entry of fs.readdirSync(base)) {
        const skillPath = path.join(base, entry, "SKILL.md");
        if (!fs.existsSync(skillPath)) continue;
        checked += 1;
        const text = fs.readFileSync(skillPath, "utf8");
        const fmMatch = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
        assert.ok(fmMatch, `missing YAML frontmatter in ${skillPath}`);
        const descLine = fmMatch[1].split(/\r?\n/).find((l) => l.startsWith("description:"));
        assert.ok(descLine, `missing description in ${skillPath}`);
        const rawValue = descLine.slice("description:".length).trim();
        assert.ok(
          rawValue.startsWith('"') && rawValue.endsWith('"'),
          `expected double-quoted YAML description in ${skillPath}, got: ${descLine}`,
        );
        const parsed = JSON.parse(rawValue);
        const expected = byId.get(entry)?.description;
        assert.equal(parsed, expected, `description mismatch for ${entry}`);
      }
    }
    assert.ok(checked >= skills.length * 2, `expected at least ${skills.length * 2} SKILL.md files, checked ${checked}`);

    // Explicitly verify shift-left (contains ": ") is safely double-quoted
    const shiftLeft = fs.readFileSync(path.join(dir, ".agents", "skills", "shift-left", "SKILL.md"), "utf8");
    const shiftDesc = shiftLeft.split(/\r?\n/).find((l) => l.startsWith("description:"));
    assert.match(shiftDesc ?? "", /^description: "After a correction: /);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
