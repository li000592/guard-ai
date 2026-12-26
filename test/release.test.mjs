import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkReleaseState,
  extractReleaseNotes,
  nextVersion,
  promoteUnreleased,
} from "../scripts/release-check.mjs";
import { prepareRelease } from "../scripts/prepare-release.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const validChangelog = `# Changelog

## [Unreleased]

### Added

- Next feature.

## [0.2.5] - 2026-12-26

### Added

- Current release notes.
`;

test("release metadata check accepts a matching version and rejects drift", () => {
  const ok = checkReleaseState({
    pkgVersion: "0.2.5",
    lockVersion: "0.2.5",
    changelog: validChangelog,
    tag: "v0.2.5",
  });
  assert.equal(ok.ok, true, ok.errors.join("\n"));

  const badTag = checkReleaseState({
    pkgVersion: "0.2.5",
    lockVersion: "0.2.5",
    changelog: validChangelog,
    tag: "v0.2.4",
  });
  assert.equal(badTag.ok, false);
  assert.ok(badTag.errors.some((error) => error.includes("does not match")), badTag.errors.join("\n"));

  const missingSection = checkReleaseState({
    pkgVersion: "0.2.6",
    lockVersion: "0.2.6",
    changelog: validChangelog,
  });
  assert.equal(missingSection.ok, false);
  assert.ok(missingSection.errors.some((error) => error.includes("[0.2.6]")), missingSection.errors.join("\n"));
});

test("changelog notes extract the requested version and refuse an empty Unreleased promotion", () => {
  assert.match(extractReleaseNotes(validChangelog, "0.2.5"), /Current release notes/);
  assert.equal(nextVersion("0.2.5", "minor"), "0.3.0");
  const promoted = promoteUnreleased(validChangelog, "0.3.0", "2026-12-27");
  assert.match(promoted, /## \[Unreleased\]\n\n## \[0.3.0\] - 2026-12-27/);
  assert.match(promoted, /Next feature/);
  const emptyUnreleased = validChangelog.replace("### Added\n\n- Next feature.\n", "");
  assert.throws(() => promoteUnreleased(emptyUnreleased, "0.3.0", "2026-12-27"));
});

test("prepare-release bumps package files only when Unreleased notes exist", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gai-release-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "guard-ai-fixture", version: "0.2.5" }, null, 2) + "\n");
  fs.writeFileSync(
    path.join(dir, "package-lock.json"),
    JSON.stringify({ name: "guard-ai-fixture", version: "0.2.5", lockfileVersion: 3, packages: { "": { version: "0.2.5" } } }, null, 2) + "\n",
  );
  fs.writeFileSync(path.join(dir, "CHANGELOG.md"), validChangelog);

  const empty = validChangelog.replace("### Added\n\n- Next feature.\n", "");
  fs.writeFileSync(path.join(dir, "CHANGELOG.md"), empty);
  assert.throws(() => prepareRelease({ root: dir, bump: "minor", date: "2026-12-27" }));

  fs.writeFileSync(path.join(dir, "CHANGELOG.md"), validChangelog);
  const prepared = prepareRelease({ root: dir, bump: "minor", date: "2026-12-27" });
  assert.equal(prepared.version, "0.3.0");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).version, "0.3.0");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "package-lock.json"), "utf8")).version, "0.3.0");
  const changelog = fs.readFileSync(path.join(dir, "CHANGELOG.md"), "utf8");
  assert.match(changelog, /## \[0.3.0\] - 2026-12-27/);
  assert.match(changelog, /Next feature/);
});

test("this repository currently satisfies the release metadata check", () => {
  const result = spawnSync(process.execPath, ["scripts/release-check.mjs"], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
