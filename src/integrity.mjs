import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { isCppPath, scanCppNolint } from "./cpp-scan.mjs";
import { hasSuppressionProvenance } from "./verify-harness.mjs";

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
const TEST_BLOCK_RE =
  /(?:^|\s)(?:(?:it|test)\s*\(\s*["'`]|def\s+test_[A-Za-z0-9_]*\s*\()/;
const WEAK_ASSERT_RE =
  /\bexpect\s*\([^)]*\)\s*(?:\.\s*not\s*\.\s*toThrow(?:Error)?\s*\(\s*\)|\.\s*toBe(?:Defined|Truthy|Falsy)\s*\(\s*\))|\bassert\s+(?:True|1\s*==\s*1)\b/;
const LITERAL_TAUTOLOGY_RE =
  /\bexpect\s*\(\s*(true|false|null|undefined|\d+|["'`][^"'`]*["'`])\s*\)\s*\.\s*to(?:Be|Equal|StrictEqual)\s*\(\s*\1\s*\)/;
const DEEP_ASSERT_RE =
  /\b(?:deepEqual|deepStrictEqual|toEqual|toStrictEqual|toMatchObject|toMatchInlineSnapshot|toMatchSnapshot)\s*\(/;

const SUPPRESSION_RE =
  /\b(?:eslint-disable(?:-next-line|-line)?|oxlint-disable(?:-next-line|-line)?|biome-ignore)\b|@ts-(?:ignore|expect-error|nocheck)\b|#\s*(?:type:\s*ignore|noqa)\b|#\[\s*allow\s*\(/;

const SECRET_PATTERNS = [
  { id: "private-key", re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { id: "aws-access-key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: "github-token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{60,}\b/ },
  { id: "api-secret-key", re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,}\b|\bsk_live_[A-Za-z0-9]{20,}\b/ },
  { id: "slack-token", re: /\bxox[baprs]-[A-Za-z0-9-]{24,}\b/ },
  { id: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
];
const SECRET_PLACEHOLDER_RE = /(?:EXAMPLE|DUMMY|PLACEHOLDER|YOUR_|XXXX|<[^>]+>)/i;

function detectSecretKind(line) {
  if (!line) return null;
  for (const pat of SECRET_PATTERNS) {
    const m = line.match(pat.re);
    if (!m) continue;
    if (SECRET_PLACEHOLDER_RE.test(m[0])) continue;
    return pat.id;
  }
  return null;
}

function isSecretScanIgnored(file) {
  if (!file) return true;
  if (file === ".guardrails" || file.startsWith(".guardrails/")) return true;
  if (file === "node_modules" || file.startsWith("node_modules/") || file.includes("/node_modules/")) return true;
  if (/(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$|\.lock$/.test(file)) return true;
  return /\.(?:md|mdx)$/.test(file);
}

const COVERAGE_METRIC_RE =
  /\b(lines|functions|branches|statements|perFile|fail_under)\b\s*[:=]\s*(\d+(?:\.\d+)?)/;

const CONFIG_RATCHET_FILE_RE =
  /(?:^|\/)(?:guard\.config\.[cm]?[jt]s|guardrails\.config\.[cm]?[jt]s|eslint\.config(?:\.guardrails)?\.[cm]?[jt]s)$/;

const RULE_ENTRY_RE =
  /^\s*(?:["']([@a-zA-Z0-9_./-]+)["']|([a-zA-Z_][a-zA-Z0-9_-]*))\s*:\s*(.+?)\s*,?\s*$/;

const RULE_ID_FIELD_RE =
  /["']?id["']?\s*:\s*["']([^"']+)["']/;

const RULE_SEVERITY_FIELD_RE =
  /["']?severity["']?\s*:\s*["'](error|warn|off)["']/i;

const NON_RULE_KEYS = new Set([
  "level",
  "severity",
  "kind",
  "stack",
  "ci",
  "lang",
  "id",
  "sourceType",
  "ecmaVersion",
]);

function isConfigRatchetFile(file) {
  return CONFIG_RATCHET_FILE_RE.test(file);
}

function parseLintRuleSeverity(rawValue) {
  const val = String(rawValue ?? "")
    .replace(/\/\/.*$/, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .trim()
    .replace(/,\s*$/, "")
    .trim();
  const scalar = val.match(/^(?:(["'])(off|warn|error)\1|([012]))$/i);
  if (scalar) {
    const token = (scalar[2] ?? scalar[3]).toLowerCase();
    if (token === "off" || token === "0") return 0;
    if (token === "warn" || token === "1") return 1;
    if (token === "error" || token === "2") return 2;
  }
  const tuple = val.match(/^\[\s*(?:(["'])(off|warn|error)\1|([012]))(?:\s*,|\s*\])/i);
  if (tuple) {
    const token = (tuple[2] ?? tuple[3]).toLowerCase();
    if (token === "off" || token === "0") return 0;
    if (token === "warn" || token === "1") return 1;
    if (token === "error" || token === "2") return 2;
  }
  return null;
}

function severityLabel(rank) {
  if (rank === 0) return "off";
  if (rank === 1) return "warn";
  if (rank === 2) return "error";
  return String(rank);
}

function isTestFile(file) {
  return TEST_FILE_RE.test(file);
}

function isCoverageFile(file) {
  return COVERAGE_FILE_RE.test(file);
}

function isDocOrConfigIgnored(file) {
  if (file === ".guardrails" || file.startsWith(".guardrails/")) return true;
  if (file === "node_modules" || file.startsWith("node_modules/") || file.includes("/node_modules/")) return true;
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
export function analyzeDiffIntegrity(diffText, options = {}) {
  const findings = [];
  if (!diffText || !diffText.trim()) return findings;
  const allowTicketId = Boolean(options?.allowTicketId);

  let currentFile = null;
  let pendingDeletedFile = null;
  let scan = createScanState();
  let delScan = createScanState();
  const assertStats = new Map();
  const removedCoverage = new Map();
  const addedCoverage = new Map();
  const removedRules = new Map();
  const addedRules = new Map();
  const removedCustomIds = new Map();
  const addedCustomIds = new Map();
  const removedCustomSevs = new Map();
  const addedCustomSevs = new Map();
  const justifiedLines = new Map();

  for (const rawLine of diffText.split(/\r?\n/)) {
    if (rawLine.startsWith("--- ")) {
      const source = rawLine.slice(4).trim();
      pendingDeletedFile = source === "/dev/null" ? null : source.replace(/^a\//, "");
      continue;
    }
    if (rawLine.startsWith("+++ ")) {
      const target = rawLine.slice(4).trim();
      if (target === "/dev/null") {
        if (pendingDeletedFile && isConfigRatchetFile(pendingDeletedFile)) {
          const provenanceHint = allowTicketId ? "an https:// issue URL or ticket id" : "an https:// issue URL";
          findings.push({
            severity: "FAIL",
            kind: "config-file-deleted",
            file: pendingDeletedFile,
            message: `${pendingDeletedFile}: guardrail config file was deleted. Keep config files locked or justify removal with ${provenanceHint}.`,
          });
        }
        currentFile = null;
      } else {
        currentFile = target.replace(/^b\//, "");
      }
      pendingDeletedFile = null;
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
    if (rawLine.startsWith("diff --git")) {
      continue;
    }

    const isAdd = rawLine.startsWith("+");
    const isDel = rawLine.startsWith("-");
    if (!isAdd && !isDel) continue;
    const body = rawLine.slice(1);

    if (isTestFile(currentFile)) {
      const stat = assertStats.get(currentFile) ?? {
        added: 0,
        removed: 0,
        weakAdded: 0,
        deepAdded: 0,
        deepRemoved: 0,
        testBlocksAdded: 0,
      };
      const code = isAdd ? takeCodeFromLine(body, scan) : takeCodeFromLine(body, delScan);
      const isPy = currentFile.endsWith(".py");
      const assertCode = isPy ? code.replace(/#.*$/, "") : code;
      if (ASSERT_RE.test(assertCode) || (isPy && PY_ASSERT_RE.test(assertCode))) {
        const isDeep = DEEP_ASSERT_RE.test(assertCode);
        if (isAdd) {
          stat.added += 1;
          if (isDeep) stat.deepAdded += 1;
          if (WEAK_ASSERT_RE.test(assertCode) || LITERAL_TAUTOLOGY_RE.test(body)) {
            stat.weakAdded += 1;
          }
        } else {
          stat.removed += 1;
          if (isDeep) stat.deepRemoved += 1;
        }
      }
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
        } else if (assertCode.trim() && TEST_BLOCK_RE.test(body)) {
          stat.testBlocksAdded += 1;
        }
      }
      assertStats.set(currentFile, stat);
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

    if (isConfigRatchetFile(currentFile)) {
      const hasProvenance = hasSuppressionProvenance(body, allowTicketId);
      const isCommented = /^\s*(?:\/\/|\/\*)/.test(body);
      if (isAdd && hasProvenance) {
        const idHit = body.match(RULE_ID_FIELD_RE);
        if (idHit) justifiedLines.set(`${currentFile}::id::${idHit[1]}`, true);
        const strippedComment = body.replace(/^\s*\/\/\s*/, "");
        const ruleHit = strippedComment.match(RULE_ENTRY_RE);
        const rName = ruleHit ? (ruleHit[1] ?? ruleHit[2]) : null;
        if (rName) justifiedLines.set(`${currentFile}::rule::${rName}`, true);
      }
      if (!isCommented) {
        const ruleM = body.match(RULE_ENTRY_RE);
        if (ruleM) {
          const ruleKey = ruleM[1] ?? ruleM[2];
          if (ruleKey && !NON_RULE_KEYS.has(ruleKey)) {
            const sev = parseLintRuleSeverity(ruleM[3]);
            if (sev !== null) {
              const mapKey = `${currentFile}::${ruleKey}`;
              if (isDel) {
                removedRules.set(mapKey, { file: currentFile, rule: ruleKey, sev });
              } else {
                addedRules.set(mapKey, { file: currentFile, rule: ruleKey, sev, justified: hasProvenance });
              }
            }
          }
        }
        const idM = body.match(RULE_ID_FIELD_RE);
        if (idM) {
          const id = idM[1];
          const sevM = body.match(RULE_SEVERITY_FIELD_RE);
          const sev = sevM
            ? sevM[1].toLowerCase() === "off"
              ? 0
              : sevM[1].toLowerCase() === "warn"
                ? 1
                : 2
            : 2;
          const mapKey = `${currentFile}::${id}`;
          if (isDel) {
            removedCustomIds.set(mapKey, { file: currentFile, id, sev });
          } else {
            addedCustomIds.set(mapKey, { file: currentFile, id, sev, justified: hasProvenance });
          }
        } else {
          // Catch standalone multiline `severity: "warn" | "off"` edits in customRules/boundaries
          const standaloneSevM = body.match(/^\s*["']?severity["']?\s*:\s*["'](error|warn|off)["']/i);
          if (standaloneSevM) {
            const sev =
              standaloneSevM[1].toLowerCase() === "off"
                ? 0
                : standaloneSevM[1].toLowerCase() === "warn"
                  ? 1
                  : 2;
            const bucket = isDel ? removedCustomSevs : addedCustomSevs;
            const list = bucket.get(currentFile) ?? [];
            list.push({ sev, justified: hasProvenance });
            bucket.set(currentFile, list);
          }
        }
      }
    }

    if (isAdd && !isSecretScanIgnored(currentFile) && !isTestFile(currentFile)) {
      const secretKind = detectSecretKind(body);
      if (secretKind) {
        findings.push({
          severity: "FAIL",
          kind: "secret-detected",
          file: currentFile,
          message: `${currentFile}: possible secret/credential added (${secretKind}). Remove it (redacted), rotate if real, and load via environment variables.`,
        });
      }
    }

    if (isAdd && !isDocOrConfigIgnored(currentFile) && !isTestFile(currentFile)) {
      const trimmed = body.trim();
      const isStringLiteralRuleDef =
        /^["'`].*["'`]\s*,?$/.test(trimmed) ||
        /^(?:const|let|var)\s+[A-Z0-9_]+(?:_RE)?\s*=\s*(?:\/|new\s+RegExp\s*\()/.test(trimmed);
      const supM = !isStringLiteralRuleDef ? body.match(SUPPRESSION_RE) : null;
      if (supM && !hasSuppressionProvenance(body, allowTicketId)) {
        findings.push({
          severity: "FAIL",
          kind: "bare-suppression",
          file: currentFile,
          message: allowTicketId
            ? `${currentFile}: added bare suppression '${supM[0].trim()}' without an https:// issue URL or ticket id. Fix the root cause instead of silencing checks.`
            : `${currentFile}: added bare suppression '${supM[0].trim()}' without an https:// issue URL. Fix the root cause instead of silencing checks.`,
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

  const provenanceHint = allowTicketId ? "an https:// issue URL or ticket id" : "an https:// issue URL";

  for (const [mapKey, before] of removedRules.entries()) {
    const after = addedRules.get(mapKey);
    const justified = after?.justified || justifiedLines.has(`${before.file}::rule::${before.rule}`);
    if (justified) continue;
    if (!after) {
      if (before.sev === 0) continue;
      findings.push({
        severity: "FAIL",
        kind: "rule-removed",
        file: before.file,
        message: `${before.file}: rule '${before.rule}' was removed or commented out (was '${severityLabel(before.sev)}'). Keep existing rules locked or justify with ${provenanceHint}.`,
      });
    } else if (after.sev === 0 && before.sev > 0) {
      findings.push({
        severity: "FAIL",
        kind: "rule-disabled",
        file: before.file,
        message: `${before.file}: rule '${before.rule}' was disabled ('${severityLabel(before.sev)}' -> 'off'). Keep existing rules locked or justify with ${provenanceHint}.`,
      });
    } else if (after.sev < before.sev) {
      findings.push({
        severity: "FAIL",
        kind: "rule-downgraded",
        file: before.file,
        message: `${before.file}: rule '${before.rule}' was downgraded ('${severityLabel(before.sev)}' -> '${severityLabel(after.sev)}'). Keep existing rules locked or justify with ${provenanceHint}.`,
      });
    }
  }

  // Catch brand-new rule overrides that explicitly disable a rule without justification
  for (const [mapKey, after] of addedRules.entries()) {
    if (removedRules.has(mapKey) || after.justified) continue;
    if (after.sev === 0 && !justifiedLines.has(`${after.file}::rule::${after.rule}`)) {
      // Allow disabling a core rule when a namespaced replacement (e.g. ui-guardrails/no-implied-eval)
      // is actively enabled in the same file diff (standard ESLint / guard-ai init pattern).
      const hasNamespacedReplacement =
        !after.rule.includes("/") &&
        [...addedRules.values()].some(
          (other) =>
            other.file === after.file &&
            other.sev > 0 &&
            other.rule.endsWith(`/${after.rule}`),
        );
      if (hasNamespacedReplacement) continue;
      findings.push({
        severity: "FAIL",
        kind: "rule-disabled",
        file: after.file,
        message: `${after.file}: rule '${after.rule}' was set to 'off' without ${provenanceHint}.`,
      });
    }
  }

  for (const [mapKey, before] of removedCustomIds.entries()) {
    const after = addedCustomIds.get(mapKey);
    const justified = after?.justified || justifiedLines.has(`${before.file}::id::${before.id}`);
    if (justified) continue;
    if (!after) {
      findings.push({
        severity: "FAIL",
        kind: "rule-removed",
        file: before.file,
        message: `${before.file}: customRule/boundary '${before.id}' was removed or commented out. Keep existing rules locked or justify with ${provenanceHint}.`,
      });
    } else if (after.sev === 0 && before.sev > 0) {
      findings.push({
        severity: "FAIL",
        kind: "rule-disabled",
        file: before.file,
        message: `${before.file}: customRule/boundary '${before.id}' was disabled. Keep existing rules locked or justify with ${provenanceHint}.`,
      });
    } else if (after.sev < before.sev) {
      findings.push({
        severity: "FAIL",
        kind: "rule-downgraded",
        file: before.file,
        message: `${before.file}: customRule/boundary '${before.id}' was downgraded ('${severityLabel(before.sev)}' -> '${severityLabel(after.sev)}'). Keep existing rules locked or justify with ${provenanceHint}.`,
      });
    }
  }

  for (const [file, removedList] of removedCustomSevs.entries()) {
    const addedList = addedCustomSevs.get(file) ?? [];
    for (let i = 0; i < Math.min(removedList.length, addedList.length); i += 1) {
      const before = removedList[i];
      const after = addedList[i];
      if (after.justified) continue;
      if (after.sev === 0 && before.sev > 0) {
        findings.push({
          severity: "FAIL",
          kind: "rule-disabled",
          file,
          message: `${file}: rule severity was disabled ('${severityLabel(before.sev)}' -> 'off'). Keep existing rules locked or justify with ${provenanceHint}.`,
        });
      } else if (after.sev < before.sev) {
        findings.push({
          severity: "FAIL",
          kind: "rule-downgraded",
          file,
          message: `${file}: rule severity was downgraded ('${severityLabel(before.sev)}' -> '${severityLabel(after.sev)}'). Keep existing rules locked or justify with ${provenanceHint}.`,
        });
      }
    }
  }

  for (const [file, stat] of assertStats.entries()) {
    const consolidatedToDeep = stat.added > 0 && stat.deepAdded > stat.deepRemoved;
    if (stat.removed > stat.added && !consolidatedToDeep) {
      const delta = stat.removed - stat.added;
      findings.push({
        severity: "WARN",
        kind: "weakened-assertions",
        file,
        message: `${file}: net loss of ${delta} assertion line(s) (-${stat.removed} / +${stat.added}) — confirm tests were not weakened.`,
      });
    }
    if (stat.testBlocksAdded > 0 && stat.added === 0 && stat.removed === 0) {
      findings.push({
        severity: "WARN",
        kind: "empty-test",
        file,
        message: `${file}: added ${stat.testBlocksAdded} test block(s) with no assertions in diff — verify the test actually asserts behavior.`,
      });
    } else if (stat.added > 0 && stat.weakAdded === stat.added) {
      findings.push({
        severity: "WARN",
        kind: "weak-assertion",
        file,
        message: `${file}: all ${stat.added} added assertion line(s) are weak/tautological (e.g. toBeDefined/toBeTruthy/toBeFalsy/not.toThrow or literal self-comparison) — assert specific behavior instead.`,
      });
    }
  }

  return findings;
}

function runGit(root, args, extra = {}) {
  return spawnSync("git", ["-c", "core.quotepath=false", ...args], {
    cwd: root,
    encoding: "utf8",
    ...extra,
  });
}

function gitErrorResult(start, message, baseLabel = null) {
  const suffix = baseLabel ? `, base=${baseLabel}` : "";
  return {
    findings: [{ severity: "FAIL", kind: "integrity-git-error", file: ".git", message }],
    fail: 1,
    warn: 0,
    exitCode: 1,
    text: [`FAIL  integrity (${Date.now() - start}ms${suffix}) — 1 fail, 0 warn`, `  FAIL  ${message}`].join("\n"),
  };
}

function isCommitRef(root, ref) {
  return runGit(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).status === 0;
}

function isShallowRepo(root) {
  return (runGit(root, ["rev-parse", "--is-shallow-repository"]).stdout ?? "").trim() === "true";
}

function isInsideWorkspace(root, workspaceDir) {
  if (!workspaceDir) return true;
  const rel = path.relative(path.resolve(workspaceDir), path.resolve(root));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function isNonZeroSha(sha) {
  return typeof sha === "string" && /^[0-9a-f]{40}$/i.test(sha) && !/^0+$/.test(sha);
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function pickBranchRef(root, rawBranch, source) {
  const branch = String(rawBranch ?? "").trim().replace(/^refs\/heads\//, "");
  if (!branch) return null;
  if (isCommitRef(root, `origin/${branch}`)) return { ref: `origin/${branch}`, source };
  if (isCommitRef(root, branch)) return { ref: branch, source };
  return { ref: `origin/${branch}`, source };
}

/**
 * Detect a CI pull-request or push base ref for `root`, guarded by the CI
 * workspace path so tests running in temp dirs are not hijacked by CI env vars.
 */
export function detectCiBaseRef(root, env = process.env) {
  if (env.GITHUB_ACTIONS === "true") {
    if (env.GITHUB_WORKSPACE && !isInsideWorkspace(root, env.GITHUB_WORKSPACE)) return null;
    if (env.GITHUB_BASE_REF?.trim()) {
      const branch = env.GITHUB_BASE_REF.trim();
      if (isCommitRef(root, `origin/${branch}`)) return { ref: `origin/${branch}`, source: "GITHUB_BASE_REF" };
      if (isCommitRef(root, branch)) return { ref: branch, source: "GITHUB_BASE_REF" };
      const ev = env.GITHUB_EVENT_PATH ? readJsonSafe(env.GITHUB_EVENT_PATH) : null;
      if (isNonZeroSha(ev?.pull_request?.base?.sha) && isCommitRef(root, ev.pull_request.base.sha)) {
        return { ref: ev.pull_request.base.sha, source: "GITHUB_EVENT_PATH" };
      }
      return { ref: `origin/${branch}`, source: "GITHUB_BASE_REF" };
    }
    if (env.GITHUB_EVENT_PATH) {
      const ev = readJsonSafe(env.GITHUB_EVENT_PATH);
      if (isNonZeroSha(ev?.before)) return { ref: ev.before, source: "GITHUB_EVENT_PATH" };
    }
  }

  if (env.GITLAB_CI === "true") {
    if (env.CI_PROJECT_DIR && !isInsideWorkspace(root, env.CI_PROJECT_DIR)) return null;
    if (isNonZeroSha(env.CI_MERGE_REQUEST_DIFF_BASE_SHA)) {
      return { ref: env.CI_MERGE_REQUEST_DIFF_BASE_SHA, source: "CI_MERGE_REQUEST_DIFF_BASE_SHA" };
    }
    if (env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME?.trim()) {
      return pickBranchRef(root, env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME, "CI_MERGE_REQUEST_TARGET_BRANCH_NAME");
    }
    if (isNonZeroSha(env.CI_COMMIT_BEFORE_SHA)) {
      return { ref: env.CI_COMMIT_BEFORE_SHA, source: "CI_COMMIT_BEFORE_SHA" };
    }
  }

  if (env.SYSTEM_PULLREQUEST_TARGETBRANCH?.trim()) {
    return pickBranchRef(root, env.SYSTEM_PULLREQUEST_TARGETBRANCH, "SYSTEM_PULLREQUEST_TARGETBRANCH");
  }

  if (env.BITBUCKET_PR_DESTINATION_BRANCH?.trim()) {
    if (env.BITBUCKET_CLONE_DIR && !isInsideWorkspace(root, env.BITBUCKET_CLONE_DIR)) return null;
    return pickBranchRef(root, env.BITBUCKET_PR_DESTINATION_BRANCH, "BITBUCKET_PR_DESTINATION_BRANCH");
  }

  if (
    env.BUILDKITE_PULL_REQUEST &&
    env.BUILDKITE_PULL_REQUEST !== "false" &&
    env.BUILDKITE_PULL_REQUEST_BASE_BRANCH?.trim()
  ) {
    return pickBranchRef(root, env.BUILDKITE_PULL_REQUEST_BASE_BRANCH, "BUILDKITE_PULL_REQUEST_BASE_BRANCH");
  }

  return null;
}

const MAX_UNTRACKED_BYTES = 2 * 1024 * 1024;

function buildUntrackedDiffChunk(root, normRel) {
  const abs = path.join(root, normRel);
  let stat;
  try {
    stat = fs.lstatSync(abs);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size === 0 || stat.size > MAX_UNTRACKED_BYTES) return null;
  const buf = fs.readFileSync(abs);
  if (buf.includes(0)) return null;
  const text = buf.toString("utf8");
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  if (!lines.length) return null;
  return [
    `diff --git a/${normRel} b/${normRel}`,
    "--- /dev/null",
    `+++ b/${normRel}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
  ].join("\n");
}

export function runIntegrity(root, options = {}) {
  const start = Date.now();
  const staged = Boolean(options?.staged);
  const explicitBase = staged ? null : options?.base;
  const env = options?.env ?? process.env;

  if (!staged && explicitBase !== undefined && explicitBase !== null && String(explicitBase).trim() === "") {
    return gitErrorResult(start, "--base requires a non-empty git ref");
  }

  const gitCheck = runGit(root, ["rev-parse", "--is-inside-work-tree"]);
  if (gitCheck.error || gitCheck.status !== 0) {
    if (explicitBase) {
      return gitErrorResult(start, `cannot compare against --base '${explicitBase}': not a git worktree`, explicitBase);
    }
    return {
      findings: [],
      fail: 0,
      warn: 0,
      exitCode: 0,
      text: `PASS  integrity (${Date.now() - start}ms) — not a git worktree (skipped)`,
    };
  }

  const ciBase = staged || explicitBase ? null : detectCiBaseRef(root, env);
  const baseRef = staged ? null : (explicitBase ? String(explicitBase).trim() : (ciBase?.ref ?? null));

  let diff;
  if (staged) {
    diff = runGit(root, ["diff", "--cached", "--unified=0", "--no-color"], {
      maxBuffer: 16 * 1024 * 1024,
    });
    if (diff.error || diff.status !== 0) {
      const reason = (diff.error?.message || diff.stderr || `exit ${diff.status}`).trim();
      return gitErrorResult(start, `git diff --cached failed: ${reason}`);
    }
  } else if (baseRef) {
    if (!isCommitRef(root, baseRef)) {
      if (isShallowRepo(root)) {
        return gitErrorResult(
          start,
          `base ref '${baseRef}' not found (shallow clone). Fetch full history (e.g. actions/checkout with fetch-depth: 0, or git fetch origin ${baseRef}).`,
          baseRef,
        );
      }
      return gitErrorResult(
        start,
        `base ref '${baseRef}' not found. Fetch it or pass a valid --base <ref>.`,
        baseRef,
      );
    }
    if (!isCommitRef(root, "HEAD")) {
      return gitErrorResult(start, `HEAD does not point to a commit; cannot compare against base '${baseRef}'.`, baseRef);
    }
    const mb = runGit(root, ["merge-base", baseRef, "HEAD"]);
    if (mb.error || mb.status !== 0 || !(mb.stdout ?? "").trim()) {
      if (isShallowRepo(root)) {
        return gitErrorResult(
          start,
          `cannot compute merge-base between '${baseRef}' and HEAD in a shallow clone. Fetch full history (e.g. actions/checkout with fetch-depth: 0, or git fetch --unshallow).`,
          baseRef,
        );
      }
      const reason = (mb.error?.message || mb.stderr || "no common ancestor").trim();
      return gitErrorResult(start, `cannot compute merge-base between '${baseRef}' and HEAD: ${reason}`, baseRef);
    }
    diff = runGit(root, ["diff", mb.stdout.trim(), "--unified=0", "--no-color"], {
      maxBuffer: 16 * 1024 * 1024,
    });
    if (diff.error || diff.status !== 0) {
      const reason = (diff.error?.message || diff.stderr || `exit ${diff.status}`).trim();
      return gitErrorResult(start, `git diff failed against '${baseRef}': ${reason}`, baseRef);
    }
  } else {
    const headCheck = runGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
    const diffArgs =
      headCheck.status === 0
        ? ["diff", "HEAD", "--unified=0", "--no-color"]
        : ["diff", "--cached", "--unified=0", "--no-color"];
    diff = runGit(root, diffArgs, { maxBuffer: 16 * 1024 * 1024 });
    if (diff.error || diff.status !== 0) {
      const reason = (diff.error?.message || diff.stderr || `exit ${diff.status}`).trim();
      return gitErrorResult(start, `git diff failed: ${reason}`);
    }
  }

  const diffFiles = new Set();
  const touchedCpp = new Set();
  for (const rawLine of String(diff.stdout ?? "").split(/\r?\n/)) {
    if (!rawLine.startsWith("+++ ")) continue;
    const target = rawLine.slice(4).trim();
    if (target === "/dev/null") continue;
    const rel = target.replace(/^b\//, "");
    diffFiles.add(rel);
    if (isCppPath(rel)) touchedCpp.add(rel);
  }

  const ls = staged
    ? { status: 0, stdout: "" }
    : runGit(root, ["ls-files", "--others", "--exclude-standard", "-z"], {
        maxBuffer: 16 * 1024 * 1024,
      });
  if (ls.error || ls.status !== 0) {
    const reason = (ls.error?.message || ls.stderr || `exit ${ls.status}`).trim();
    return gitErrorResult(start, `git ls-files failed: ${reason}`, baseRef);
  }

  const untrackedChunks = [];
  for (const rel of (ls.stdout ?? "").split("\0")) {
    if (!rel) continue;
    const normRel = rel.replace(/\\/g, "/");
    if (normRel === ".guardrails" || normRel.startsWith(".guardrails/")) continue;
    if (normRel === "node_modules" || normRel.startsWith("node_modules/") || normRel.includes("/node_modules/")) continue;
    if (diffFiles.has(normRel)) continue;
    if (!isTestFile(normRel) && !isCoverageFile(normRel) && !isCppPath(normRel) && isDocOrConfigIgnored(normRel)) {
      continue;
    }
    const chunk = buildUntrackedDiffChunk(root, normRel);
    if (!chunk) continue;
    untrackedChunks.push(chunk);
    if (isCppPath(normRel)) touchedCpp.add(normRel);
  }

  const combinedDiff = [diff.stdout ?? "", ...untrackedChunks].filter(Boolean).join("\n");
  const findings = analyzeDiffIntegrity(combinedDiff, { allowTicketId: Boolean(options?.allowTicketId) });

  const inCi =
    env.CI === "true" ||
    env.CI === "1" ||
    env.GITHUB_ACTIONS === "true" ||
    env.GITLAB_CI === "true" ||
    env.BUILDKITE === "true" ||
    env.TF_BUILD === "True" ||
    Boolean(env.bamboo_buildNumber) ||
    Boolean(env.BITBUCKET_BUILD_NUMBER) ||
    Boolean(env.JENKINS_URL);
  if (!baseRef && inCi) {
    const strictCi = Boolean(options?.strictCi);
    findings.push({
      severity: strictCi ? "FAIL" : "WARN",
      kind: "ci-base-missing",
      file: ".git",
      message: strictCi
        ? "CI environment detected with no base commit and integrity.strictCi=true — pass `--base origin/<branch>` or configure `integrity.base` in guard.config.mjs."
        : "CI environment detected with no base commit — only uncommitted changes were checked. Pass `--base origin/<branch>` or set `integrity.base` in guard.config.mjs to catch committed test tampering.",
    });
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
  const baseSuffix = baseRef ? `, base=${baseRef}` : "";
  const header = `${status}  integrity (${Date.now() - start}ms${baseSuffix}) — ${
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
