import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runIntegrity } from "../src/integrity.mjs";
import { scanCpp, scanCppNolint, scopeStartingAt } from "../src/cpp-scan.mjs";
import { lintCppFile } from "../src/drogon-lint.mjs";

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function gitRepo(prefix) {
  const dir = makeTemp(prefix);
  spawnSync("git", ["init"], { cwd: dir });
  spawnSync("git", ["config", "user.email", "dev@example.com"], { cwd: dir });
  spawnSync("git", ["config", "user.name", "dev"], { cwd: dir });
  return dir;
}

test("C++ lexer keeps digit separators, char literals, raw strings, and #if 0/#else in sync", () => {
  const numbered = scanCpp("int n = 1'000'000;\nint h = 0xFF'FF;\nauto q = '\"';\n");
  assert.equal(numbered.stripped.includes("1'000'000"), true);
  assert.equal(numbered.stripped.includes("'\"'"), false);

  const raw = scanCpp('auto s = u8R"x(// NOLINT and execSqlSync() )x";\nint y = 1;\n');
  assert.equal(raw.stripped.includes("NOLINT"), false);
  assert.equal(raw.stripped.includes("execSqlSync"), false);
  assert.equal(raw.stripped.includes("int y = 1;"), true);

  const continued = scanCpp("// hidden \\\nexecSqlSync();\nint z = 1;\n");
  assert.equal(continued.stripped.includes("execSqlSync"), false);
  assert.equal(continued.stripped.includes("int z = 1;"), true);

  const pp = scanCpp("#if 0\nexecSqlSync();\n#ifdef FOO\nint a;\n#endif\n#else\nint live = 1;\n#endif\n");
  assert.equal(pp.stripped.includes("execSqlSync"), false);
  assert.equal(pp.stripped.includes("int live = 1;"), true);
});

test("lexer treats u8 quote-char and case quote-char as char literals, not digit separators", () => {
  const u8 = scanCpp(`auto a = u8'"';\nint after = 1; // NOLINT\n`);
  assert.equal(u8.stripped.includes("int after = 1;"), true);
  assert.equal(u8.comments.some((c) => c.text.includes("NOLINT")), true);

  const sw = scanCpp(`switch (x) { case'"': after = 1; } // NOLINT\n`);
  assert.equal(sw.stripped.includes("after = 1;"), true);
  assert.equal(sw.comments.some((c) => c.text.includes("NOLINT")), true);

  const crlf = scanCpp("// hidden \\\r\nexecSqlSync();\r\nint z = 1;\r\n");
  assert.equal(crlf.stripped.includes("execSqlSync"), false);
  assert.equal(crlf.stripped.includes("int z = 1;"), true);
});

test("scanCppNolint rejects bare NOLINT and unmatched pairs, and ignores raw strings", () => {
  assert.equal(scanCppNolint("int x; // NOLINT\n").some((f) => f.kind === "cpp/no-bare-nolint"), true);
  assert.equal(scanCppNolint("int x; // NOLINT(bugprone-use-after-move)\n").length, 0);
  assert.equal(scanCppNolint('auto s = R"(// NOLINT)";\n').length, 0);
  assert.equal(scanCppNolint("// NOLINTBEGIN(bugprone-use-after-move)\nint x;\n").some((f) => f.kind === "cpp/nolint-pair-integrity"), true);
  assert.equal(
    scanCppNolint("// NOLINTBEGIN(bugprone-use-after-move)\nint x;\n// NOLINTEND\n").some((f) =>
      f.message.includes("requires NOLINTEND(check-name)"),
    ),
    true,
  );
  assert.equal(
    scanCppNolint("// NOLINTBEGIN(bugprone-use-after-move)\nint x;\n// NOLINTEND(bugprone-use-after-move)\n").length,
    0,
  );
});

