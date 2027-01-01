import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SKILL_IDS } from "../src/prompts.mjs";
import { checkPluginFiles, syncPluginFiles } from "../scripts/sync-plugin.mjs";

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("repo plugin files are in sync with package.json and src/prompts.mjs", () => {
  const res = checkPluginFiles(REPO_ROOT);
  assert.equal(res.ok, true, res.errors.join("\n"));

  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  const cursorManifest = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, ".cursor-plugin", "plugin.json"), "utf8"),
  );
  const claudeManifest = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, ".claude-plugin", "plugin.json"), "utf8"),
  );
  const claudeHooks = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "hooks", "hooks.json"), "utf8"),
  );
  const cursorHooks = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "hooks", "cursor-hooks.json"), "utf8"),
  );

  assert.equal(cursorManifest.version, pkg.version);
  assert.equal(claudeManifest.version, pkg.version);
  assert.equal(cursorManifest.hooks, "./hooks/cursor-hooks.json");
  assert.equal(claudeManifest.hooks, "./hooks/hooks.json");
  assert.equal(cursorManifest.skills, "./skills/");
  assert.equal(claudeManifest.skills, "./skills/");
  assert.equal(cursorHooks.version, 1);
  assert.match(cursorHooks.hooks.stop[0].command, /CURSOR_PLUGIN_ROOT.*bin\/guard-ai\.mjs.*learn --capture --event stop/);
  assert.match(claudeHooks.hooks.Stop[0].hooks[0].command, /CLAUDE_PLUGIN_ROOT.*bin\/guard-ai\.mjs.*learn --capture --event stop/);
  assert.match(claudeHooks.hooks.SessionEnd[0].hooks[0].command, /CLAUDE_PLUGIN_ROOT.*bin\/guard-ai\.mjs.*learn --capture --event session-end/);

  for (const id of SKILL_IDS) {
    const skillPath = path.join(REPO_ROOT, "skills", id, "SKILL.md");
    assert.equal(fs.existsSync(skillPath), true, `missing skills/${id}/SKILL.md`);
  }
});

test("checkPluginFiles flags version drift, modified SKILL.md, and stale skill directories", () => {
  const dir = makeTemp("gai-plugin-drift-");
  try {
    const pkg = { name: "guard-ai", version: "1.2.3", license: "MIT", homepage: "https://example.com" };
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));

    const first = syncPluginFiles({ root: dir });
    assert.equal(first.written.length, 4 + SKILL_IDS.length);
    assert.equal(checkPluginFiles(dir).ok, true);

    // Idempotent second run writes zero files
    const second = syncPluginFiles({ root: dir });
    assert.equal(second.written.length, 0);
    assert.equal(second.removed.length, 0);

    // Version bump without re-sync fails drift check
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ ...pkg, version: "1.2.4" }));
    const verDrift = checkPluginFiles(dir);
    assert.equal(verDrift.ok, false);
    assert.ok(verDrift.errors.some((e) => e.includes(".cursor-plugin/plugin.json")));
    assert.ok(verDrift.errors.some((e) => e.includes(".claude-plugin/plugin.json")));

    // Modified SKILL.md and stale skill directory fail drift check
    fs.writeFileSync(path.join(dir, "skills", SKILL_IDS[0], "SKILL.md"), "tampered\n");
    fs.mkdirSync(path.join(dir, "skills", "obsolete-skill"), { recursive: true });
    fs.writeFileSync(path.join(dir, "skills", "obsolete-skill", "SKILL.md"), "old\n");
    const contentDrift = checkPluginFiles(dir);
    assert.equal(contentDrift.ok, false);
    assert.ok(contentDrift.errors.some((e) => e.includes(`skills/${SKILL_IDS[0]}/SKILL.md`)));
    assert.ok(contentDrift.errors.some((e) => e.includes("skills/obsolete-skill/")));

    // Sync repairs everything cleanly and prunes obsolete skill directory
    const repaired = syncPluginFiles({ root: dir });
    assert.deepEqual(repaired.removed, ["skills/obsolete-skill/"]);
    assert.equal(checkPluginFiles(dir).ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
