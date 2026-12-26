import fs from "node:fs";
import path from "node:path";

export const BASELINE_REL = path.join(".guardrails", "baseline.json");

export function baselinePath(root) {
  return path.join(root, BASELINE_REL);
}

/**
 * Counts ESLint messages by relative file path and ruleId:
 * `{ [relPath]: { [ruleId]: count } }`
 */
export function buildBaselineMap(root, eslintResults) {
  const files = {};
  let total = 0;
  for (const fileResult of eslintResults) {
    const rel = path.relative(root, fileResult.filePath).split(path.sep).join("/");
    for (const msg of fileResult.messages ?? []) {
      if (!msg.ruleId || msg.severity < 1) continue;
      if (!files[rel]) files[rel] = {};
      files[rel][msg.ruleId] = (files[rel][msg.ruleId] ?? 0) + 1;
      total += 1;
    }
  }
  const sortedFiles = {};
  for (const key of Object.keys(files).sort()) {
    const ruleMap = {};
    for (const r of Object.keys(files[key]).sort()) {
      ruleMap[r] = files[key][r];
    }
    sortedFiles[key] = ruleMap;
  }
  return { version: 1, total, files: sortedFiles };
}

export function saveBaseline(root, baseline) {
  const abs = baselinePath(root);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, JSON.stringify(baseline, null, 2) + "\n");
  return abs;
}

export function loadBaseline(root) {
  const abs = baselinePath(root);
  if (!fs.existsSync(abs)) return null;
  try {
    return JSON.parse(fs.readFileSync(abs, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Compares current ESLint results against a committed baseline.
 * New violations (or count increases) are returned in `regressions`.
 * Reduced counts are returned in `improved`.
 */
export function compareAgainstBaseline(baseline, current) {
  const regressions = [];
  const improved = [];
  const baseFiles = baseline?.files ?? {};
  const curFiles = current?.files ?? {};

  for (const [file, rules] of Object.entries(curFiles)) {
    for (const [rule, count] of Object.entries(rules)) {
      const prev = baseFiles[file]?.[rule] ?? 0;
      if (count > prev) {
        regressions.push({ file, rule, prev, count, delta: count - prev });
      }
    }
  }

  for (const [file, rules] of Object.entries(baseFiles)) {
    for (const [rule, prev] of Object.entries(rules)) {
      const count = curFiles[file]?.[rule] ?? 0;
      if (count < prev) {
        improved.push({ file, rule, prev, count, delta: prev - count });
      }
    }
  }

  return { regressions, improved, ok: regressions.length === 0 };
}

export function summarizeByRule(baseline) {
  const counts = new Map();
  for (const rules of Object.values(baseline?.files ?? {})) {
    for (const [rule, count] of Object.entries(rules)) {
      counts.set(rule, (counts.get(rule) ?? 0) + count);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

export function formatBaselineSummary(baseline) {
  const byRule = summarizeByRule(baseline);
  if (!byRule.length) {
    return `baseline saved: 0 legacy violations (${BASELINE_REL})`;
  }
  const lines = [
    `baseline saved: ${baseline.total} legacy violation(s) across ${Object.keys(baseline.files).length} file(s) -> ${BASELINE_REL}`,
    "",
    "Refactor backlog (by rule):",
    ...byRule.map(([rule, count]) => `  ${String(count).padStart(4)}  ${rule}`),
    "",
    "New violations will fail `gai lint` / `gai check`. After refactoring, re-run `gai baseline` to shrink the debt.",
  ];
  return lines.join("\n");
}
