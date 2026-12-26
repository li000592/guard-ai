import fs from "node:fs";
import path from "node:path";
import {
  enclosingBlock,
  enclosingScope,
  isCppPath,
  isCppTestPath,
  isIgnoredCppPath,
  scanCpp,
  scanCppNolint,
} from "./cpp-scan.mjs";

const ASSERT_RE = /\b(?:CHECK|REQUIRE|CO_REQUIRE|MANDATE)(?:_THROWS_AS|_THROWS|_NOTHROW)?\s*\(/;
const REQUIRE_RE = /\bREQUIRE(?:_THROWS_AS|_THROWS|_NOTHROW)?\s*\(/;
const FAST_DB_RE = /\bgetFastDbClient\s*\(/;
const FAST_REDIS_RE = /\bgetFastRedisClient\s*\(/;
const SYNC_SQL_RE = /\bexecSqlSync\s*\(/g;
const SYNC_REDIS_RE = /\bexecCommandSync\s*(?:<[^>]+>)?\s*\(/g;
const SYNC_WAIT_RE = /\bsync_wait\s*\(/g;
const ASYNC_FUTURE_GET_RE = /\bexecSqlAsyncFuture\s*\([\s\S]*?\)\s*\.get\s*\(/g;
const NEW_TRANSACTION_RE = /\bnewTransaction\s*\(/g;
const REF_CAPTURE_RE = /\[\s*&[^\]]*\]/;
const TEST_CTX_ARG_RE = /\b[A-Za-z_]\w*\s*\([^;]*\bTEST_CTX\b/;

function walkCppFiles(root) {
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
        if (!isIgnoredCppPath(rel + "/")) stack.push(abs);
        continue;
      }
      if (isCppPath(rel) && !isIgnoredCppPath(rel)) out.push({ abs, rel });
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

function isMainFile(rel) {
  return /(?:^|\/)main\.(?:cc|cpp|cxx)$/i.test(rel);
}

function lineOf(source, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (source[i] === "\n") line += 1;
  return line;
}

function push(findings, severity, rule, file, line, message) {
  findings.push({ severity, rule, file, line, message: `${file}:${line}: ${message}` });
}

function isIdentChar(c) {
  return Boolean(c) && /[A-Za-z0-9_]/.test(c);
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

function scanSyncApis(rel, source, stripped, scopes, findings) {
  const testFile = isCppTestPath(rel, source);
  const mainFile = isMainFile(rel);

  const scanCalls = (re, onMatch) => {
    re.lastIndex = 0;
    let match;
    const hay = stripped;
    while ((match = re.exec(hay))) onMatch(match.index, match[0]);
  };

  scanCalls(SYNC_SQL_RE, (index) => {
    const line = lineOf(source, index);
    if (callUsesFast(stripped, scopes, index, FAST_DB_RE)) {
      if (!testFile) {
        push(findings, "FAIL", "drogon/no-sync-db-and-orm", rel, line, "sync SQL on FastDbClient deadlocks the IO loop; use execSqlCoro or async callbacks");
      }
      return;
    }
    if (!testFile && !mainFile) {
      push(findings, "WARN", "drogon/no-sync-db-and-orm", rel, line, "execSqlSync is blocking; prefer execSqlCoro / async APIs unless this is a dedicated worker");
    }
  });

  scanCalls(ASYNC_FUTURE_GET_RE, (index) => {
    if (testFile) return;
    push(findings, "FAIL", "drogon/no-sync-db-and-orm", rel, lineOf(source, index), "execSqlAsyncFuture(...).get() blocks the event loop");
  });

  scanCalls(NEW_TRANSACTION_RE, (index) => {
    if (testFile) return;
    if (callUsesFast(stripped, scopes, index, FAST_DB_RE)) {
      push(findings, "FAIL", "drogon/no-sync-db-and-orm", rel, lineOf(source, index), "sync newTransaction on FastDbClient can deadlock; use the async/coro transaction API");
    }
  });

  scanCalls(SYNC_REDIS_RE, (index) => {
    const line = lineOf(source, index);
    if (callUsesFast(stripped, scopes, index, FAST_REDIS_RE)) {
      if (!testFile) {
        push(findings, "FAIL", "drogon/no-sync-http-and-redis", rel, line, "execCommandSync on FastRedisClient deadlocks the IO loop");
      }
      return;
    }
    if (!testFile && !mainFile) {
      push(findings, "WARN", "drogon/no-sync-http-and-redis", rel, line, "execCommandSync is blocking; prefer execCommandAsync / execCommandCoro");
    }
  });

  scanCalls(SYNC_WAIT_RE, (index) => {
    if (testFile) return;
    push(findings, "FAIL", "drogon/no-sync-http-and-redis", rel, lineOf(source, index), "drogon::sync_wait blocks the current thread; tests may use it, handlers must co_await");
  });
}

function extractMacroBlocks(source, stripped, macro) {
  const blocks = [];
  const re = new RegExp(`\\b${macro}\\s*\\(`, "g");
  let match;
  while ((match = re.exec(stripped))) {
    const brace = stripped.indexOf("{", match.index);
    if (brace < 0) continue;
    const block = enclosingBlock(stripped, brace + 1);
    blocks.push({ start: match.index, brace, end: block.end, body: source.slice(brace, block.end + 1), strippedBody: stripped.slice(brace, block.end + 1) });
  }
  return blocks;
}

function scanTests(rel, source, stripped, findings) {
  const rawIf0 = /#\s*if\s+0\b[\s\S]*?\bDROGON_TEST\s*\(/;
  if (rawIf0.test(source) && !/\bDROGON_TEST\s*\(/.test(stripped)) {
    push(findings, "FAIL", "drogon/test-integrity", rel, 1, "DROGON_TEST is wrapped in #if 0; restore the test instead of compiling it out");
  }

  for (const block of extractMacroBlocks(source, stripped, "DROGON_TEST")) {
    const line = lineOf(source, block.start);
    const body = block.strippedBody;
    if (/^\{\s*return\s*;/.test(body)) {
      push(findings, "FAIL", "drogon/test-integrity", rel, line, "DROGON_TEST returns immediately; the case never asserts");
    }
    const hasAssert = ASSERT_RE.test(body);
    const delegates = TEST_CTX_ARG_RE.test(body);
    if (!hasAssert && !delegates) {
      push(findings, "FAIL", "drogon/test-integrity", rel, line, "DROGON_TEST has 0 assertions; add CHECK/REQUIRE/CO_REQUIRE/MANDATE or pass TEST_CTX to a helper");
    }
    if (REF_CAPTURE_RE.test(body)) {
      push(findings, "FAIL", "drogon/test-integrity", rel, line, "async test callback captures [&]; capture [TEST_CTX] by value so the shared_ptr stays alive");
    }

    const coroRe = /\{[^{}]*\b(?:co_await|co_return)\b[^{}]*\}/g;
    let coro;
    while ((coro = coroRe.exec(body))) {
      if (REQUIRE_RE.test(coro[0]) && !/\bCO_REQUIRE/.test(coro[0])) {
        push(findings, "FAIL", "drogon/test-integrity", rel, line, "coroutine test body uses REQUIRE; use CO_REQUIRE so failure co_returns");
      }
    }
  }
}

export function lintCppFile(rel, source) {
  const findings = [];
  for (const item of scanCppNolint(source)) {
    push(findings, item.severity, item.kind, rel, item.line, item.message);
  }
  const scanned = scanCpp(source);
  if (isCppTestPath(rel, source)) scanTests(rel, source, scanned.stripped, findings);
  else scanSyncApis(rel, source, scanned.stripped, scanned.scopes, findings);
  return findings;
}

export function runDrogonLint(root) {
  const start = Date.now();
  const findings = [];
  for (const file of walkCppFiles(root)) {
    const source = fs.readFileSync(file.abs, "utf8");
    findings.push(...lintCppFile(file.rel, source));
  }
  const fail = findings.filter((f) => f.severity === "FAIL").length;
  const warn = findings.filter((f) => f.severity === "WARN").length;
  const status = fail ? "FAIL" : warn ? "WARN" : "PASS";
  const header = `${status}  drogon lint (${Date.now() - start}ms) — ${
    findings.length === 0 ? "no C++ / Drogon guardrail findings" : `${fail} fail, ${warn} warn`
  }`;
  const details = findings.map((f) => `  ${f.severity.padEnd(4)}  ${f.rule}  ${f.message}`);
  return { findings, fail, warn, exitCode: fail ? 1 : 0, text: [header, ...details].join("\n") };
}
