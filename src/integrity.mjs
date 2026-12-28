import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { isCppPath, scanCppNolint } from "./cpp-scan.mjs";

const TEST_FILE_RE =
  /(?:^|\/)(?:__tests__|tests?|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]+\.(?:py|cc|cpp|cxx)$|_test\.(?:py|go|rs|cc|cpp|cxx)$|Test\.(?:cc|cpp|cxx)$/;

const COVERAGE_FILE_RE =
  /(?:vite|vitest|jest)\.config\.[cm]?[jt]s$|\.nycrc(?:\.json)?$|pyproject\.toml$/;

const SKIP_TEST_RE =
  /\b(?:(?:describe|it|test)\.(?:skip|only|todo|fixme)|xit|xdescribe|xtest|fit|fdescribe)\s*\(/;

const GTEST_DISABLED_RE =
  /\b(?:TEST|TEST_F|TEST_P|TYPED_TEST|TYPED_TEST_P)\s*\(\s*[^,\n]+,\s*DISABLED_[A-Za-z0-9_]+\s*\)/;

const ASSERT_RE = /\b(?:expect\s*\(|assert(?:\.[a-zA-Z_]+|\s*\(|!))/;
const PY_ASSERT_RE = /(?:^\s*|[;:]\s*)assert\s+(?!=)\S|\bpytest\.raises\s*\(/;

const SUPPRESSION_RE =
  /\b(?:eslint-disable(?:-next-line|-line)?|oxlint-disable(?:-next-line|-line)?|biome-ignore)\b|@ts-(?:ignore|expect-error|nocheck)\b|#\s*(?:type:\s*ignore|noqa)\b|#\[\s*allow\s*\(/;

const COVERAGE_METRIC_RE =
  /\b(lines|functions|branches|statements|perFile|fail_under)\b\s*[:=]\s*(\d+(?:\.\d+)?)/;

function isTestFile(file) {
  return TEST_FILE_RE.test(file);
}

function isCoverageFile(file) {
  return COVERAGE_FILE_RE.test(file);
}

function isDocOrConfigIgnored(file) {
  return /\.(?:md|mdx|txt|json|lock|yaml|yml)$/.test(file) && !isCoverageFile(file);
}

function createScanState() {
  return { stack: [{ kind: "code", expr: false, depth: 0 }], escaped: false };
}

function scanFrame(state) {
  return state.stack[state.stack.length - 1];
}

function takeCodeFromLine(line, state) {
  let out = "";
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    const next = line[i + 1];
    const frame = scanFrame(state);

    if (frame.kind === "line") {
      out += " ";
      continue;
    }

    if (frame.kind === "block") {
      out += " ";
      if (c === "*" && next === "/") {
        out += " ";
        i += 1;
        state.stack.pop();
      }
      continue;
    }

    if (frame.kind === "sq" || frame.kind === "dq" || frame.kind === "tpl") {
      out += " ";
      if (state.escaped) {
        state.escaped = false;
        continue;
      }
      if (c === "\\") {
        state.escaped = true;
        continue;
      }
      if (frame.kind === "tpl" && c === "$" && next === "{") {
        out += " ";
        i += 1;
        state.stack.push({ kind: "code", expr: true, depth: 1 });
        continue;
      }
      const closer = frame.kind === "sq" ? "'" : frame.kind === "dq" ? '"' : "`";
      if (c === closer) state.stack.pop();
      continue;
    }

    if (c === "/" && next === "/") {
      out += "  ";
      i += 1;
      state.stack.push({ kind: "line" });
      continue;
    }
    if (c === "/" && next === "*") {
      out += "  ";
      i += 1;
      state.stack.push({ kind: "block" });
      continue;
    }
    if (c === "'") {
      out += " ";
      state.stack.push({ kind: "sq" });
      continue;
    }
    if (c === '"') {
      out += " ";
      state.stack.push({ kind: "dq" });
      continue;
    }
    if (c === "`") {
      out += " ";
      state.stack.push({ kind: "tpl" });
      continue;
    }
    if (frame.expr) {
      if (c === "{") frame.depth += 1;
      else if (c === "}") {
        frame.depth -= 1;
        if (frame.depth === 0) {
          out += " ";
          state.stack.pop();
          continue;
        }
      }
    }
    out += c;
  }

  const frame = scanFrame(state);
  if (frame.kind === "line") state.stack.pop();
  if (frame.kind === "sq" || frame.kind === "dq") {
    if (state.escaped) state.escaped = false;
    else {
      state.stack.pop();
      state.escaped = false;
    }
  }
  return out;
}

/**
 * Pure diff analyzer catching AI test-tampering, lowered coverage thresholds,
 * and newly introduced bare lint/type suppressions across JS/TS/Python/Rust/C++.
 */
export function analyzeDiffIntegrity(diffText) {
  const findings = [];
  if (!diffText || !diffText.trim()) return findings;

  let currentFile = null;
  let scan = createScanState();
  let delScan = createScanState();
  const assertStats = new Map();
  const removedCoverage = new Map();
  const addedCoverage = new Map();

  for (const rawLine of diffText.split(/\r?\n/)) {
    if (rawLine.startsWith("+++ ")) {
      const target = rawLine.slice(4).trim();
      currentFile = target === "/dev/null" ? null : target.replace(/^b\//, "");
      scan = createScanState();
      delScan = createScanState();
      continue;
    }
    if (!currentFile) continue;
    if (rawLine.startsWith("@@")) {
      scan = createScanState();
      delScan = createScanState();
      continue;
    }
    if (rawLine.startsWith("---") || rawLine.startsWith("diff --git")) {
      continue;
    }

    const isAdd = rawLine.startsWith("+");
    const isDel = rawLine.startsWith("-");
    if (!isAdd && !isDel) continue;
    const body = rawLine.slice(1);

    if (isTestFile(currentFile)) {
      const stat = assertStats.get(currentFile) ?? { added: 0, removed: 0 };
      const code = isAdd ? takeCodeFromLine(body, scan) : takeCodeFromLine(body, delScan);
      const isPy = currentFile.endsWith(".py");
      const assertCode = isPy ? code.replace(/#.*$/, "") : code;
      if (ASSERT_RE.test(assertCode) || (isPy && PY_ASSERT_RE.test(assertCode))) {
        if (isAdd) stat.added += 1;
        else stat.removed += 1;
      }
      assertStats.set(currentFile, stat);

      if (isAdd) {
        const skipM = code.match(SKIP_TEST_RE);
        if (skipM) {
          const token = skipM[0].replace(/\s*\($/, "");
          findings.push({
            severity: "FAIL",
            kind: "skipped-or-focused-test",
            file: currentFile,
            message: `${currentFile}: added '${token}'. Fix the underlying defect instead of skipping or focusing tests.`,
          });
        }
      }
    }

    if (isAdd && isCppPath(currentFile) && GTEST_DISABLED_RE.test(body)) {
      findings.push({
        severity: "FAIL",
        kind: "skipped-or-focused-test",
        file: currentFile,
        message: `${currentFile}: added DISABLED_ GTest name. Fix the underlying defect instead of disabling the test.`,
      });
    }

    if (isCoverageFile(currentFile)) {
      const covM = body.match(COVERAGE_METRIC_RE);
      if (covM) {
        const key = `${currentFile}::${covM[1]}`;
        const val = Number(covM[2]);
        if (isDel) removedCoverage.set(key, { file: currentFile, metric: covM[1], val });
        else addedCoverage.set(key, { file: currentFile, metric: covM[1], val });
      }
    }

    if (isAdd && !isDocOrConfigIgnored(currentFile) && !isTestFile(currentFile)) {
      const trimmed = body.trim();
      const isStringLiteralRuleDef =
        /^["'`].*["'`]\s*,?$/.test(trimmed) || /(?:RegExp|SUPPRESSION)/.test(body);
      const supM = !isStringLiteralRuleDef ? body.match(SUPPRESSION_RE) : null;
      if (supM && !/https:\/\//.test(body)) {
        findings.push({
          severity: "FAIL",
          kind: "bare-suppression",
          file: currentFile,
          message: `${currentFile}: added bare suppression '${supM[0].trim()}' without an https:// issue URL. Fix the root cause instead of silencing checks.`,
        });
      }
    }
  }

  for (const [key, before] of removedCoverage.entries()) {
    const after = addedCoverage.get(key);
    if (after && after.val < before.val) {
      findings.push({
        severity: "FAIL",
        kind: "lowered-coverage",
        file: before.file,
        message: `${before.file}: coverage threshold '${before.metric}' lowered (${before.val} -> ${after.val}). Do not weaken thresholds to pass CI.`,
      });
    }
  }

  for (const [file, stat] of assertStats.entries()) {
    if (stat.removed > stat.added) {
      const delta = stat.removed - stat.added;
      findings.push({
        severity: "WARN",
        kind: "weakened-assertions",
        file,
        message: `${file}: net loss of ${delta} assertion line(s) (-${stat.removed} / +${stat.added}) — confirm tests were not weakened.`,
      });
    }
  }

  return findings;
}

export function runIntegrity(root) {
  const start = Date.now();
  const gitCheck = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], {
    cwd: root,
    encoding: "utf8",
  });
  if (gitCheck.status !== 0) {
    return {
      findings: [],
      fail: 0,
      warn: 0,
      exitCode: 0,
      text: `PASS  integrity (${Date.now() - start}ms) — not a git worktree (skipped)`,
    };
  }

  const headCheck = spawnSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  });
  const diffArgs =
    headCheck.status === 0
      ? ["diff", "HEAD", "--unified=0", "--no-color"]
      : ["diff", "--cached", "--unified=0", "--no-color"];
  const diff = spawnSync("git", diffArgs, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });

  const findings = analyzeDiffIntegrity(diff.stdout ?? "");
  const touchedCpp = new Set();
  for (const rawLine of String(diff.stdout ?? "").split(/\r?\n/)) {
    if (!rawLine.startsWith("+++ ")) continue;
    const target = rawLine.slice(4).trim();
    if (target === "/dev/null") continue;
    const rel = target.replace(/^b\//, "");
    if (isCppPath(rel)) touchedCpp.add(rel);
  }
  for (const rel of [...touchedCpp].sort()) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) continue;
    for (const item of scanCppNolint(fs.readFileSync(abs, "utf8"))) {
      findings.push({
        severity: item.severity,
        kind: item.kind,
        file: rel,
        message: `${rel}:${item.line}: ${item.message}`,
      });
    }
  }
  const fail = findings.filter((f) => f.severity === "FAIL").length;
  const warn = findings.filter((f) => f.severity === "WARN").length;
  const status = fail ? "FAIL" : warn ? "WARN" : "PASS";
  const header = `${status}  integrity (${Date.now() - start}ms) — ${
    findings.length === 0
      ? "no test tampering, bare suppressions, or lowered thresholds in diff"
      : `${fail} fail, ${warn} warn`
  }`;
  const details = findings.map((f) => `  ${f.severity.padEnd(4)}  ${f.message}`);

  return {
    findings,
    fail,
    warn,
    exitCode: fail ? 1 : 0,
    text: [header, ...details].join("\n"),
  };
}
