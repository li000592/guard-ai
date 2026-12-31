import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detect } from "../src/detect.mjs";
import { runInit } from "../src/init.mjs";
import { findCompileCommandsDir, runCheck, runClangTidyCheck, runDoctor, runLint } from "../src/doctor.mjs";
import { isCppTestPath } from "../src/cpp-scan.mjs";
import { lintCppFile, runDrogonLint } from "../src/drogon-lint.mjs";

function makeTemp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function kinds(findings) {
  return findings.map((f) => `${f.severity}:${f.rule ?? f.kind}`);
}

test("Drogon Phase 1 rules flag FastDbClient sync calls, warn on plain execSqlSync, and keep test sync_wait legal", () => {
  const fast = lintCppFile("controllers/Users.cc", 'auto db = app().getFastDbClient();\ndb->execSqlSync("select 1");\n');
  assert.ok(kinds(fast).includes("FAIL:drogon/no-sync-db-and-orm"), JSON.stringify(fast));

  const chained = lintCppFile("controllers/Users.cc", 'app().getFastDbClient()->execSqlSync("select 1");\n');
  assert.ok(kinds(chained).includes("FAIL:drogon/no-sync-db-and-orm"), JSON.stringify(chained));

  const plain = lintCppFile("controllers/Users.cc", 'app().getDbClient()->execSqlSync("select 1");\n');
  assert.ok(kinds(plain).includes("WARN:drogon/no-sync-db-and-orm"), JSON.stringify(plain));
  assert.equal(plain.some((f) => f.severity === "FAIL"), false);

  const wait = lintCppFile("controllers/Users.cc", "sync_wait(work());\n");
  assert.ok(kinds(wait).includes("FAIL:drogon/no-sync-http-and-redis"), JSON.stringify(wait));

  const testWait = lintCppFile(
    "tests/api_test.cc",
    '#include <drogon/drogon_test.h>\nDROGON_TEST(Api) {\n  sync_wait(api_test());\n  CHECK(true);\n}\n',
  );
  assert.equal(testWait.some((f) => f.rule === "drogon/no-sync-http-and-redis"), false, JSON.stringify(testWait));
});

test("DrogonTest integrity catches empty cases, [&] captures, and coroutine REQUIRE, but allows TEST_CTX helpers", () => {
  const empty = lintCppFile("api_test.cc", "DROGON_TEST(Empty) {\n}\n");
  assert.ok(empty.some((f) => f.message.includes("0 assertions")), JSON.stringify(empty));

  const helper = lintCppFile("api_test.cc", "DROGON_TEST(Helper) {\n  assertValid(TEST_CTX, resp);\n}\n");
  assert.equal(helper.some((f) => f.message.includes("0 assertions")), false, JSON.stringify(helper));

  const refCap = lintCppFile(
    "api_test.cc",
    "DROGON_TEST(Async) {\n  client->sendRequest(req, [&](ReqResult r, const HttpResponsePtr&) { CHECK(r == ReqResult::Ok); });\n}\n",
  );
  assert.ok(refCap.some((f) => f.message.includes("[&]")), JSON.stringify(refCap));

  const valueCap = lintCppFile(
    "api_test.cc",
    "DROGON_TEST(Async) {\n  client->sendRequest(req, [TEST_CTX](ReqResult r, const HttpResponsePtr&) { CHECK(r == ReqResult::Ok); });\n}\n",
  );
  assert.equal(valueCap.some((f) => f.message.includes("[&]")), false, JSON.stringify(valueCap));

  const coroRequire = lintCppFile(
    "api_test.cc",
    "DROGON_TEST(Coro) {\n  REQUIRE(ready);\n  sync_wait([TEST_CTX]() -> Task<> {\n    co_await work();\n    REQUIRE(done);\n  }());\n}\n",
  );
  assert.ok(coroRequire.some((f) => f.message.includes("CO_REQUIRE")), JSON.stringify(coroRequire));

  const coroOk = lintCppFile(
    "api_test.cc",
    "DROGON_TEST(Coro) {\n  REQUIRE(ready);\n  sync_wait([TEST_CTX]() -> Task<> {\n    co_await work();\n    CO_REQUIRE(done);\n  }());\n}\n",
  );
  assert.equal(coroOk.some((f) => f.message.includes("CO_REQUIRE")), false, JSON.stringify(coroOk));

  assert.equal(isCppTestPath("src/Users.cc", "int x;"), false);
  assert.equal(isCppTestPath("src/Users.cc", "#include <drogon/drogon_test.h>\n"), true);
});

