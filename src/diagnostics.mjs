import path from "node:path";

/**
 * Normalize ESLint and Oxlint rule IDs into a single canonical format:
 * - `ui-guardrails(foo)` -> `ui-guardrails/foo`
 * - `eslint(no-eval)` -> `no-eval`
 * - `ui-guardrails/foo` -> `ui-guardrails/foo`
 */
export function normalizeRuleId(raw) {
  if (!raw || typeof raw !== "string") return null;
  const parenMatch = raw.match(/^([^()]+)\(([^()]+)\)$/);
  if (parenMatch) {
    const [, ns, name] = parenMatch;
    if (ns === "eslint") return name;
    return `${ns}/${name}`;
  }
  return raw;
}

export function normalizeSeverity(raw) {
  if (raw === 2) return "error";
  if (raw === 1) return "warn";
  const s = String(raw ?? "").toLowerCase();
  if (s === "error" || s === "deny" || s === "fail" || s === "2") return "error";
  return "warn";
}

function toRelPosix(root, filePath, baseDir = root) {
  if (!filePath || typeof filePath !== "string") return "";
  const abs = path.isAbsolute(filePath) ? filePath : path.resolve(baseDir, filePath);
  const rel = path.relative(root, abs);
  return rel.replace(/\\/g, "/").replace(/^\.\//, "");
}

/**
 * Normalize ESLint `LintResult[]` into canonical `Diagnostic[]`.
 */
export function normalizeEslintResults(root, eslintResults) {
  const diagnostics = [];
  if (!Array.isArray(eslintResults)) return diagnostics;
  for (const fileResult of eslintResults) {
    const file = toRelPosix(root, fileResult?.filePath);
    for (const msg of fileResult?.messages ?? []) {
      const ruleId = normalizeRuleId(msg.ruleId) ?? (msg.fatal ? "parse-error" : "eslint");
      const severity = msg.fatal ? "error" : normalizeSeverity(msg.severity);
      diagnostics.push({
        ruleId,
        severity,
        file,
        line: typeof msg.line === "number" ? msg.line : null,
        column: typeof msg.column === "number" ? msg.column : null,
        message: String(msg.message ?? ""),
      });
    }
  }
  return diagnostics;
}

/**
 * Normalize Oxlint / `vp lint --format=json` output into `{ numberOfFiles, diagnostics }`.
 * Guards against empty or missing `labels` arrays on file-level diagnostics.
 */
export function normalizeOxlintReport(root, report, cwd = root) {
  const rawDiagnostics = Array.isArray(report?.diagnostics) ? report.diagnostics : [];
  const numberOfFiles =
    typeof report?.number_of_files === "number" && Number.isFinite(report.number_of_files)
      ? report.number_of_files
      : null;
  const diagnostics = [];
  for (const d of rawDiagnostics) {
    if (!d || typeof d !== "object") continue;
    const ruleId = normalizeRuleId(d.code) ?? "oxlint";
    const severity = normalizeSeverity(d.severity);
    const file = toRelPosix(root, d.filename, cwd);
    const firstSpan = Array.isArray(d.labels) && d.labels.length > 0 ? d.labels[0]?.span : null;
    diagnostics.push({
      ruleId,
      severity,
      file,
      line: typeof firstSpan?.line === "number" ? firstSpan.line : null,
      column: typeof firstSpan?.column === "number" ? firstSpan.column : null,
      message: String(d.message ?? ""),
    });
  }
  return { numberOfFiles, diagnostics };
}

/**
 * Build a baseline count map from normalized diagnostics (shared by ESLint & Oxlint).
 */
export function buildBaselineMapFromDiagnostics(diagnostics) {
  const files = {};
  let total = 0;
  for (const d of diagnostics ?? []) {
    if (!d?.ruleId || !d.file) continue;
    if (d.ruleId === "eslint" || d.ruleId === "oxlint" || d.ruleId === "parse-error") continue;
    if (d.severity !== "error" && d.severity !== "warn") continue;
    if (!files[d.file]) files[d.file] = {};
    files[d.file][d.ruleId] = (files[d.file][d.ruleId] ?? 0) + 1;
    total += 1;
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

/**
 * Convert normalized diagnostics to telemetry rule entries for burn-in logging.
 */
export function diagnosticsToTelemetryRules(diagnostics) {
  return (diagnostics ?? []).map((d) => ({
    ruleId: d.ruleId,
    severity: d.severity,
    file: d.file,
  }));
}

/**
 * Convert `runIntegrity()` findings into canonical telemetry/rule entries.
 */
export function integrityFindingsToRules(findings) {
  return (Array.isArray(findings) ? findings : []).map((f) => ({
    ruleId: f?.kind ?? "integrity",
    severity: normalizeSeverity(f?.severity),
    file: typeof f?.file === "string" ? f.file : "",
  }));
}

/**
 * Normalize heterogeneous finding objects (lint, integrity, verify-deps, doctor, typecheck)
 * into the canonical CLI `--json` finding shape.
 */
export function normalizeFinding(f) {
  const severity = normalizeSeverity(f?.severity ?? f?.status);
  const ruleId = String(f?.ruleId ?? f?.rule ?? f?.kind ?? f?.label ?? f?.name ?? "guard-ai");
  const file = typeof f?.file === "string" ? f.file : "";
  const out = { ruleId, severity, file };
  if (Number.isInteger(f?.line) && f.line > 0) out.line = f.line;
  const msg = f?.message ?? f?.reason ?? f?.detail;
  if (typeof msg === "string" && msg.length > 0) out.message = msg;
  return out;
}

/**
 * Format a command result and its findings as the canonical `--json` CLI payload.
 */
export function formatJsonResult(command, res, findings) {
  const list = (Array.isArray(findings) ? findings : []).map(normalizeFinding);
  const rawFail = list.filter((f) => f.severity === "error").length;
  const warn = list.filter((f) => f.severity === "warn").length;
  const baselined = typeof res?.baselined === "number" ? res.baselined : undefined;
  const fail =
    typeof res?.fail === "number"
      ? res.fail
      : res?.exitCode === 0
        ? 0
        : rawFail || 1;
  const summary = {
    fail,
    warn,
    ...(baselined !== undefined ? { baselined } : {}),
  };
  return JSON.stringify(
    {
      command,
      ok: res.exitCode === 0,
      exitCode: res.exitCode,
      summary,
      findings: list,
    },
    null,
    2,
  );
}

/**
 * Format normalized diagnostics cleanly for CLI output.
 */
export function formatDiagnostics(diagnostics) {
  if (!Array.isArray(diagnostics) || diagnostics.length === 0) return "";
  return diagnostics
    .map((d) => {
      const loc = d.line ? `${d.file}:${d.line}${d.column ? `:${d.column}` : ""}` : d.file;
      return `  ${d.severity === "error" ? "error" : "warn "}  ${d.ruleId}  ${loc}  ${d.message}`;
    })
    .join("\n");
}
