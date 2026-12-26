import { spawnSync } from "node:child_process";

const TEST_FILE_RE =
  /(?:^|\/)(?:__tests__|tests?|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]+\.py$|_test\.(?:py|go|rs)$/;

const COVERAGE_FILE_RE =
  /(?:vite|vitest|jest)\.config\.[cm]?[jt]s$|\.nycrc(?:\.json)?$|pyproject\.toml$/;

const SKIP_TEST_RE =
  /\b(?:(?:describe|it|test)\.(?:skip|only|todo|fixme)|xit|xdescribe|xtest|fit|fdescribe)\s*\(/;

const ASSERT_RE = /\b(?:expect\s*\(|assert(?:\.[a-zA-Z_]+|\s*\(|!))/;

const SUPPRESSION_RE =
  /\b(?:eslint-disable(?:-next-line|-line)?|oxlint-disable(?:-next-line|-line)?|biome-ignore|NOLINT(?:NEXTLINE)?)\b|@ts-(?:ignore|expect-error|nocheck)\b|#\s*(?:type:\s*ignore|noqa)\b|#\[\s*allow\s*\(/;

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

/**
 * Pure diff analyzer catching AI test-tampering, lowered coverage thresholds,
 * and newly introduced bare lint/type suppressions across JS/TS/Python/Rust/C++.
 */
export function analyzeDiffIntegrity(diffText) {
  const findings = [];
  if (!diffText || !diffText.trim()) return findings;

  let currentFile = null;
  const assertStats = new Map();
  const removedCoverage = new Map();
  const addedCoverage = new Map();

  for (const rawLine of diffText.split(/\r?\n/)) {
    if (rawLine.startsWith("+++ ")) {
      const target = rawLine.slice(4).trim();
      currentFile = target === "/dev/null" ? null : target.replace(/^b\//, "");
      continue;
    }
    if (!currentFile) continue;
    if (rawLine.startsWith("---") || rawLine.startsWith("@@") || rawLine.startsWith("diff --git")) {
      continue;
    }

    const isAdd = rawLine.startsWith("+");
    const isDel = rawLine.startsWith("-");
    if (!isAdd && !isDel) continue;
    const body = rawLine.slice(1);

    if (isTestFile(currentFile)) {
      const stat = assertStats.get(currentFile) ?? { added: 0, removed: 0 };
      if (ASSERT_RE.test(body)) {
        if (isAdd) stat.added += 1;
        else stat.removed += 1;
      }
      assertStats.set(currentFile, stat);

      if (isAdd) {
        const skipM = body.match(SKIP_TEST_RE);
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