test("Drogon corpus regressions keep official assertions, narrow [&] captures, catch nested coroutine REQUIRE, and ignore sync API definitions", () => {
  const staticRequire = lintCppFile(
    "api_test.cc",
    "DROGON_TEST(Static) {\n  STATIC_REQUIRE(true);\n}\n",
  );
  assert.equal(staticRequire.some((f) => f.message.includes("0 assertions")), false, JSON.stringify(staticRequire));

  const compileAssert = lintCppFile(
    "api_test.cc",
    "DROGON_TEST(Compile) {\n  static_assert(true);\n}\n",
  );
  assert.equal(compileAssert.some((f) => f.message.includes("0 assertions")), false, JSON.stringify(compileAssert));

  const successFault = lintCppFile(
    "api_test.cc",
    "DROGON_TEST(Legacy) {\n  if (ok) SUCCESS(); else FAULT(\"no\");\n}\n",
  );
  assert.equal(successFault.some((f) => f.message.includes("0 assertions")), false, JSON.stringify(successFault));

  const empty = lintCppFile("api_test.cc", "DROGON_TEST(Empty) {\n}\n");
  assert.ok(empty.some((f) => f.message.includes("0 assertions")), JSON.stringify(empty));

  const namedRef = lintCppFile(
    "api_test.cc",
    "DROGON_TEST(Named) {\n  auto request = [&client](const std::string&) { return client; };\n  CHECK(true);\n}\n",
  );
  assert.equal(namedRef.some((f) => f.message.includes("[&]")), false, JSON.stringify(namedRef));

  const mixedCap = lintCppFile(
    "api_test.cc",
    "DROGON_TEST(Mixed) {\n  query >> [&count, TEST_CTX](bool, const std::string&) { SUCCESS(); };\n}\n",
  );
  assert.equal(mixedCap.some((f) => f.message.includes("[&]")), false, JSON.stringify(mixedCap));

  const syncCap = lintCppFile(
    "api_test.cc",
    "DROGON_TEST(Sync) {\n  binder.handleRequest(req, [&](const HttpResponsePtr&) { CHECK(true); });\n}\n",
  );
  assert.equal(syncCap.some((f) => f.message.includes("[&]")), false, JSON.stringify(syncCap));

  const asyncCap = lintCppFile(
    "api_test.cc",
    "DROGON_TEST(Async) {\n  client->sendRequest(req, [&](ReqResult r, const HttpResponsePtr&) { CHECK(r == ReqResult::Ok); });\n}\n",
  );
  const asyncHit = asyncCap.find((f) => f.message.includes("[&]"));
  assert.ok(asyncHit, JSON.stringify(asyncCap));
  assert.equal(asyncHit.line, 2, JSON.stringify(asyncHit));

  const nestedCoro = lintCppFile(
    "api_test.cc",
    "DROGON_TEST(Coro) {\n  sync_wait([TEST_CTX]() -> Task<> {\n    co_await work();\n    if (done) {\n      CO_REQUIRE(done);\n      REQUIRE(done);\n    }\n  }());\n}\n",
  );
  const coroHit = nestedCoro.find((f) => f.message.includes("CO_REQUIRE"));
  assert.ok(coroHit, JSON.stringify(nestedCoro));
  assert.equal(coroHit.line, 6, JSON.stringify(coroHit));

  const syncWaitDef = lintCppFile(
    "lib/inc/drogon/utils/coroutine.h",
    "template <typename Await>\nauto sync_wait(Await &&await)\n{\n  return await;\n}\n",
  );
  assert.equal(syncWaitDef.some((f) => f.rule === "drogon/no-sync-http-and-redis"), false, JSON.stringify(syncWaitDef));

  const sqlDef = lintCppFile(
    "orm_lib/inc/drogon/orm/DbClient.h",
    "template <typename... Arguments>\nResult execSqlSync(const std::string &sql, Arguments &&...args) noexcept(false)\n{\n  return Result();\n}\n",
  );
  assert.equal(sqlDef.some((f) => f.rule === "drogon/no-sync-db-and-orm"), false, JSON.stringify(sqlDef));

  const redisDef = lintCppFile(
    "nosql_lib/redis/inc/drogon/nosql/RedisClient.h",
    "template <typename T, typename... Args>\nT execCommandSync(std::function<T(const RedisResult &)> &&processFunc, const std::string &command, Args &&...args)\n{\n  return T();\n}\n",
  );
  assert.equal(redisDef.some((f) => f.rule === "drogon/no-sync-http-and-redis"), false, JSON.stringify(redisDef));

  const nestedCall = lintCppFile(
    "controllers/Cache.cc",
    "auto v = client->execCommandSync<std::decay_t<decltype(f)>>(cmd);\n",
  );
  assert.ok(kinds(nestedCall).includes("WARN:drogon/no-sync-http-and-redis"), JSON.stringify(nestedCall));
});

