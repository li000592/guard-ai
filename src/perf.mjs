import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const PERF_BASELINE_REL = ".guardrails/perf-baseline.json";
export const DEFAULT_MAX_REGRESSION_PCT = 10;

export function loadPerfBaseline(root) {
  const abs = path.join(root, PERF_BASELINE_REL);
  if (!fs.existsSync(abs)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(abs, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function savePerfBaseline(root, metrics) {
  const abs = path.join(root, PERF_BASELINE_REL);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const payload = {
    version: 1,
    updatedAt: new Date().toISOString(),
    metrics,
  };
  fs.writeFileSync(abs, JSON.stringify(payload, null, 2) + "\n");
  return payload;
}

export function parsePerfMetricsJson(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) throw new Error("perf command produced empty output (expected JSON object of numeric metrics)");
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    let found = null;
    for (let i = 0; i < trimmed.length; i += 1) {
      if (trimmed[i] !== "{") continue;
      if (i > 0 && trimmed[i - 1] !== "\n" && trimmed[i - 1] !== "\r" && trimmed[i - 1] !== " " && trimmed[i - 1] !== "\t") continue;
      try {
        found = JSON.parse(trimmed.slice(i));
        break;
      } catch {
        continue;
      }
    }
    if (found === null) throw new Error("perf output is not valid JSON");
    parsed = found;
  }
  const source =
    parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.metrics && typeof parsed.metrics === "object"
      ? parsed.metrics
      : parsed;
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    throw new Error("perf JSON must be an object mapping metric names to finite numbers");
  }
  /** @type {Record<string, number>} */
  const metrics = {};
  for (const [k, v] of Object.entries(source)) {
    if (typeof v === "number" && Number.isFinite(v)) {
      metrics[k] = v;
    }
  }
  if (Object.keys(metrics).length === 0) {
    throw new Error("perf JSON contained no numeric metrics");
  }
  return metrics;
}

export function evaluatePerfMetrics(current, { baseline = null, budgets = {}, defaultMaxRegressionPct = DEFAULT_MAX_REGRESSION_PCT } = {}) {
  const baseMetrics = baseline?.metrics && typeof baseline.metrics === "object" ? baseline.metrics : {};
  const rows = [];
  const findings = [];
  let fail = 0;
  let warn = 0;

  for (const [name, value] of Object.entries(current).sort(([a], [b]) => a.localeCompare(b))) {
    const budget = budgets && typeof budgets === "object" && budgets[name] && typeof budgets[name] === "object"
      ? budgets[name]
      : {};
    const baseVal = typeof baseMetrics[name] === "number" && Number.isFinite(baseMetrics[name]) ? baseMetrics[name] : null;
    const maxBudget = typeof budget.max === "number" && Number.isFinite(budget.max) ? budget.max : null;
    const maxRegPct =
      typeof budget.maxRegressionPct === "number" && Number.isFinite(budget.maxRegressionPct)
        ? budget.maxRegressionPct
        : defaultMaxRegressionPct;

    let deltaPct = null;
    if (baseVal !== null && baseVal > 0) {
      deltaPct = ((value - baseVal) / baseVal) * 100;
    }

    const reasons = [];
    if (maxBudget !== null && value > maxBudget) {
      reasons.push(`exceeds budget ${maxBudget} (got ${value})`);
    }
    if (deltaPct !== null && deltaPct > maxRegPct) {
      reasons.push(`regressed +${deltaPct.toFixed(1)}% > +${maxRegPct}% (${baseVal} -> ${value})`);
    } else if (baseVal === 0 && value > 0 && maxBudget === null) {
      reasons.push(`regressed from baseline 0 -> ${value}`);
    }

    const status = reasons.length > 0 ? "FAIL" : "PASS";
    if (status === "FAIL") {
      fail += 1;
      findings.push({
        ruleId: `perf/${name}`,
        severity: "error",
        file: PERF_BASELINE_REL,
        message: `${name}: ${reasons.join("; ")}`,
      });
    }
    rows.push({
      name,
      value,
      baseline: baseVal,
      deltaPct: deltaPct === null ? null : Number(deltaPct.toFixed(2)),
      max: maxBudget,
      maxRegressionPct: maxRegPct,
      status,
      reason: reasons.join("; "),
    });
  }

  const lines = rows.map((r) => {
    const baseStr = r.baseline === null ? "no baseline" : `base=${r.baseline}`;
    const deltaStr = r.deltaPct === null ? "" : ` (${r.deltaPct >= 0 ? "+" : ""}${r.deltaPct.toFixed(1)}%)`;
    const budgetStr = r.max === null ? "" : ` budget<=${r.max}`;
    const tail = r.reason ? ` — ${r.reason}` : "";
    return `${r.status.padEnd(4)}  ${r.name}: ${r.value} [${baseStr}${deltaStr}${budgetStr}]${tail}`;
  });
  const summary = `perf: ${fail ? "FAIL" : "PASS"} (${fail} fail, ${warn} warn, ${rows.length} metric(s))`;
  return {
    ok: fail === 0,
    exitCode: fail === 0 ? 0 : 1,
    fail,
    warn,
    rows,
    findings,
    text: [...lines, summary].join("\n"),
  };
}