test("scanCppNolint rejects prefix wildcards and pairs comma-separated check lists", () => {
  assert.equal(scanCppNolint("int x; // NOLINT(bugprone-*)\n").some((f) => f.message.includes("wildcard")), true);
  assert.equal(scanCppNolint("int x; // NOLINT(misc-*, performance-*)\n").some((f) => f.message.includes("wildcard")), true);
  assert.equal(scanCppNolint("int x; // NOLINT(check-a, check-b)\n").length, 0);
  assert.equal(scanCppNolint("int x; /* NOLINT(check-a) */\n").length, 0);
  assert.equal(scanCppNolint("int x; // NOLINT(check-a) -- reason\n").length, 0);
  assert.equal(
    scanCppNolint("// NOLINTBEGIN(check-a, check-b)\nint x;\n// NOLINTEND(check-a, check-b)\n").length,
    0,
  );
  assert.equal(
    scanCppNolint("// NOLINTBEGIN(check-a, check-b)\nint x;\n// NOLINTEND(check-a,check-b)\n").length,
    0,
  );
});

test("integrity survives a deleted C++ file diff and fails when NOLINTEND is removed", () => {
  const deleted = gitRepo("ui-g-cpp-del-");
  fs.writeFileSync(path.join(deleted, "gone.cpp"), "int x = 1;\n");
  spawnSync("git", ["add", "gone.cpp"], { cwd: deleted });
  spawnSync("git", ["commit", "-m", "init"], { cwd: deleted });
  fs.unlinkSync(path.join(deleted, "gone.cpp"));
  const gone = runIntegrity(deleted);
  assert.equal(gone.exitCode, 0, gone.text);

  const pair = gitRepo("ui-g-cpp-end-");
  fs.writeFileSync(
    path.join(pair, "svc.cpp"),
    "// NOLINTBEGIN(bugprone-use-after-move)\nint x = 1;\n// NOLINTEND(bugprone-use-after-move)\n",
  );
  spawnSync("git", ["add", "svc.cpp"], { cwd: pair });
  spawnSync("git", ["commit", "-m", "init"], { cwd: pair });
  fs.writeFileSync(path.join(pair, "svc.cpp"), "// NOLINTBEGIN(bugprone-use-after-move)\nint x = 1;\n");
  const unpaired = runIntegrity(pair);
  assert.equal(unpaired.exitCode, 1, unpaired.text);
  assert.ok(unpaired.text.includes("no matching NOLINTEND"), unpaired.text);
});

test("scanCpp line index matches naive counts, reuses one scan for NOLINT, and locates brace scopes", () => {
  const src = "int a = 1;\n/* block\ncomment */\nint b = 2; // NOLINT(bugprone-use-after-move)\nvoid f() {\n  if (a) {\n    b += 1;\n  }\n}\n";
  const scanned = scanCpp(src);
  const naive = (index) => {
    let line = 1;
    for (let i = 0; i < index; i += 1) if (src[i] === "\n") line += 1;
    return line;
  };
  for (const comment of scanned.comments) assert.equal(comment.line, naive(comment.start));
  for (const brace of scanned.braces) assert.equal(brace.line, naive(brace.index));
  assert.equal(scanned.lineOf(src.indexOf("int b")), 4);
  assert.equal(scanCppNolint(scanned).length, 0);
  assert.equal(scanCppNolint(src).length, 0);

  const fnBrace = scanned.stripped.indexOf("{");
  const scope = scopeStartingAt(scanned.scopes, fnBrace);
  assert.ok(scope);
  assert.equal(scanned.stripped[scope.start], "{");
  assert.equal(scanned.stripped[scope.end], "}");

  const big = Array.from({ length: 2500 }, (_, i) => `void f${i}() {\n  int x = ${i};\n  if (x) { x += 1; }\n} // c${i}\n`).join("");
  const t0 = Date.now();
  const findings = lintCppFile("controllers/Big.cc", big);
  const elapsed = Date.now() - t0;
  assert.equal(findings.length, 0, JSON.stringify(findings));
  assert.ok(elapsed < 250, `large lexical lint took ${elapsed}ms`);
});