test("pure Drogon lint skips ESLint and mixed repos run both surfaces", async () => {
  const drogon = makeTemp("ui-g-cpp-lint-");
  fs.writeFileSync(path.join(drogon, "CMakeLists.txt"), "cmake_minimum_required(VERSION 3.20)\nproject(api)\nfind_package(Drogon REQUIRED)\n");
  fs.mkdirSync(path.join(drogon, "controllers"), { recursive: true });
  fs.writeFileSync(path.join(drogon, "controllers", "ok.cc"), "int ok() { return 1; }\n");
  runInit(drogon, { dryRun: false });
  assert.equal(detect(drogon).capabilities.js, false);
  assert.equal(detect(drogon).capabilities.cpp, true);
  const clean = await runLint(drogon);
  assert.equal(clean.exitCode, 0, clean.text);
  assert.ok(clean.text.includes("drogon lint"), clean.text);
  assert.equal(clean.text.includes("eslint.config.guardrails.mjs missing"), false, clean.text);

  fs.writeFileSync(path.join(drogon, "controllers", "ok.cc"), "int ok() { return 1; } // NOLINT\n");
  const dirty = await runLint(drogon);
  assert.equal(dirty.exitCode, 1, dirty.text);
  assert.ok(dirty.text.includes("cpp/no-bare-nolint"), dirty.text);

  const mixed = makeTemp("ui-g-mixed-");
  fs.writeFileSync(path.join(mixed, "CMakeLists.txt"), "find_package(Drogon REQUIRED)\n");
  fs.writeFileSync(path.join(mixed, "package.json"), JSON.stringify({ name: "mixed", dependencies: { react: "19.0.0" } }));
  fs.mkdirSync(path.join(mixed, "src"), { recursive: true });
  fs.writeFileSync(path.join(mixed, "src", "App.tsx"), "export function App() { return null; }\n");
  fs.mkdirSync(path.join(mixed, "controllers"), { recursive: true });
  fs.writeFileSync(path.join(mixed, "controllers", "ok.cc"), "int ok() { return 1; }\n");
  const mixedInfo = detect(mixed);
  assert.equal(mixedInfo.stack.kind, "drogon");
  assert.equal(mixedInfo.capabilities.js, true);
  assert.equal(mixedInfo.capabilities.cpp, true);
  runInit(mixed, { dryRun: false });
  assert.equal(fs.existsSync(path.join(mixed, "eslint.config.guardrails.mjs")), true);
  assert.equal(fs.existsSync(path.join(mixed, ".clang-tidy")), true);

  const lintWalk = runDrogonLint(drogon);
  assert.equal(lintWalk.exitCode, 1, lintWalk.text);
});

test("warn-only drogon lint exits 0 and FastDbClient taint walks parent blocks without crossing functions", async () => {
  const cross = lintCppFile(
    "controllers/Users.cc",
    'void a() {\n  auto db = app().getFastDbClient();\n}\nvoid b() {\n  auto db = app().getDbClient();\n  db->execSqlSync("select 1");\n}\n',
  );
  assert.ok(kinds(cross).includes("WARN:drogon/no-sync-db-and-orm"), JSON.stringify(cross));
  assert.equal(cross.some((f) => f.severity === "FAIL"), false, JSON.stringify(cross));

  const nestedTry = lintCppFile(
    "controllers/Users.cc",
    'void handler() {\n  auto db2 = app().getFastDbClient();\n  try {\n    db2->execSqlSync("SELECT 1");\n  } catch (const drogon::orm::DrogonDbException &e) {\n  }\n}\n',
  );
  assert.ok(kinds(nestedTry).includes("FAIL:drogon/no-sync-db-and-orm"), JSON.stringify(nestedTry));

  const nestedIf = lintCppFile(
    "controllers/Users.cc",
    'void handler() {\n  auto db = app().getFastDbClient();\n  if (db) {\n    db->execSqlSync("SELECT 1");\n  }\n}\n',
  );
  assert.ok(kinds(nestedIf).includes("FAIL:drogon/no-sync-db-and-orm"), JSON.stringify(nestedIf));

  const shadowed = lintCppFile(
    "controllers/Users.cc",
    'void handler() {\n  auto db = app().getFastDbClient();\n  {\n    auto db = app().getDbClient();\n    db->execSqlSync("SELECT 1");\n  }\n}\n',
  );
  assert.ok(kinds(shadowed).includes("WARN:drogon/no-sync-db-and-orm"), JSON.stringify(shadowed));
  assert.equal(shadowed.some((f) => f.severity === "FAIL"), false, JSON.stringify(shadowed));

  const drogon = makeTemp("ui-g-warn-exit-");
  fs.writeFileSync(path.join(drogon, "CMakeLists.txt"), "find_package(Drogon REQUIRED)\n");
  fs.mkdirSync(path.join(drogon, "controllers"), { recursive: true });
  fs.writeFileSync(path.join(drogon, "controllers", "Users.cc"), 'app().getDbClient()->execSqlSync("select 1");\n');
  runInit(drogon, { dryRun: false });
  const lint = await runLint(drogon);
  assert.equal(lint.exitCode, 0, lint.text);
  assert.ok(lint.text.includes("WARN"), lint.text);
  assert.equal(lint.text.includes("0 fail, 1 warn"), true, lint.text);
});

