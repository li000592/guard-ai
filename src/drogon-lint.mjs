import fs from "node:fs";
import path from "node:path";
import {
  enclosingScope,
  isCppPath,
  isCppTestPath,
  isIdentChar,
  isIgnoredCppPath,
  pathUnderDirs,
  resolveCppDirs,
  scanCpp,
  scanCppNolint,
  scopeStartingAt,
} from "./cpp-scan.mjs";
import { readConfigSync } from "./config.mjs";
import { detectMultiProduct } from "./detect.mjs";

const ASSERT_RE =
  /\b(?:CHECK|REQUIRE|CO_REQUIRE|MANDATE|STATIC_REQUIRE|STATIC_CHECK|SUCCESS|FAULT)(?:_THROWS_AS|_THROWS|_NOTHROW)?\s*\(|\bstatic_assert\s*\(/;
const REQUIRE_RE = /\bREQUIRE(?:_THROWS_AS|_THROWS|_NOTHROW)?\s*\(/g;
const FAST_DB_RE = /\bgetFastDbClient\s*\(/;
const FAST_REDIS_RE = /\bgetFastRedisClient\s*\(/;
const SYNC_NAME_RE = /\b(execSqlSync|execCommandSync|sync_wait)\b/g;
const ASYNC_FUTURE_GET_RE = /\bexecSqlAsyncFuture\s*\([\s\S]*?\)\s*\.\s*(?:get|wait|wait_for|wait_until)\s*\(/g;
const NEW_TRANSACTION_RE = /\bnewTransaction\s*\(/g;
const SLEEP_NAME_RE = /\b(sleep_for|sleep_until|sleep|usleep|nanosleep)\b/g;
const SHELL_NAME_RE = /\b(system|popen|_popen)\b/g;
const THREAD_HINT_RE = /#\s*include\s*<thread>|\bstd::thread\b/;
const DETACH_RE = /(?:\.|->)\s*detach\s*\(\s*\)/g;
const FUTURE_METHOD_RE = /\b(get|wait|wait_for|wait_until)\s*\(/g;
const FUTURE_RHS_RE = /\b(?:execSqlAsyncFuture|std::async)\s*\(/;
const STDOUT_LOG_RE = /\bstd::(?:cout|cerr)\s*<</g;
const TEST_CTX_ARG_RE = /\b[A-Za-z_]\w*\s*\([^;]*\bTEST_CTX\b/;
const TEST_CTX_OR_ASSERT_RE = new RegExp(`\\bTEST_CTX\\b|${ASSERT_RE.source}`);
const GTEST_ASSERT_RE =
  /\b(?:EXPECT|ASSERT)_[A-Z0-9_]+\s*\(|\b(?:FAIL|SUCCEED|ADD_FAILURE)\s*\(|\bstatic_assert\s*\(/;
const GTEST_MACROS = ["TEST", "TEST_F", "TEST_P", "TYPED_TEST", "TYPED_TEST_P"];
const GTEST_INCLUDE_RE = /#\s*include\s*[<"]gtest\/gtest\.h[>"]/;
const DROGON_TEST_INCLUDE_RE = /#\s*include\s*[<"]drogon\/drogon_test\.h[>"]/;
const DROGON_INCLUDE_RE = /#\s*include\s*[<"]drogon\/[^>"]+[>"]/;
const GTEST_MACRO_RE = /\b(?:TEST|TEST_F|TEST_P|TYPED_TEST|TYPED_TEST_P)\s*\(/;
const CALL_RE = /\b([A-Za-z_]\w*)\s*\(/g;
const INCLUDE_RE = /#\s*include\s*[<"]([^>"]+)[>"]/g;
const PRODUCT_MACRO_RE = /\b(?:PRODUCT_|BOARD_|SKU_|HW_REV_)/;
const HTTP_CONTROLLER_RE = /\bHttpController\s*<([^>]+)>/g;
const CALL_SKIP = new Set([
  "if",
  "for",
  "while",
  "switch",
  "return",
  "sizeof",
  "alignof",
  "decltype",
  "static_cast",
  "dynamic_cast",
  "reinterpret_cast",
  "const_cast",
  "TEST",
  "TEST_F",
  "TEST_P",
  "TYPED_TEST",
  "TYPED_TEST_P",
]);
const ASYNC_CALLEES = new Set([
  "sendRequest",
  "execSqlAsync",
  "execCommandAsync",
  "async_run",
  "async_func",
  "queueInLoop",
  "runInLoop",
  "runAfter",
]);
const CALL_PREFIX = new Set(["return", "co_return", "co_await", "co_yield"]);
const CONTROL_KEYWORDS = new Set(["if", "for", "while", "switch", "catch"]);

function walkCppFiles(root, ignores = []) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const abs = path.join(cur, ent.name);
      const rel = path.relative(root, abs).split(path.sep).join("/");
      if (ent.isDirectory()) {
        if (!isIgnoredCppPath(rel + "/", ignores)) stack.push(abs);
        continue;
      }
      if (isCppPath(rel) && !isIgnoredCppPath(rel, ignores)) out.push({ abs, rel });
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

function isMainFile(rel) {
  return /(?:^|\/)main\.(?:cc|cpp|cxx)$/i.test(rel);
}

function push(findings, severity, rule, file, line, message) {
  findings.push({ severity, rule, file, line, message: `${file}:${line}: ${message}` });
}

function receiverName(stripped, index) {
  const window = stripped.slice(Math.max(0, index - 80), index);
  const match = window.match(/\b([A-Za-z_]\w*)\s*(?:->|\.)\s*$/);
  return match ? match[1] : null;
}

function rhsIsFast(rhs, getterRe) {
  if (String(getterRe).includes("Redis")) return /\bgetFastRedisClient\s*\(/.test(rhs);
  return /\bgetFastDbClient\s*\(/.test(rhs);
}

function lastLocalAssignment(stripped, scope, name, beforeIndex) {
  const from = scope.parent ? scope.start + 1 : 0;
  const to = Math.min(beforeIndex, scope.parent ? scope.end : stripped.length);
  let depth = 0;
  let last = null;
  for (let i = from; i < to; i += 1) {
    const c = stripped[i];
    if (c === "{") {
      depth += 1;
      continue;
    }
    if (c === "}") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth !== 0) continue;
    if (stripped.slice(i, i + name.length) !== name) continue;
    if (isIdentChar(stripped[i - 1]) || isIdentChar(stripped[i + name.length])) continue;
    let j = i + name.length;
    while (j < to && (stripped[j] === " " || stripped[j] === "\t" || stripped[j] === "\n" || stripped[j] === "\r")) j += 1;
    if (stripped[j] !== "=" || stripped[j + 1] === "=") continue;
    let k = j + 1;
    let rhsDepth = 0;
    while (k < to) {
      if (stripped[k] === "{") rhsDepth += 1;
      else if (stripped[k] === "}") rhsDepth -= 1;
      else if (stripped[k] === ";" && rhsDepth === 0) break;
      k += 1;
    }
    last = { index: i, rhs: stripped.slice(j + 1, k) };
    i = k;
  }
  return last;
}

function nameIsFast(stripped, scopes, index, name, getterRe) {
  let scope = enclosingScope(scopes, index);
  while (scope) {
    const assigned = lastLocalAssignment(stripped, scope, name, index);
    if (assigned) return rhsIsFast(assigned.rhs, getterRe);
    scope = scope.parent;
  }
  return false;
}

function callUsesFast(stripped, scopes, index, getterRe) {
  const before = stripped.slice(Math.max(0, index - 80), index);
  const chained = String(getterRe).includes("Redis")
    ? /\bgetFastRedisClient\s*\([^;]*\)\s*(?:->|\.)\s*$/
    : /\bgetFastDbClient\s*\([^;]*\)\s*(?:->|\.)\s*$/;
  if (chained.test(before)) return true;
  const name = receiverName(stripped, index);
  return Boolean(name) && nameIsFast(stripped, scopes, index, name, getterRe);
}

function skipWs(text, index) {
  let i = index;
  while (i < text.length && (text[i] === " " || text[i] === "\t" || text[i] === "\n" || text[i] === "\r")) i += 1;
  return i;
}

function skipWsBack(text, index) {
  let i = index;
  while (i >= 0 && (text[i] === " " || text[i] === "\t" || text[i] === "\n" || text[i] === "\r")) i -= 1;
  return i;
}

function skipBalancedAngles(text, pos) {
  let i = skipWs(text, pos);
  if (text[i] !== "<") return i;
  let depth = 0;
  for (; i < text.length; i += 1) {
    const c = text[i];
    if (c === "<") depth += 1;
    else if (c === ">") {
      depth -= 1;
      if (depth === 0) return i + 1;
    } else if (c === ";" || c === "{" || c === "}") {
      return -1;
    }
  }
  return -1;
}

function findMatchingParen(text, openParenPos) {
  let depth = 0;
  for (let i = openParenPos; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function skipDeclSuffix(text, index) {
  let i = skipWs(text, index);
  while (i < text.length) {
    if (text.startsWith("const", i) && !isIdentChar(text[i + 5])) {
      i = skipWs(text, i + 5);
      continue;
    }
    if (text.startsWith("volatile", i) && !isIdentChar(text[i + 8])) {
      i = skipWs(text, i + 8);
      continue;
    }
    if (text.startsWith("override", i) && !isIdentChar(text[i + 8])) {
      i = skipWs(text, i + 8);
      continue;
    }
    if (text.startsWith("final", i) && !isIdentChar(text[i + 5])) {
      i = skipWs(text, i + 5);
      continue;
    }
    if (text[i] === "&") {
      i += 1;
      if (text[i] === "&") i += 1;
      i = skipWs(text, i);
      continue;
    }
    if (
      (text.startsWith("noexcept", i) && !isIdentChar(text[i + 8])) ||
      text.startsWith("->", i)
    ) {
      const next = skipNoexceptAndTrailingReturn(text, i, true);
      if (next < 0) return i;
      if (text.startsWith("->", skipWs(text, i)) || text[next] === "{" || text[next] === ";") return next;
      i = next;
      continue;
    }
    break;
  }
  return i;
}

function prevToken(text, index) {
  const i = skipWsBack(text, index - 1);
  if (i < 0) return { token: "", start: -1 };
  if (i > 0 && text[i] === ">" && text[i - 1] === "-") return { token: "->", start: i - 1 };
  if (i > 0 && text[i] === ":" && text[i - 1] === ":") return { token: "::", start: i - 1 };
  if (isIdentChar(text[i])) {
    let j = i;
    while (j >= 0 && isIdentChar(text[j])) j -= 1;
    return { token: text.slice(j + 1, i + 1), start: j + 1 };
  }
  return { token: text[i], start: i };
}

function isSyncCallSite(stripped, nameIndex, openParen) {
  const close = findMatchingParen(stripped, openParen);
  if (close < 0) return false;
  const after = skipDeclSuffix(stripped, close + 1);
  if (stripped[after] === "{") return false;

  let prev = prevToken(stripped, nameIndex);
  if (prev.token === "::") prev = prevToken(stripped, prev.start);
  if (prev.token === "." || prev.token === "->") return true;
  if (CALL_PREFIX.has(prev.token)) return true;
  if (!prev.token) return true;
  if ("=,;{}()[]?:!".includes(prev.token)) return true;
  return false;
}

function eachSyncCall(stripped, onCall) {
  SYNC_NAME_RE.lastIndex = 0;
  let match;
  while ((match = SYNC_NAME_RE.exec(stripped))) {
    const name = match[1];
    const afterAngles = skipBalancedAngles(stripped, match.index + name.length);
    if (afterAngles < 0) continue;
    const open = skipWs(stripped, afterAngles);
    if (stripped[open] !== "(") continue;
    if (!isSyncCallSite(stripped, match.index, open)) continue;
    onCall(name, match.index);
  }
}

function scanSyncApis(rel, source, scanned, findings, checkStdoutLogging = true) {
  const { stripped, scopes, lineOf } = scanned;
  const testFile = isCppTestPath(rel, source);
  const mainFile = isMainFile(rel);

  const scanCalls = (re, onMatch) => {
    re.lastIndex = 0;
    let match;
    const hay = stripped;
    while ((match = re.exec(hay))) onMatch(match.index, match[0]);
  };

  eachSyncCall(stripped, (name, index) => {
    const line = lineOf(index);
    if (name === "execSqlSync") {
      if (callUsesFast(stripped, scopes, index, FAST_DB_RE)) {
        if (!testFile) {
          push(findings, "FAIL", "drogon/no-sync-db-and-orm", rel, line, "sync SQL on FastDbClient deadlocks the IO loop; use execSqlCoro or async callbacks");
        }
        return;
      }
      if (!testFile && !mainFile) {
        push(findings, "WARN", "drogon/no-sync-db-and-orm", rel, line, "execSqlSync is blocking; prefer execSqlCoro / async APIs unless this is a dedicated worker");
      }
      return;
    }
    if (name === "execCommandSync") {
      if (callUsesFast(stripped, scopes, index, FAST_REDIS_RE)) {
        if (!testFile) {
          push(findings, "FAIL", "drogon/no-sync-http-and-redis", rel, line, "execCommandSync on FastRedisClient deadlocks the IO loop");
        }
        return;
      }
      if (!testFile && !mainFile) {
        push(findings, "WARN", "drogon/no-sync-http-and-redis", rel, line, "execCommandSync is blocking; prefer execCommandAsync / execCommandCoro");
      }
      return;
    }
    if (name === "sync_wait" && !testFile) {
      push(findings, "FAIL", "drogon/no-sync-http-and-redis", rel, line, "drogon::sync_wait blocks the current thread; tests may use it, handlers must co_await");
    }
  });

  scanCalls(ASYNC_FUTURE_GET_RE, (index) => {
    if (testFile) return;
    push(findings, "FAIL", "drogon/no-sync-db-and-orm", rel, lineOf(index), "execSqlAsyncFuture(...).get() blocks the event loop");
  });

  scanCalls(NEW_TRANSACTION_RE, (index) => {
    if (testFile) return;
    if (callUsesFast(stripped, scopes, index, FAST_DB_RE)) {
      push(findings, "FAIL", "drogon/no-sync-db-and-orm", rel, lineOf(index), "sync newTransaction on FastDbClient can deadlock; use the async/coro transaction API");
    }
  });

  if (!testFile) {
    scanDrogonRuntimeSafety(rel, stripped, scopes, lineOf, mainFile, findings, checkStdoutLogging);
  }
}

function isNonMemberCallSite(stripped, nameIndex, openParen, allowAnyNamespace = false) {
  const close = findMatchingParen(stripped, openParen);
  if (close < 0) return false;
  const after = skipDeclSuffix(stripped, close + 1);
  if (stripped[after] === "{") return false;

  const prev = prevToken(stripped, nameIndex);
  if (prev.token === "." || prev.token === "->") return false;
  if (prev.token === "::") {
    if (allowAnyNamespace) return true;
    const owner = prevToken(stripped, prev.start);
    if (!owner.token || owner.token === "std" || CALL_PREFIX.has(owner.token) || "=,;{}()[]?:!".includes(owner.token)) {
      return true;
    }
    return false;
  }
  if (CALL_PREFIX.has(prev.token)) return true;
  if (!prev.token) return true;
  return "=,;{}()[]?:!".includes(prev.token);
}

function hasFutureDeclInScope(stripped, scope, name, beforeIndex) {
  const from = scope.parent ? scope.start + 1 : 0;
  const to = Math.min(beforeIndex, scope.parent ? scope.end : stripped.length);
  const re = new RegExp(`\\bstd::(?:shared_)?future\\s*<[^;{}]*>\\s*${name}\\b`);
  let depth = 0;
  let chunkStart = from;
  for (let i = from; i <= to; i += 1) {
    const c = i < to ? stripped[i] : "{";
    if (c === "{" || c === "}") {
      if (depth === 0 && i > chunkStart) {
        if (re.test(stripped.slice(chunkStart, i))) return true;
      }
      if (c === "{") depth += 1;
      else depth = Math.max(0, depth - 1);
      if (depth === 0) chunkStart = i + 1;
    }
  }
  return false;
}

function nameIsFuture(stripped, scopes, index, name) {
  let scope = enclosingScope(scopes, index);
  while (scope) {
    const assigned = lastLocalAssignment(stripped, scope, name, index);
    if (assigned) {
      if (FUTURE_RHS_RE.test(assigned.rhs)) return true;
      if (hasFutureDeclInScope(stripped, scope, name, assigned.index + name.length)) {
        const before = stripped.slice(Math.max(0, assigned.index - 64), assigned.index);
        if (/\bfuture\s*<[^>]*>\s*$/.test(before)) return true;
      }
      return false;
    }
    if (hasFutureDeclInScope(stripped, scope, name, index)) return true;
    scope = scope.parent;
  }
  return false;
}

function scanDrogonRuntimeSafety(rel, stripped, scopes, lineOf, mainFile, findings, checkStdoutLogging = true) {
  if (!mainFile) {
    SLEEP_NAME_RE.lastIndex = 0;
    let match;
    while ((match = SLEEP_NAME_RE.exec(stripped))) {
      const name = match[1];
      const open = skipWs(stripped, match.index + name.length);
      if (stripped[open] !== "(") continue;
      const allowNs = name === "sleep_for" || name === "sleep_until";
      if (!isNonMemberCallSite(stripped, match.index, open, allowNs)) continue;
      push(
        findings,
        "FAIL",
        "drogon/no-blocking-sleep",
        rel,
        lineOf(match.index),
        `${name}() blocks the Drogon event loop; use loop->runAfter() or async timers instead`,
      );
    }
  }

  SHELL_NAME_RE.lastIndex = 0;
  let shellMatch;
  while ((shellMatch = SHELL_NAME_RE.exec(stripped))) {
    const name = shellMatch[1];
    const open = skipWs(stripped, shellMatch.index + name.length);
    if (stripped[open] !== "(") continue;
    if (!isNonMemberCallSite(stripped, shellMatch.index, open, false)) continue;
    push(
      findings,
      "FAIL",
      "cpp/no-shell-exec",
      rel,
      lineOf(shellMatch.index),
      `${name}() spawns a shell command and risks injection/blocking; use execve/posix_spawn with explicit argv`,
    );
  }

  if (THREAD_HINT_RE.test(stripped)) {
    DETACH_RE.lastIndex = 0;
    let detachMatch;
    while ((detachMatch = DETACH_RE.exec(stripped))) {
      push(
        findings,
        "FAIL",
        "cpp/no-detached-thread",
        rel,
        lineOf(detachMatch.index),
        "std::thread::detach() drops lifetime ownership; use std::jthread or join before shutdown",
      );
    }
  }

  if (!mainFile) {
    FUTURE_METHOD_RE.lastIndex = 0;
    let futMatch;
    while ((futMatch = FUTURE_METHOD_RE.exec(stripped))) {
      const name = receiverName(stripped, futMatch.index);
      if (!name) continue;
      if (!nameIsFuture(stripped, scopes, futMatch.index, name)) continue;
      push(
        findings,
        "FAIL",
        "drogon/no-sync-future-wait",
        rel,
        lineOf(futMatch.index),
        `${name}.${futMatch[1]}() blocks the event loop thread; use co_await or async callbacks`,
      );
    }

    if (checkStdoutLogging) {
      STDOUT_LOG_RE.lastIndex = 0;
      let logMatch;
      while ((logMatch = STDOUT_LOG_RE.exec(stripped))) {
        push(
          findings,
          "WARN",
          "drogon/no-stdout-logging",
          rel,
          lineOf(logMatch.index),
          "prefer Drogon/Trantor LOG_INFO / LOG_WARN / LOG_ERROR over std::cout / std::cerr",
        );
      }
    }
  }
}

function extractMacroBlocks(source, scanned, macro) {
  const { stripped, scopes } = scanned;
  const blocks = [];
  const re = new RegExp(`\\b${macro}\\s*\\(`, "g");
  let match;
  while ((match = re.exec(stripped))) {
    const brace = stripped.indexOf("{", match.index);
    if (brace < 0) continue;
    const scope = scopeStartingAt(scopes, brace);
    if (!scope) continue;
    blocks.push({
      start: match.index,
      brace,
      end: scope.end,
      scope,
      body: source.slice(brace, scope.end + 1),
      strippedBody: stripped.slice(brace, scope.end + 1),
    });
  }
  return blocks;
}

function capturesTestCtxByRef(capture) {
  const text = capture.trim();
  if (/(?:^|,)\s*&TEST_CTX\b/.test(text)) return true;
  if (text !== "&" && !text.startsWith("&,")) return false;
  return !/(?:^|,)\s*TEST_CTX\b/.test(text);
}

function skipNoexceptAndTrailingReturn(text, index, stopAtSemi = false) {
  let i = skipWs(text, index);
  if (text.startsWith("noexcept", i) && !isIdentChar(text[i + 8])) {
    i = skipWs(text, i + 8);
    if (text[i] === "(") {
      const close = findMatchingParen(text, i);
      if (close < 0) return -1;
      i = skipWs(text, close + 1);
    }
  }
  i = skipWs(text, i);
  if (text.startsWith("->", i)) {
    i += 2;
    while (i < text.length && text[i] !== "{" && !(stopAtSemi && text[i] === ";")) i += 1;
  }
  return i;
}

function lambdaBodyStart(stripped, captureEnd) {
  let i = skipWs(stripped, captureEnd + 1);
  if (stripped[i] === "(") {
    const close = findMatchingParen(stripped, i);
    if (close < 0) return -1;
    i = skipWs(stripped, close + 1);
  }
  if (stripped.startsWith("mutable", i) && !isIdentChar(stripped[i + 7])) i = skipWs(stripped, i + 7);
  i = skipNoexceptAndTrailingReturn(stripped, i);
  return i >= 0 && stripped[i] === "{" ? i : -1;
}

function isAsyncLambdaArg(stripped, captureIndex) {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  for (let i = captureIndex - 1; i >= 0; i -= 1) {
    const c = stripped[i];
    if (c === ")") paren += 1;
    else if (c === "(") {
      if (paren === 0 && brace === 0 && bracket === 0) {
        const callee = prevToken(stripped, i);
        return ASYNC_CALLEES.has(callee.token);
      }
      paren -= 1;
    } else if (c === "}") brace += 1;
    else if (c === "{") {
      if (brace === 0 && paren === 0 && bracket === 0) return false;
      brace -= 1;
    } else if (c === "]") bracket += 1;
    else if (c === "[") bracket = Math.max(0, bracket - 1);
    else if (c === ">" && stripped[i - 1] === ">" && paren === 0 && brace === 0 && bracket === 0) {
      if (skipWs(stripped, i + 1) === captureIndex) return true;
    }
  }
  return false;
}

function scanRefCaptures(rel, scanned, block, findings) {
  const { stripped, scopes, lineOf } = scanned;
  for (let i = block.brace; i < block.end; i += 1) {
    if (stripped[i] !== "[" || stripped[i + 1] === "[") continue;
    const close = stripped.indexOf("]", i + 1);
    if (close < 0 || close > block.end) break;
    const capture = stripped.slice(i + 1, close);
    if (capture.includes("[")) continue;
    if (!capturesTestCtxByRef(capture)) {
      i = close;
      continue;
    }
    const brace = lambdaBodyStart(stripped, close);
    if (brace < 0) {
      i = close;
      continue;
    }
    const scope = scopeStartingAt(scopes, brace);
    if (!scope) {
      i = close;
      continue;
    }
    const lambdaBody = stripped.slice(scope.start, scope.end + 1);
    if (!TEST_CTX_OR_ASSERT_RE.test(lambdaBody)) {
      i = scope.end;
      continue;
    }
    if (!isAsyncLambdaArg(stripped, i)) {
      i = scope.end;
      continue;
    }
    push(
      findings,
      "FAIL",
      "drogon/test-integrity",
      rel,
      lineOf(i),
      "async test callback captures [&]; capture [TEST_CTX] by value so the shared_ptr stays alive",
    );
    i = scope.end;
  }
}

function isCoroutineCallable(stripped, brace) {
  const windowStart = Math.max(0, brace - 160);
  const before = stripped.slice(windowStart, brace);
  const closeCapture = before.lastIndexOf("]");
  if (closeCapture >= 0) {
    const after = before.slice(closeCapture + 1);
    if (/^\s*(?:\([^)]*\))?\s*(?:mutable\s*)?(?:noexcept(?:\s*\([^)]*\))?\s*)?(?:->\s*[\w:<>,\s*&]+)?\s*$/.test(after)) {
      return true;
    }
  }
  const fn = before.match(/([A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?:const\s*)?(?:noexcept(?:\s*\([^)]*\))?\s*)?(?:->\s*[^{]+)?$/);
  return Boolean(fn) && !CONTROL_KEYWORDS.has(fn[1]);
}

function requireInsideOrdinaryLambda(stripped, scopes, coro, index) {
  for (let i = coro.start; i < index; i += 1) {
    if (stripped[i] !== "[" || stripped[i + 1] === "[") continue;
    const close = stripped.indexOf("]", i + 1);
    if (close < 0 || close > coro.end) break;
    if (stripped.slice(i + 1, close).includes("[")) continue;
    const brace = lambdaBodyStart(stripped, close);
    if (brace < 0) continue;
    const scope = scopeStartingAt(scopes, brace);
    if (!scope || index <= scope.start || index > scope.end) {
      i = close;
      continue;
    }
    const body = stripped.slice(scope.start, scope.end + 1);
    if (!/\b(?:co_await|co_return)\b/.test(body)) return true;
    i = close;
  }
  return false;
}

function scanCoroRequires(rel, scanned, block, findings) {
  const { stripped, scopes, lineOf } = scanned;
  const candidates = [];
  for (const scope of scopes) {
    if (scope.start <= block.brace || scope.end > block.end) continue;
    const body = stripped.slice(scope.start, scope.end + 1);
    if (!/\b(?:co_await|co_return)\b/.test(body)) continue;
    if (!isCoroutineCallable(stripped, scope.start)) continue;
    candidates.push(scope);
  }
  const outer = candidates.filter(
    (scope) => !candidates.some((other) => other !== scope && other.start < scope.start && other.end > scope.end),
  );
  for (const scope of outer) {
    const body = stripped.slice(scope.start, scope.end + 1);
    REQUIRE_RE.lastIndex = 0;
    let match;
    while ((match = REQUIRE_RE.exec(body))) {
      const abs = scope.start + match.index;
      if (requireInsideOrdinaryLambda(stripped, scopes, scope, abs)) continue;
      push(
        findings,
        "FAIL",
        "drogon/test-integrity",
        rel,
        lineOf(abs),
        "coroutine test body uses REQUIRE; use CO_REQUIRE so failure co_returns",
      );
    }
  }
}

function hasHelperCall(body) {
  CALL_RE.lastIndex = 0;
  let match;
  while ((match = CALL_RE.exec(body))) {
    const name = match[1];
    if (CALL_SKIP.has(name)) continue;
    if (/^(?:EXPECT|ASSERT)_/.test(name)) continue;
    return true;
  }
  return false;
}

function scanFrameworkBoundaries(rel, stripped, dirs, findings) {
  const hasGtest = GTEST_INCLUDE_RE.test(stripped);
  const hasDrogonTest = DROGON_TEST_INCLUDE_RE.test(stripped);
  if (hasGtest && hasDrogonTest) {
    push(
      findings,
      "FAIL",
      "cpp/no-mixed-test-frameworks",
      rel,
      1,
      "test file includes both gtest/gtest.h and drogon/drogon_test.h; keep GTest and DrogonTest in separate files",
    );
  }
  if (pathUnderDirs(rel, dirs.unitTests) && DROGON_INCLUDE_RE.test(stripped)) {
    push(
      findings,
      "FAIL",
      "drogon/unit-test-no-drogon",
      rel,
      1,
      "unit tests must not #include <drogon/...>; keep core/ tests off the Drogon event loop",
    );
  }
}

function scanGtestIntegrity(rel, source, scanned, findings) {
  const { stripped, lineOf } = scanned;
  const rawIf0 = /#\s*if\s+0\b[\s\S]*?\b(?:TEST|TEST_F|TEST_P|TYPED_TEST|TYPED_TEST_P)\s*\(/;
  if (rawIf0.test(source) && !GTEST_MACRO_RE.test(stripped)) {
    push(
      findings,
      "FAIL",
      "cpp/gtest-integrity",
      rel,
      1,
      "GTest TEST/TEST_F/TEST_P is wrapped in #if 0; restore the test instead of compiling it out",
    );
  }

  for (const macro of GTEST_MACROS) {
    for (const block of extractMacroBlocks(source, scanned, macro)) {
      const line = lineOf(block.start);
      const body = block.strippedBody;
      if (/^\{\s*return\s*;/.test(body)) {
        push(findings, "FAIL", "cpp/gtest-integrity", rel, line, `${macro} returns immediately; the case never asserts`);
      }
      if (!GTEST_ASSERT_RE.test(body) && !hasHelperCall(body)) {
        push(
          findings,
          "FAIL",
          "cpp/gtest-integrity",
          rel,
          line,
          `${macro} has 0 assertions; add EXPECT_*/ASSERT_*/SUCCEED/FAIL/ADD_FAILURE/static_assert or call a test helper`,
        );
      }
    }
  }
}

function includeHitsDir(includePath, dir) {
  const norm = String(includePath).split("\\").join("/");
  return norm === dir || norm.startsWith(dir + "/") || norm.includes("/" + dir + "/");
}

function platformId(rel, dirs) {
  const norm = String(rel).split("\\").join("/");
  for (const dir of dirs) {
    if (norm === dir || !norm.startsWith(dir + "/")) continue;
    const id = norm.slice(dir.length + 1).split("/")[0];
    if (id) return id;
  }
  return null;
}

function eachInclude(source, stripped, onInclude) {
  INCLUDE_RE.lastIndex = 0;
  let match;
  while ((match = INCLUDE_RE.exec(source))) {
    if (stripped[match.index] !== "#") continue;
    onInclude(match[1], match.index);
  }
}

function fileIncludesDir(source, stripped, dirs) {
  let hit = false;
  eachInclude(source, stripped, (inc) => {
    if (dirs.some((dir) => includeHitsDir(inc, dir))) hit = true;
  });
  return hit;
}

function scanMultiProduct(rel, scanned, dirs, findings) {
  const { source, stripped, lineOf } = scanned;
  const shared = pathUnderDirs(rel, dirs.core) || pathUnderDirs(rel, dirs.hal);
  const selfPlatform = platformId(rel, dirs.platforms);

  eachInclude(source, stripped, (inc, index) => {
    const hitsPlatform = dirs.platforms.some((dir) => includeHitsDir(inc, dir));
    if (shared && hitsPlatform) {
      push(
        findings,
        "FAIL",
        "drogon/no-platform-include-in-shared",
        rel,
        lineOf(index),
        "core/ and hal/ must not #include platforms/; depend on hal/ interfaces instead",
      );
      return;
    }
    if (!selfPlatform || !hitsPlatform) return;
    for (const dir of dirs.platforms) {
      const other = String(inc).split("\\").join("/");
      const marker = other.includes("/" + dir + "/") ? other.slice(other.indexOf("/" + dir + "/") + dir.length + 2) : other.startsWith(dir + "/") ? other.slice(dir.length + 1) : "";
      const otherId = marker.split("/")[0];
      if (otherId && otherId !== selfPlatform) {
        push(
          findings,
          "FAIL",
          "drogon/no-platform-include-in-shared",
          rel,
          lineOf(index),
          `platforms/${selfPlatform}/ must not #include platforms/${otherId}/`,
        );
        return;
      }
    }
  });

  if (shared) {
    const lines = stripped.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (/^\s*#\s*(?:if|ifdef|ifndef)\b/.test(lines[i]) && PRODUCT_MACRO_RE.test(lines[i])) {
        push(
          findings,
          "FAIL",
          "drogon/no-product-ifdef-in-shared",
          rel,
          i + 1,
          "core/ and hal/ must not branch on PRODUCT_/BOARD_/SKU_/HW_REV_ macros",
        );
      }
    }
  }

  HTTP_CONTROLLER_RE.lastIndex = 0;
  let ctrl;
  const touchesHw = fileIncludesDir(source, stripped, dirs.hal) || /\bgetPlugin\s*</.test(stripped);
  if (!touchesHw) return;
  while ((ctrl = HTTP_CONTROLLER_RE.exec(stripped))) {
    if (/,\s*false\s*$/.test(ctrl[1].trim())) continue;
    push(
      findings,
      "WARN",
      "drogon/no-auto-created-hw-controller",
      rel,
      lineOf(ctrl.index),
      "hardware-dependent controllers should use HttpController<T, false> and register explicitly",
    );
  }
}

function scanTests(rel, source, scanned, findings) {
  const { stripped, lineOf } = scanned;
  const rawIf0 = /#\s*if\s+0\b[\s\S]*?\bDROGON_TEST\s*\(/;
  if (rawIf0.test(source) && !/\bDROGON_TEST\s*\(/.test(stripped)) {
    push(findings, "FAIL", "drogon/test-integrity", rel, 1, "DROGON_TEST is wrapped in #if 0; restore the test instead of compiling it out");
  }

  for (const block of extractMacroBlocks(source, scanned, "DROGON_TEST")) {
    const line = lineOf(block.start);
    const body = block.strippedBody;
    if (/^\{\s*return\s*;/.test(body)) {
      push(findings, "FAIL", "drogon/test-integrity", rel, line, "DROGON_TEST returns immediately; the case never asserts");
    }
    const hasAssert = ASSERT_RE.test(body);
    const delegates = TEST_CTX_ARG_RE.test(body);
    if (!hasAssert && !delegates) {
      push(findings, "FAIL", "drogon/test-integrity", rel, line, "DROGON_TEST has 0 assertions; add CHECK/REQUIRE/CO_REQUIRE/MANDATE or pass TEST_CTX to a helper");
    }
    scanRefCaptures(rel, scanned, block, findings);
    scanCoroRequires(rel, scanned, block, findings);
  }
}

export function lintCppFile(rel, source, options = {}) {
  const findings = [];
  const scanned = scanCpp(source);
  const dirs = resolveCppDirs(options.dirs);
  for (const item of scanCppNolint(scanned)) {
    push(findings, item.severity, item.kind, rel, item.line, item.message);
  }
  const isTest =
    isCppTestPath(rel, source) || pathUnderDirs(rel, dirs.unitTests) || pathUnderDirs(rel, dirs.httpTests);
  if (isTest) {
    scanFrameworkBoundaries(rel, scanned.stripped, dirs, findings);
    if (GTEST_INCLUDE_RE.test(scanned.stripped) || GTEST_MACRO_RE.test(scanned.stripped)) {
      scanGtestIntegrity(rel, source, scanned, findings);
    }
    const hasGtest = GTEST_INCLUDE_RE.test(scanned.stripped) || GTEST_MACRO_RE.test(scanned.stripped);
    const hasDrogonTest =
      DROGON_TEST_INCLUDE_RE.test(scanned.stripped) ||
      /\bDROGON_TEST\s*\(/.test(scanned.stripped) ||
      /\bDROGON_TEST\s*\(/.test(source);
    if (hasDrogonTest || !hasGtest) scanTests(rel, source, scanned, findings);
  } else {
    scanSyncApis(rel, source, scanned, findings, options.checkStdoutLogging !== false);
  }
  if (options.multiProduct) scanMultiProduct(rel, scanned, dirs, findings);
  return findings;
}

const DROGON_CMAKE_RE = /\b(?:drogon|trantor)\b/i;

function resolveDrogonStdoutCheck(root, abs, source, cmakeCache) {
  if (DROGON_INCLUDE_RE.test(source)) return true;
  const resolvedRoot = path.resolve(root);
  let cur = path.dirname(path.resolve(abs));
  while (true) {
    const cmakePath = path.join(cur, "CMakeLists.txt");
    if (fs.existsSync(cmakePath)) {
      if (!cmakeCache.has(cmakePath)) {
        try {
          const text = fs.readFileSync(cmakePath, "utf8");
          cmakeCache.set(cmakePath, DROGON_CMAKE_RE.test(text));
        } catch {
          cmakeCache.set(cmakePath, true);
        }
      }
      return cmakeCache.get(cmakePath);
    }
    if (cur === resolvedRoot) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return true;
}

function resolveLintOptions(root, options = {}) {
  const cfg =
    options.userConfig !== undefined
      ? (options.userConfig ?? {})
      : (readConfigSync(root).config ?? {});
  const dirs = options.dirs ?? cfg.dirs;
  const multiProduct =
    options.multiProduct !== undefined
      ? Boolean(options.multiProduct)
      : cfg.multiProduct !== undefined
        ? Boolean(cfg.multiProduct)
        : detectMultiProduct(root, dirs);
  const ignores = options.ignores !== undefined ? options.ignores : (cfg.ignores ?? []);
  return { dirs, multiProduct, ignores };
}

export function runDrogonLint(root, options = {}) {
  const start = Date.now();
  const findings = [];
  const lintOpts = resolveLintOptions(root, options);
  const cmakeCache = new Map();
  const files = Array.isArray(options.files)
    ? options.files
        .map((entry) => {
          const raw = String(entry ?? "").trim();
          if (!raw) return null;
          const abs = path.isAbsolute(raw) ? raw : path.resolve(root, raw);
          const rel = path.relative(root, abs).split(path.sep).join("/");
          if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
          if (!fs.existsSync(abs) || !isCppPath(rel) || isIgnoredCppPath(rel, lintOpts.ignores)) return null;
          return { abs, rel };
        })
        .filter(Boolean)
        .sort((a, b) => a.rel.localeCompare(b.rel))
    : walkCppFiles(root, lintOpts.ignores);
  for (const file of files) {
    const source = fs.readFileSync(file.abs, "utf8");
    const checkStdoutLogging =
      options.checkStdoutLogging !== undefined
        ? Boolean(options.checkStdoutLogging)
        : resolveDrogonStdoutCheck(root, file.abs, source, cmakeCache);
    findings.push(...lintCppFile(file.rel, source, { ...lintOpts, checkStdoutLogging }));
  }
  const fail = findings.filter((f) => f.severity === "FAIL").length;
  const warn = findings.filter((f) => f.severity === "WARN").length;
  const status = fail ? "FAIL" : warn ? "WARN" : "PASS";
  const header = `${status}  drogon lint (${Date.now() - start}ms) — ${
    findings.length === 0 ? `0 findings (${files.length} C++ files)` : `${fail} fail, ${warn} warn`
  }`;
  const details = findings.map((f) => `  ${f.severity.padEnd(4)}  ${f.rule}  ${f.message}`);
  return { findings, fail, warn, exitCode: fail ? 1 : 0, text: [header, ...details].join("\n") };
}
