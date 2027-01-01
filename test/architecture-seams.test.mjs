import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "../src/cli-args.mjs";
import {
  hasManagedBlock,
  removeLocalExcludeBlock,
  removeManagedBlock,
  replaceManagedBlock,
  upsertLocalExcludeBlock,
} from "../src/git-workspace.mjs";
import { globToRegExp, matchGlob, matchesIgnorePattern, parseGitignoreToGlobs } from "../src/path-match.mjs";

const SRC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");

test("module boundaries stay acyclic and free of reverse imports into init.mjs", () => {
  const cppScan = fs.readFileSync(path.join(SRC_DIR, "cpp-scan.mjs"), "utf8");
  assert.doesNotMatch(cppScan, /from\s+["']\.\/custom-rules\.mjs["']/);

  const doctor = fs.readFileSync(path.join(SRC_DIR, "doctor.mjs"), "utf8");
  assert.doesNotMatch(doctor, /from\s+["']\.\/init\.mjs["']/);

  const hooks = fs.readFileSync(path.join(SRC_DIR, "hooks.mjs"), "utf8");
  assert.doesNotMatch(hooks, /from\s+["']\.\/init\.mjs["']/);
});

test("cli-args bare defaults match normal defaults (including hook: false) and share mode parsing", () => {
  const bare = parseArgs(["node", "gai"]);
  const normal = parseArgs(["node", "gai", "init"]);
  assert.equal(bare.hook, false);
  assert.deepEqual(Object.keys(bare).sort(), Object.keys(normal).sort());

  assert.equal(parseArgs(["node", "gai", "hook", "install"]).mode, "install");
  assert.equal(parseArgs(["node", "gai", "hook", "apps/ui", "status"]).dir, "apps/ui");
  assert.equal(parseArgs(["node", "gai", "burn-in", "reset"]).mode, "reset");
  assert.equal(parseArgs(["node", "gai", "burn-in", "apps/ui", "off"]).dir, "apps/ui");
});

test("git-workspace managed block and local exclude helpers anchor markers and avoid $ or prefix collisions", () => {
  const rootMarkers = { start: "# guard-ai:start", end: "# guard-ai:end" };
  const subMarkers = { start: "# guard-ai:start:apps/web", end: "# guard-ai:end:apps/web" };
  const doc = "# guard-ai:start:apps/web\nsub-body\n# guard-ai:end:apps/web\n";
  assert.equal(hasManagedBlock(doc, rootMarkers), false);
  assert.equal(hasManagedBlock(doc, subMarkers), true);

  const replaced = replaceManagedBlock(doc, subMarkers, "# guard-ai:start:apps/web\n$&-literal\n# guard-ai:end:apps/web");
  assert.match(replaced, /\$&-literal/);
  assert.equal(removeManagedBlock(replaced, subMarkers).trim(), "");

  // Local exclude prefix collision: root markers must not match or corrupt `(apps/web)` block
  const rootEx = { start: "# guard-ai:local:start", end: "# guard-ai:local:end" };
  const subEx = { start: "# guard-ai:local:start (apps/web)", end: "# guard-ai:local:end (apps/web)" };
  const withSub = upsertLocalExcludeBlock("# user\n", ["apps/web/.guardrails/"], subEx);
  assert.equal(removeLocalExcludeBlock(withSub, rootEx), withSub);
  const withBoth = upsertLocalExcludeBlock(withSub, [".guardrails/"], rootEx);
  const rootRemoved = removeLocalExcludeBlock(withBoth, rootEx);
  assert.match(rootRemoved, /# guard-ai:local:start \(apps\/web\)/);
  assert.match(rootRemoved, /apps\/web\/\.guardrails\//);
  assert.doesNotMatch(rootRemoved, /# guard-ai:local:start\n/);
});

test("path-match handles globs, ignore patterns, and gitignore lines cleanly", () => {
  assert.equal(globToRegExp("src/**/*.{ts,tsx}").test("src/app/main.tsx"), true);
  assert.equal(matchGlob("src/db/index.ts", ["src/db/**"]), true);
  assert.equal(matchesIgnorePattern("vendor/foo/bar.cpp", "vendor"), true);
  assert.equal(matchesIgnorePattern("src/gen/a.cpp", "src/gen/*.cpp"), true);
  assert.deepEqual(parseGitignoreToGlobs("dist/\n*.log\nnode_modules/\n"), ["**/dist/**", "**/*.log"]);
});