test("pure Drogon and mixed JS+Drogon init stay idempotent across a second run", () => {
  const drogon = makeTemp("ui-g-drogon-idem-");
  fs.writeFileSync(path.join(drogon, "CMakeLists.txt"), "find_package(Drogon REQUIRED)\n");
  fs.mkdirSync(path.join(drogon, "controllers"), { recursive: true });
  fs.writeFileSync(path.join(drogon, "controllers", "ok.cc"), "int ok() { return 1; }\n");
  runInit(drogon, { dryRun: false });
  const first = detect(drogon).capabilities;
  const tidy = path.join(drogon, ".clang-tidy");
  fs.writeFileSync(tidy, fs.readFileSync(tidy, "utf8") + "\n# user-edit\n");
  const second = runInit(drogon, { dryRun: false });
  assert.deepEqual(detect(drogon).capabilities, first);
  assert.equal(second.plan.plans.some((p) => ["create", "overwrite", "merge"].includes(p.action)), false);
  assert.equal(fs.readFileSync(tidy, "utf8").includes("user-edit"), true);

  const mixed = makeTemp("ui-g-mixed-idem-");
  fs.writeFileSync(path.join(mixed, "CMakeLists.txt"), "find_package(Drogon REQUIRED)\n");
  fs.writeFileSync(path.join(mixed, "package.json"), JSON.stringify({ name: "mixed", dependencies: { react: "19.0.0" } }));
  fs.mkdirSync(path.join(mixed, "src"), { recursive: true });
  fs.writeFileSync(path.join(mixed, "src", "App.tsx"), "export function App() { return null; }\n");
  runInit(mixed, { dryRun: false });
  const mixedCaps = detect(mixed).capabilities;
  const mixedSecond = runInit(mixed, { dryRun: false });
  assert.deepEqual(detect(mixed).capabilities, mixedCaps);
  assert.equal(mixedCaps.js, true);
  assert.equal(mixedCaps.cpp, true);
  assert.equal(mixedSecond.plan.plans.some((p) => ["create", "overwrite", "merge"].includes(p.action)), false);
});

test("detects nested Drogon CMakeLists and ignores target/ during detection and lint", () => {
  const dir = makeTemp("ui-g-nested-drogon-");
  fs.mkdirSync(path.join(dir, "services", "drogon-server"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "services", "drogon-server", "CMakeLists.txt"),
    "find_package(Drogon REQUIRED)\n",
  );
  fs.mkdirSync(path.join(dir, "services", "drogon-server", "controllers"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "services", "drogon-server", "controllers", "ok.cc"),
    "int ok() { return 1; }\n",
  );
  fs.mkdirSync(path.join(dir, "target", "generated"), { recursive: true });
  fs.writeFileSync(path.join(dir, "target", "generated", "ignored.cc"), "int bad() { return 1; } // NOLINT\n");

  const info = detect(dir);
  assert.equal(info.stack.kind, "drogon");
  assert.equal(info.capabilities.js, false);
  assert.equal(info.capabilities.cpp, true);

  const lint = runDrogonLint(dir);
  assert.equal(lint.exitCode, 0, lint.text);
  assert.ok(lint.text.includes("1 C++ files"), lint.text);
});

