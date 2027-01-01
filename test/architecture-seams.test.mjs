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
import os from "node:os";
import { CONFIG_SCHEMA, readConfigSync } from "../src/config.mjs";
import { formatJsonResult, integrityFindingsToRules, normalizeFinding } from "../src/diagnostics.mjs";
import { quoteWinArg, runLint } from "../src/lint-gate.mjs";
import { globToRegExp, matchGlob, matchesIgnorePattern, parseGitignoreToGlobs } from "../src/path-match.mjs";

const SRC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");

test("module boundaries stay acyclic and free of reverse imports into init.mjs", () => {
  assert.equal(fs.existsSync(path.join(SRC_DIR, "changed-files.mjs")), false);

  const cppScan = fs.readFileSync(path.join(SRC_DIR, "cpp-scan.mjs"), "utf8");
  assert.doesNotMatch(cppScan, /from\s+["']\.\/custom-rules\.mjs["']/);

  const doctor = fs.readFileSync(path.join(SRC_DIR, "doctor.mjs"), "utf8");
  assert.doesNotMatch(doctor, /from\s+["']\.\/init\.mjs["']/);
  assert.doesNotMatch(doctor, /from\s+["']\.\/changed-files\.mjs["']/);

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

  assert.throws(() => parseArgs(["node", "gai", "init", "--level"]), /--level requires a tier:/);
  assert.throws(() => parseArgs(["node", "gai", "init", "--tools"]), /--tools requires a comma-separated list:/);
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

  // Leading block removal must not leave a leading blank line, and CRLF files keep CRLF
  assert.equal(
    removeManagedBlock("# guard-ai:start\nbody\n# guard-ai:end\n#!/bin/sh\necho hi\n", rootMarkers),
    "#!/bin/sh\necho hi\n",
  );
  assert.equal(
    removeManagedBlock("top\r\n# guard-ai:start\r\nbody\r\n# guard-ai:end\r\nbottom\r\n", rootMarkers),
    "top\r\nbottom\r\n",
  );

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
  assert.equal(matchesIgnorePattern("src/gen/a.cpp", "src/gen/{a,b}.cpp"), true);
  assert.equal(matchesIgnorePattern("src/gen/c.cpp", "src/gen/{a,b}.cpp"), false);
  assert.deepEqual(parseGitignoreToGlobs("dist/\n*.log\nnode_modules/\n"), ["**/dist/**", "**/*.log"]);
});

test("CONFIG_SCHEMA keeps readConfigSync aligned with nested dirs, ci, and typecheck", () => {
  assert.ok(CONFIG_SCHEMA.nested.dirs.includes("uciWriter"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gai-cfg-schema-"));
  try {
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      [
        "export default {",
        '  kind: "cpp",',
        '  ci: "none",',
        '  typecheck: { enabled: true, cmd: "pnpm typecheck", tsconfig: "tsconfig.app.json" },',
        "  dirs: {",
        '    core: ["src/core"],',
        '    uciWriter: ["src/uci"],',
        "  },",
        '  scope: "changed",',
        "};",
      ].join("\n"),
    );
    const { config } = readConfigSync(dir);
    assert.equal(config.ci, "none");
    assert.equal(config.scope, "changed");
    assert.deepEqual(config.dirs, { core: ["src/core"], uciWriter: ["src/uci"] });
    assert.deepEqual(config.typecheck, {
      enabled: true,
      cmd: "pnpm typecheck",
      tsconfig: "tsconfig.app.json",
    });

    // Nested ci/typecheck/ignores/strict inside another object must not hoist to top-level config
    fs.writeFileSync(
      path.join(dir, "guard.config.mjs"),
      [
        "export default {",
        '  kind: "ui",',
        "  typecheck: false,",
        '  lint: { level: "strict", ignores: ["dist/**"] },',
        '  verify: { cmd: "npm test", ci: "github", strict: true },',
        "};",
      ].join("\n"),
    );
    const second = readConfigSync(dir).config;
    assert.equal(second.ci, undefined);
    assert.equal(second.ignores, undefined);
    assert.equal(second.strict, undefined);
    assert.equal(second.typecheck, false);
    assert.deepEqual(second.lint, { level: "strict" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("quoteWinArg leaves plain paths bare and quotes spaces and cmd.exe metacharacters", () => {
  assert.equal(quoteWinArg("tsconfig.json"), "tsconfig.json");
  assert.equal(quoteWinArg("C:\\My App\\tsconfig.json"), '"C:\\My App\\tsconfig.json"');
  assert.equal(quoteWinArg("C:\\a&b(1)\\tsconfig.json"), '"C:\\a&b(1)\\tsconfig.json"');
  assert.equal(quoteWinArg("a%VAR%b"), '"a"^%"VAR"^%"b"');
  assert.equal(quoteWinArg('say"hi'), '"say""hi"');
  assert.equal(quoteWinArg(""), '""');
});

test("diagnostics canonical helpers normalize findings, integrity rules, and JSON output", () => {
  assert.deepEqual(
    integrityFindingsToRules([
      { kind: "skipped-or-focused-test", severity: "FAIL", file: "test/a.test.js" },
      { severity: "WARN", file: null },
    ]),
    [
      { ruleId: "skipped-or-focused-test", severity: "error", file: "test/a.test.js" },
      { ruleId: "integrity", severity: "warn", file: "" },
    ],
  );

  assert.deepEqual(
    normalizeFinding({ status: "FAIL", label: "config", detail: "bad key", line: 4 }),
    { ruleId: "config", severity: "error", file: "", line: 4, message: "bad key" },
  );

  const payload = JSON.parse(
    formatJsonResult("check", { exitCode: 1, baselined: 2 }, [
      { kind: "lowered-coverage", severity: "FAIL", file: "vitest.config.ts" },
      { ruleId: "no-console", severity: "warn", file: "src/app.ts", message: "avoid" },
    ]),
  );
  assert.equal(payload.command, "check");
  assert.equal(payload.ok, false);
  assert.equal(payload.exitCode, 1);
  assert.deepEqual(payload.summary, { fail: 1, warn: 1, baselined: 2 });
  assert.equal(payload.findings[0].ruleId, "lowered-coverage");
  assert.equal(payload.findings[0].severity, "error");
});

test("runLint returns consistent rules and scope metadata when eslint.config.guardrails.mjs is missing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gai-lint-meta-"));
  try {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "demo", type: "module" }));
    fs.writeFileSync(path.join(dir, "index.js"), "export const x = 1;\n");
    const res = await runLint(dir, { userConfig: { kind: "ui", stack: "web" } });
    assert.equal(res.exitCode, 1);
    assert.match(res.text, /eslint\.config\.guardrails\.mjs missing/);
    assert.ok(Array.isArray(res.rules));
    assert.equal(res.scope, "all");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
