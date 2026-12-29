import test from "node:test";
import assert from "node:assert/strict";
import { patchConfigBooleans, patchConfigLintLevel } from "../src/config.mjs";

test("patchConfigBooleans handles inline comments, ternaries, regexes, nested objects, and strings", () => {
  const src = `export default {
  note: "strict: false",
  template: \`strict: false\`,
  pattern: /}/,
  mode: isProd ? strict : false,
  integrity: {
    strict: false,
  },
  strict /* k */ : /* off */ false,
};
`;
  const patched = patchConfigBooleans(src, { strict: true });
  assert.equal(patched.ok, true);
  assert.deepEqual(patched.changed, ["strict"]);
  assert.ok(patched.text.includes('note: "strict: false",'), patched.text);
  assert.ok(patched.text.includes("template: `strict: false`,"), patched.text);
  assert.ok(patched.text.includes("pattern: /}/,"), patched.text);
  assert.ok(patched.text.includes("mode: isProd ? strict : false,"), patched.text);
  assert.ok(patched.text.includes("integrity: {\n    strict: false,\n  },"), patched.text);
  assert.ok(patched.text.includes("strict /* k */ : /* off */ true,"), patched.text);
});

test("patchConfigBooleans keeps header comment line clean when inserting a missing key", () => {
  const src = `export default { // header\n}\n`;
  const patched = patchConfigBooleans(src, { strict: true });
  assert.equal(patched.ok, true);
  assert.deepEqual(patched.changed, ["strict"]);
  assert.equal(patched.text, `export default { // header\n  strict: true,\n}\n`);
});

test("patchConfigLintLevel ignores comments and nested blocks while handling inline comments", () => {
  const src = `// level: "strict"
export default {
  // lint: { level: "strict" }
  other: {
    lint: {
      level: "strict",
    },
    level: "strict",
  },
  pattern: /}/,
  lint: {
    // level: "strict"
    nested: {
      level: "strict",
    },
    level: /* x */ "recommended",
  },
};
`;
  const patched = patchConfigLintLevel(src, "essential");
  assert.equal(patched.ok, true);
  assert.deepEqual(patched.changed, ["lint.level"]);
  assert.ok(patched.text.includes('// level: "strict"'), patched.text);
  assert.ok(patched.text.includes('// lint: { level: "strict" }'), patched.text);
  assert.ok(patched.text.includes('other: {\n    lint: {\n      level: "strict",\n    },\n    level: "strict",\n  },'), patched.text);
  assert.ok(patched.text.includes('nested: {\n      level: "strict",\n    },'), patched.text);
  assert.ok(patched.text.includes('level: /* x */ "essential",'), patched.text);
});

test("patchConfigLintLevel inserts lint block cleanly after header comment when missing", () => {
  const src = `export default { // header\n}\n`;
  const patched = patchConfigLintLevel(src, "essential");
  assert.equal(patched.ok, true);
  assert.deepEqual(patched.changed, ["lint.level"]);
  assert.equal(patched.text, `export default { // header\n  lint: { level: "essential" },\n}\n`);
});