test("pure Drogon doctor and check pass without package.json or UI screenshot while scaffolding C++ feature-map", async () => {
  const dir = makeTemp("ui-g-drogon-check-");
  fs.writeFileSync(path.join(dir, "CMakeLists.txt"), "find_package(Drogon REQUIRED)\n");
  fs.mkdirSync(path.join(dir, "controllers"), { recursive: true });
  fs.writeFileSync(path.join(dir, "controllers", "Health.cc"), "int health() { return 200; }\n");
  runInit(dir, { dryRun: false });

  const doc = runDoctor(dir);
  assert.equal(doc.fail, 0, doc.text);
  assert.ok(doc.text.includes("kind=cpp"), doc.text);
  assert.ok(doc.text.includes("PASS  clang-tidy config"), doc.text);
  assert.ok(doc.text.includes("PASS  clang-format config"), doc.text);
  assert.ok(doc.text.includes("PASS  Drogon C++ rules"), doc.text);
  assert.ok(!doc.text.includes("guard-ai dependency"), doc.text);
  assert.ok(doc.text.includes("WARN  docs/feature-map.md"), doc.text);

  const check = await runCheck(dir);
  assert.equal(check.exitCode, 0, check.text);
  assert.ok(check.text.includes("drogon lint"), check.text);
  assert.ok(check.text.includes("integrity"), check.text);
  assert.ok(check.text.includes("clang-tidy"), check.text);
  assert.ok(check.text.includes("PASS  doc path refs"), check.text);
  assert.ok(check.text.includes("WARN  docs/feature-map.md"), check.text);
  assert.ok(!check.text.includes("verification evidence"), check.text);
});

test("runClangTidyCheck finds nested compile_commands.json, skips cleanly when missing, and reports errors", () => {
  const dir = makeTemp("ui-g-tidy-");
  spawnSync("git", ["init"], { cwd: dir });
  spawnSync("git", ["config", "user.email", "dev@example.com"], { cwd: dir });
  spawnSync("git", ["config", "user.name", "dev"], { cwd: dir });
  const srcDir = path.join(dir, "services", "api", "src");
  const buildDir = path.join(dir, "services", "api", "build");
  fs.mkdirSync(srcDir, { recursive: true });
  const srcFile = path.join(srcDir, "main.cpp");
  fs.writeFileSync(srcFile, "int main() { return 0; }\n");

  const missingDb = runClangTidyCheck(dir);
  assert.equal(missingDb.status, "WARN");
  assert.equal(missingDb.exitCode, 0);

  fs.mkdirSync(buildDir, { recursive: true });
  fs.writeFileSync(
    path.join(buildDir, "compile_commands.json"),
    JSON.stringify([{ directory: buildDir, file: srcFile, command: `c++ -c ${srcFile}` }]),
  );
  assert.equal(findCompileCommandsDir(dir), buildDir);

  const missingBin = runClangTidyCheck(dir, { clangTidyBin: "/nonexistent/clang-tidy" });
  assert.equal(missingBin.status, "WARN");
  assert.equal(missingBin.exitCode, 0);

  let mockBin;
  if (process.platform === "win32") {
    const mockScript = path.join(dir, "mock-clang-tidy.mjs");
    fs.writeFileSync(
      mockScript,
      `if (process.argv.includes("--version")) { console.log("mock clang-tidy 18.0"); process.exit(0); }
if (process.env.MOCK_MODE === "fail") {
  console.log(${JSON.stringify(`${srcFile}:1:1: error: use after move [bugprone-use-after-move]`)});
  process.exit(1);
}
process.exit(0);
`,
    );
    mockBin = path.join(dir, "mock-clang-tidy.cmd");
    fs.writeFileSync(mockBin, `@node "${mockScript}" %*\r\n`);
  } else {
    mockBin = path.join(dir, "mock-clang-tidy.sh");
    fs.writeFileSync(
      mockBin,
      `#!/bin/sh
if [ "$1" = "--version" ]; then echo "mock clang-tidy 18.0"; exit 0; fi
if [ "$MOCK_MODE" = "fail" ]; then
  echo "${srcFile}:1:1: error: use after move [bugprone-use-after-move]"
  exit 1
fi
exit 0
`,
    );
    fs.chmodSync(mockBin, 0o755);
  }

  const prevMode = process.env.MOCK_MODE;
  try {
    process.env.MOCK_MODE = "fail";
    const failRes = runClangTidyCheck(dir, { clangTidyBin: mockBin });
    assert.equal(failRes.status, "FAIL", failRes.text);
    assert.equal(failRes.exitCode, 1, failRes.text);
    assert.ok(failRes.findings.some((f) => f.ruleId === "clang-tidy/bugprone-use-after-move"), JSON.stringify(failRes.findings));

    process.env.MOCK_MODE = "pass";
    const passRes = runClangTidyCheck(dir, { clangTidyBin: mockBin });
    assert.equal(passRes.status, "PASS", passRes.text);
    assert.equal(passRes.exitCode, 0, passRes.text);
  } finally {
    if (prevMode === undefined) delete process.env.MOCK_MODE;
    else process.env.MOCK_MODE = prevMode;
  }
});

