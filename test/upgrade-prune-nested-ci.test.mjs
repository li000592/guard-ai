import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(REPO_ROOT, "bin", "guard-ai.mjs");
const CI_REL = ".github/workflows/ui-guardrails.yml";

function sha(content) {
  return crypto.createHash("sha256").update(content).digest("hex");
}

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runCli(args, cwd) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: "utf8",
  });
}

function seedNestedProject(gitRoot, ciContent, withManifestEntry) {
  spawnSync("git", ["init", "-q"], { cwd: gitRoot });
  const sub = path.join(gitRoot, "apps", "ui");
  fs.mkdirSync(path.join(sub, "src"), { recursive: true });
  fs.mkdirSync(path.join(sub, ".github", "workflows"), { recursive: true });
  fs.writeFileSync(path.join(sub, "package.json"), JSON.stringify({ name: "nested-ui", type: "module" }, null, 2));
  fs.writeFileSync(path.join(sub, "src", "index.js"), "export const ok = 1;\n");

  const initRes = runCli(["init", ".", "--yes", "--no-burn-in", "--stack", "web"], sub);
  assert.equal(initRes.status, 0, initRes.stdout + initRes.stderr);

  const ciAbs = path.join(sub, CI_REL);
  fs.writeFileSync(ciAbs, ciContent);

  if (withManifestEntry) {
    const manifestPath = path.join(sub, ".guardrails", "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.files[CI_REL] = { hash: sha("name: old-managed-ci\n"), kind: "ci" };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  }
  return sub;
}

test("gai upgrade prunes unmodified nested CI workflow (with and without manifest entry) and doctor has no nested CI warning", () => {
  for (const withManifestEntry of [true, false]) {
    const gitRoot = makeTemp(`gai-nested-ci-prune-${withManifestEntry ? "manifest" : "legacy"}-`);
    try {
      const sub = seedNestedProject(gitRoot, "name: old-managed-ci\n", withManifestEntry);

      const up = runCli(["upgrade", ".", "--yes"], sub);
      assert.equal(up.status, 0, up.stdout + up.stderr);

      const ciLines = up.stdout.split(/\r?\n/).filter((l) => l.includes(CI_REL));
      assert.ok(ciLines.some((l) => l.includes("prune")), up.stdout);
      assert.equal(
        ciLines.some((l) => l.includes("skip-existing")),
        false,
        `expected no skip-existing alongside prune:\n${up.stdout}`,
      );

      assert.equal(fs.existsSync(path.join(sub, CI_REL)), false);
      assert.equal(fs.existsSync(path.join(sub, ".github", "workflows")), false);
      assert.equal(fs.existsSync(path.join(sub, ".github")), false);

      const manifest = JSON.parse(fs.readFileSync(path.join(sub, ".guardrails", "manifest.json"), "utf8"));
      assert.equal(CI_REL in (manifest.files ?? {}), false);

      const doc = runCli(["doctor", "."], sub);
      assert.doesNotMatch(doc.stdout, /WARN\s+nested CI workflow/, doc.stdout);
    } finally {
      fs.rmSync(gitRoot, { recursive: true, force: true });
    }
  }
});

test("gai upgrade warns and keeps user-modified nested CI workflow without emitting skip-existing", () => {
  const gitRoot = makeTemp("gai-nested-ci-edited-");
  try {
    const edited = "name: custom-user-edited-ci\n";
    const sub = seedNestedProject(gitRoot, edited, true);

    const up = runCli(["upgrade", ".", "--yes"], sub);
    assert.equal(up.status, 0, up.stdout + up.stderr);

    const ciLines = up.stdout.split(/\r?\n/).filter((l) => l.includes(CI_REL));
    assert.ok(ciLines.some((l) => l.includes("warn-stale")), up.stdout);
    assert.equal(
      ciLines.some((l) => l.includes("skip-existing")),
      false,
      `expected no skip-existing alongside warn-stale:\n${up.stdout}`,
    );

    const ciAbs = path.join(sub, CI_REL);
    assert.equal(fs.existsSync(ciAbs), true);
    assert.equal(fs.readFileSync(ciAbs, "utf8"), edited);
  } finally {
    fs.rmSync(gitRoot, { recursive: true, force: true });
  }
});