export function runPerf(root, { cfg = /** @type {any} */ ({}), inputPath = null, update = false, metrics = null } = {}) {
  let current = metrics;
  if (!current) {
    if (inputPath) {
      const abs = path.resolve(root, inputPath);
      if (!fs.existsSync(abs)) {
        return {
          ok: false,
          exitCode: 1,
          fail: 1,
          warn: 0,
          rows: [],
          findings: [{ ruleId: "perf/missing-input", severity: "error", file: inputPath, message: `input file not found: ${inputPath}` }],
          text: `FAIL  perf — input file not found: ${inputPath}`,
        };
      }
      current = parsePerfMetricsJson(fs.readFileSync(abs, "utf8"));
    } else {
      const perfCmd = typeof cfg?.verify?.perfCmd === "string" ? cfg.verify.perfCmd.trim() : "";
      if (!perfCmd) {
        return {
          ok: false,
          exitCode: 1,
          fail: 1,
          warn: 0,
          rows: [],
          findings: [
            {
              ruleId: "perf/unconfigured",
              severity: "error",
              file: "guard.config.mjs",
              message: "verify.perfCmd is not configured and no --input JSON was provided",
            },
          ],
          text: "FAIL  perf — set verify.perfCmd in guard.config.mjs (must print JSON metrics) or pass --input <metrics.json>.",
        };
      }
      const res = spawnSync(perfCmd, { cwd: root, shell: true, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
      if (res.status !== 0) {
        const msg = ((res.stderr ?? "") + "\n" + (res.stdout ?? "")).trim() || `exit ${res.status ?? "unknown"}`;
        return {
          ok: false,
          exitCode: 1,
          fail: 1,
          warn: 0,
          rows: [],
          findings: [{ ruleId: "perf/cmd-failed", severity: "error", file: "", message: msg }],
          text: `FAIL  perf — verify.perfCmd failed\n${msg}`,
        };
      }
      current = parsePerfMetricsJson(res.stdout ?? "");
    }
  }

  if (update) {
    savePerfBaseline(root, current);
    const lines = Object.entries(current)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `  ${k}: ${v}`);
    return {
      ok: true,
      exitCode: 0,
      fail: 0,
      warn: 0,
      updated: true,
      metrics: current,
      rows: [],
      findings: [],
      text: [`PASS  perf baseline saved -> ${PERF_BASELINE_REL}`, ...lines].join("\n"),
    };
  }

  const baseline = loadPerfBaseline(root);
  const budgets = cfg?.verify?.perfBudgets ?? {};
  const evaluated = evaluatePerfMetrics(current, { baseline, budgets });
  return { ...evaluated, updated: false, metrics: current, hasBaseline: Boolean(baseline) };
}