test("Drogon runtime safety rules catch sleep, shell exec, detach, future waits, and stdout logging without false positives", () => {
  const sleepBad = lintCppFile(
    "controllers/Job.cc",
    "void run() {\n  std::this_thread::sleep_for(std::chrono::seconds(1));\n  ::sleep(2);\n}\n",
  );
  assert.equal(sleepBad.filter((f) => f.rule === "drogon/no-blocking-sleep").length, 2, JSON.stringify(sleepBad));

  const sleepOk = lintCppFile(
    "controllers/Job.cc",
    "void run(Worker *w) { w->sleep(1); }\nvoid main_unused() {}\n",
  );
  assert.equal(sleepOk.some((f) => f.rule === "drogon/no-blocking-sleep"), false, JSON.stringify(sleepOk));

  const shellBad = lintCppFile(
    "controllers/Cmd.cc",
    'void run() {\n  std::system("ls");\n  popen("uname", "r");\n}\n',
  );
  assert.equal(shellBad.filter((f) => f.rule === "cpp/no-shell-exec").length, 2, JSON.stringify(shellBad));

  const shellOk = lintCppFile(
    "controllers/Cmd.cc",
    "void run(Audio *a) { a->system(); }\nint system(const char *cmd);\n",
  );
  assert.equal(shellOk.some((f) => f.rule === "cpp/no-shell-exec"), false, JSON.stringify(shellOk));

  const detachBad = lintCppFile(
    "controllers/Bg.cc",
    "#include <thread>\nvoid run() { std::thread t([]{}); t.detach(); }\n",
  );
  assert.ok(kinds(detachBad).includes("FAIL:cpp/no-detached-thread"), JSON.stringify(detachBad));

  const detachOk = lintCppFile(
    "controllers/Bg.cc",
    "void run(Session *s) { s->detach(); }\n",
  );
  assert.equal(detachOk.some((f) => f.rule === "cpp/no-detached-thread"), false, JSON.stringify(detachOk));

  const futureBad = lintCppFile(
    "controllers/Db.cc",
    'void run() {\n  auto f = db->execSqlAsyncFuture("select 1");\n  f.get();\n  auto g = std::async([]{ return 1; });\n  g.wait();\n  db->execSqlAsyncFuture("select 2").wait_for(std::chrono::seconds(1));\n}\n',
  );
  assert.equal(futureBad.filter((f) => f.rule === "drogon/no-sync-future-wait").length, 2, JSON.stringify(futureBad));
  assert.ok(kinds(futureBad).includes("FAIL:drogon/no-sync-db-and-orm"), JSON.stringify(futureBad));

  const smartPtrOk = lintCppFile(
    "controllers/Db.cc",
    "void run() { auto ptr = std::make_unique<int>(1); auto *raw = ptr.get(); }\n",
  );
  assert.equal(smartPtrOk.some((f) => f.rule === "drogon/no-sync-future-wait"), false, JSON.stringify(smartPtrOk));

  const coutWarn = lintCppFile(
    "controllers/Db.cc",
    'void run() { std::cout << "hi" << std::endl; }\n',
  );
  assert.ok(kinds(coutWarn).includes("WARN:drogon/no-stdout-logging"), JSON.stringify(coutWarn));
  assert.equal(coutWarn.some((f) => f.severity === "FAIL"), false, JSON.stringify(coutWarn));

  const mainOk = lintCppFile(
    "src/main.cc",
    '#include <iostream>\nint main() { std::cout << "boot"; std::this_thread::sleep_for(std::chrono::milliseconds(1)); }\n',
  );
  assert.equal(mainOk.some((f) => f.rule === "drogon/no-stdout-logging"), false, JSON.stringify(mainOk));
  assert.equal(mainOk.some((f) => f.rule === "drogon/no-blocking-sleep"), false, JSON.stringify(mainOk));
});
