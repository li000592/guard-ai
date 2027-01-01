import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { detect, exists, mergeUiDirs, readJson, resolveCapabilities } from "./detect.mjs";
import { loadUserConfig } from "./config.mjs";
import { buildEslintConfigObject } from "./eslint-config.mjs";
import { runCustomRules } from "./custom-rules.mjs";
import {
  BASELINE_REL,
  buildBaselineMapFromDiagnostics,
  compareAgainstBaseline,
  formatBaselineSummary,
  loadBaseline,
  saveBaseline,
  summarizeByRule,
} from "./baseline.mjs";
import {
  diagnosticsToTelemetryRules,
  formatDiagnostics,
  normalizeEslintResults,
} from "./diagnostics.mjs";
import { buildGuardrailsRules } from "./rules-preset.mjs";
import { findOxlintRunner, tryRunOxlintGuardrails, validateElectronLayoutPaths } from "./oxlint-gate.mjs";
import { collectChangedFiles } from "./git-workspace.mjs";
import { runDrogonLint } from "./drogon-lint.mjs";
import { runOpenWrtLint } from "./openwrt-lint.mjs";

const require = createRequire(import.meta.url);

export const MISSING_ESLINT_HINT =
  'Install optional peers (`npm i -D eslint @typescript-eslint/parser "typescript@<7"`) or configure Oxlint via `guard-ai/oxlint`.';

const UNKNOWN_RULE_DEF_RE = /^Definition for rule '.+' was not found\.?$/;
const COMPACT_DIAG_THRESHOLD = 15;
const COMPACT_BYTES_THRESHOLD = 4096;
const LAST_CHECK_LOG_REL = ".guardrails/last-check.log";
const TSC_ERR_RE = /^(.+?)(?:\((\d+),(\d+)\)|:(\d+):(\d+))\s*[:-]\s*error\s+(TS\d+):\s*(.+)$/;
const JS_FILE_RE = /\.(?:[cm]?[jt]sx?)$/i;
const CPP_FILE_RE = /\.(?:c|cc|cpp|cxx|h|hh|hpp|hxx|ipp|inl)$/i;

export function loadEslintModule(root) {
  try {
    return require("eslint");
  } catch {
    if (root) {
      const hostPkg = path.join(root, "package.json");
      if (exists(hostPkg)) {
        try {
          return createRequire(hostPkg)("eslint");
        } catch {
          return null;
        }
      }
    }
    return null;
  }
}

export function isUnknownRuleDisableMessage(msg) {
  return Boolean(msg && UNKNOWN_RULE_DEF_RE.test(String(msg.message ?? "")));
}

export function filterUnknownRuleDisableResults(results) {
  return results.map((fileRes) => {
    const messages = (fileRes.messages ?? []).filter((m) => !isUnknownRuleDisableMessage(m));
    if (messages.length === (fileRes.messages ?? []).length) return fileRes;
    const errorCount = messages.filter((m) => m.severity === 2).length;
    const warningCount = messages.filter((m) => m.severity === 1).length;
    const fatalErrorCount = messages.filter((m) => m.fatal).length;
    return { ...fileRes, messages, errorCount, warningCount, fatalErrorCount };
  });
}

function writeLastCheckLog(root, content) {
  try {
    const abs = path.join(root, LAST_CHECK_LOG_REL);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content + "\n");
    return LAST_CHECK_LOG_REL;
  } catch {
    return null;
  }
}

export function formatCompactDiagnosticsSummary(diagnostics, fullText = "") {
  if (!Array.isArray(diagnostics) || diagnostics.length === 0) return "";
  const byRule = new Map();
  const byDir = new Map();
  for (const d of diagnostics) {
    byRule.set(d.ruleId, (byRule.get(d.ruleId) ?? 0) + 1);
    const segs = String(d.file || "").split("/").filter(Boolean);
    const dir = segs.length > 1 ? segs.slice(0, Math.min(2, segs.length - 1)).join("/") : ".";
    byDir.set(dir, (byDir.get(dir) ?? 0) + 1);
  }
  const topRules = [...byRule.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8);
  const topDirs = [...byDir.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6);
  const lines = [
    `  summary: ${diagnostics.length} finding(s) across ${byDir.size} dir(s), ${byRule.size} rule(s)`,
    "  by rule: " + topRules.map(([r, n]) => `${r} (${n})`).join(", "),
    "  by dir:  " + topDirs.map(([d, n]) => `${d}/ (${n})`).join(", "),
  ];
  const sample = formatDiagnostics(diagnostics.slice(0, 5));
  if (sample) lines.push(sample);
  if (fullText) lines.push(`  full output: ${LAST_CHECK_LOG_REL}`);
  return lines.join("\n");
}

function formatExternalRepoLint(root, runner, cfg) {
  const start = Date.now();
  if (cfg?.lintCmd) {
    const res = spawnSync(cfg.lintCmd, { cwd: root, shell: true, encoding: "utf8" });
    const out = ((res.stdout ?? "") + (res.stderr ?? "")).trim();
    return {
      text: (res.status === 0 ? "PASS" : "FAIL") + `  ${cfg.lintCmd} (${Date.now() - start}ms)` + (out ? "\n" + out : ""),
      failed: res.status !== 0,
    };
  }
  if (!runner?.isVp) return null;
  const pkg = readJson(path.join(root, "package.json")) ?? {};
  const binExt = process.platform === "win32" ? ".cmd" : "";
  const vprBin = path.join(root, "node_modules", ".bin", "vpr" + binExt);
  const useVpr = Boolean(pkg.scripts?.lint) && exists(vprBin);
  const bin = useVpr ? vprBin : runner.bin;
  const label = useVpr ? "vpr lint" : "vp lint";
  const useShell = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(bin);
  const lint = spawnSync(bin, ["lint"], { cwd: root, encoding: "utf8", shell: useShell });
  const out = ((lint.stdout ?? "") + (lint.stderr ?? "")).trim();
  return {
    text: (lint.status === 0 ? "PASS" : "FAIL") + `  ${label} (${Date.now() - start}ms)` + (out ? "\n" + out : ""),
    failed: lint.status !== 0,
  };
}

/**
 * Resolve shared lint context (manifest, detected stack/dirs, capabilities, effective strictness & overrides).
 */
export async function resolveLintContext(root, options = {}) {
  const cfg =
    options?.userConfig !== undefined
      ? (options.userConfig ?? {})
      : ((await loadUserConfig(root)).config ?? {});
  const manifest = readJson(path.join(root, ".guardrails", "manifest.json"));
  const info = detect(root, cfg.stack ?? manifest?.stack ?? null, { uiDir: cfg.uiDir, cppDir: cfg.cppDir });
  info.dirs = mergeUiDirs(info.dirs, cfg);
  const caps = resolveCapabilities(info, cfg);
  const strictReact = cfg.strictReact !== undefined ? Boolean(cfg.strictReact) : Boolean(manifest?.strictReact);
  const strict = Boolean(cfg.strict);
  const explanatoryComments = Boolean(cfg.explanatoryComments);
  return { cfg, manifest, info, caps, strictReact, strict, explanatoryComments };
}

/**
 * Single seam for Oxlint / Vite+ Parity Gate probing shared by doctor, init, lint, and baseline.
 */
function emptyParityResult(runner = null) {
  return { runner, used: false, label: "", reasons: [], diagnostics: [], exitCode: 0, durationMs: 0, numberOfFiles: 0 };
}

function pushRuleFindings(rules, findings, idKey = "rule") {
  if (!Array.isArray(findings)) return;
  for (const f of findings) {
    rules.push({
      ruleId: f[idKey],
      severity: f.severity === "FAIL" ? "error" : "warn",
      file: f.file,
    });
  }
}

export function probeOxlintParity(
  root,
  {
    info,
    cfg = /** @type {any} */ ({}),
    strictReact = false,
    strict = false,
    explanatoryComments = false,
    level = undefined,
    ruleOverrides = undefined,
    files = undefined,
    runner = undefined,
  },
) {
  const resolvedRunner = runner === undefined ? findOxlintRunner(root) : runner;
  if (!resolvedRunner) return emptyParityResult(null);
  if (Array.isArray(files) && files.length === 0) return emptyParityResult(resolvedRunner);
  const requiredRules = buildGuardrailsRules({
    stackKind: info.stack.kind,
    dirs: info.dirs,
    level: level !== undefined ? level : cfg.lint?.level,
    strictReact,
    strict,
    explanatoryComments,
    ruleOverrides: ruleOverrides !== undefined ? ruleOverrides : cfg.lint?.rules,
    allowTicketId: Boolean(cfg.allowTicketId),
    plugins: cfg.lint?.plugins,
  });
  const oxOpts = files ? { files } : {};
  const gate = tryRunOxlintGuardrails(root, requiredRules, resolvedRunner, oxOpts);
  return { ...emptyParityResult(resolvedRunner), ...gate };
}

export function baselineByRuleMap(baseline) {
  if (!baseline) return undefined;
  return Object.fromEntries(summarizeByRule(baseline));
}

/**
 * Shared ratchet evaluation and compact diagnostic reporting for both Oxlint and ESLint adapters.
 */
export function evaluateRatchet({
  root,
  label,
  durationMs,
  fileCount = null,
  diagnostics,
  baseline,
  useChanged = false,
  failedRaw = false,
  rawText = "",
}) {
  const fileSuffix = typeof fileCount === "number" ? `, ${fileCount} files` : "";
  const timing = `(${durationMs}ms${fileSuffix})`;
  const lines = [];
  let baselined;
  let failed = false;

  if (baseline) {
    const current = buildBaselineMapFromDiagnostics(diagnostics);
    baselined = current.total;
    const diff = compareAgainstBaseline(baseline, current);
    if (!diff.ok) {
      lines.push(`FAIL  guardrails ${label} ratchet ${timing} — new violations above baseline`);
      for (const r of diff.regressions) {
        lines.push(`  +${r.delta}  ${r.file}  ${r.rule} (${r.prev} -> ${r.count})`);
      }
      failed = true;
    } else {
      lines.push(
        `PASS  guardrails ${label} ratchet ${timing} — ${current.total} legacy violation(s) tracked in ${BASELINE_REL}`,
      );
      if (!useChanged && diff.improved.length) {
        const reduced = diff.improved.reduce((sum, x) => sum + x.delta, 0);
        lines.push(`  improved by -${reduced} violation(s)! Run \`gai baseline\` to lock in progress.`);
      }
    }
  } else {
    lines.push(`${failedRaw ? "FAIL" : "PASS"}  guardrails ${label} ${timing}`);
    const fullOut = rawText || formatDiagnostics(diagnostics);
    if (diagnostics.length > COMPACT_DIAG_THRESHOLD || fullOut.length > COMPACT_BYTES_THRESHOLD) {
      writeLastCheckLog(root, fullOut);
      lines.push(formatCompactDiagnosticsSummary(diagnostics, fullOut));
    } else if (fullOut) {
      lines.push(fullOut);
    }
    if (failedRaw) {
      lines.push("  hint: existing legacy violations? Run `gai baseline` to snapshot them and block only new regressions.");
      failed = true;
    }
  }

  return { text: lines.join("\n"), failed, baselined };
}

async function runEslintAdapter(
  root,
  { info, cfg, strictReact, strict, explanatoryComments, level, ruleOverrides, targets = ["."], needFormatted = false },
) {
  const eslintMod = loadEslintModule(root);
  if (!eslintMod?.ESLint) {
    return {
      ok: false,
      errorText: `FAIL  eslint not available (neither local nor peer) — guard-ai rules did not run. ${MISSING_ESLINT_HINT}`,
    };
  }
  const { ESLint } = eslintMod;
  const start = Date.now();
  let guardrailsConfig;
  try {
    guardrailsConfig = buildEslintConfigObject(
      info,
      strictReact,
      undefined,
      strict,
      explanatoryComments,
      cfg.ignores,
      { level, ruleOverrides, allowTicketId: Boolean(cfg.allowTicketId), plugins: cfg.lint?.plugins },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, errorText: `FAIL  typescript parser — ${message}` };
  }
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [{ ignores: guardrailsConfig.ignores }, guardrailsConfig],
  });
  const results = filterUnknownRuleDisableResults(await eslint.lintFiles(targets));
  const diagnostics = normalizeEslintResults(root, results);
  const failedRaw = results.some((r) => r.errorCount > 0 || r.fatalErrorCount > 0);
  const rawText = needFormatted ? (await eslint.loadFormatter("stylish")).format(results).trim() : "";
  return {
    ok: true,
    label: "eslint",
    durationMs: Date.now() - start,
    fileCount: null,
    diagnostics,
    failedRaw,
    rawText,
  };
}

export async function runLint(root, options = {}) {
  const parts = [];
  let code = 0;
  const lintConfig = path.join(root, "eslint.config.guardrails.mjs");
  const { cfg, info, caps, strictReact, strict, explanatoryComments } = await resolveLintContext(root, options);
  const baseline = loadBaseline(root);
  const useStrict = strict || Boolean(baseline?.strict);
  const useChanged =
    options?.changed === true || (options?.changed === undefined && cfg.scope === "changed");
  const changedFiles = useChanged
    ? (Array.isArray(options?.changedFiles)
        ? options.changedFiles
        : collectChangedFiles(root, { base: options?.base ?? cfg?.integrity?.base, staged: Boolean(options?.staged) }))
    : null;
  const effectiveLevel =
    useChanged && cfg.lint?.changedLevel ? cfg.lint.changedLevel : cfg.lint?.level;
  const effectiveRuleOverrides =
    useChanged && cfg.lint?.changedRules
      ? { ...(cfg.lint?.rules ?? {}), ...cfg.lint.changedRules }
      : cfg.lint?.rules;
  const effectiveStrict = effectiveLevel === "strict" || useStrict;
  const changedJsFiles = changedFiles ? changedFiles.filter((f) => JS_FILE_RE.test(f)) : null;
  const changedCppFiles = changedFiles ? changedFiles.filter((f) => CPP_FILE_RE.test(f)) : null;

  if (caps.js && info.stack.kind === "electron" && (cfg.electronLayout || cfg.dirs)) {
    const layoutIssues = validateElectronLayoutPaths(root, cfg.electronLayout ?? cfg.dirs);
    if (layoutIssues.length) {
      parts.push(`FAIL  electron layout — ${layoutIssues.join("; ")}`);
      code = 1;
    }
  }

  const rules = [];
  const hasCustomRules =
    (Array.isArray(cfg.customRules) && cfg.customRules.length > 0) ||
    (Array.isArray(cfg.boundaries) && cfg.boundaries.length > 0);
  if (hasCustomRules) {
    const customRes = runCustomRules(root, {
      customRules: cfg.customRules,
      boundaries: cfg.boundaries,
      ignores: cfg.ignores,
      ...(useChanged ? { files: changedFiles } : {}),
    });
    if (!customRes.skipped) {
      parts.push(customRes.text);
      pushRuleFindings(rules, customRes.findings, "ruleId");
      if (customRes.exitCode !== 0) code = 1;
    }
  }

  const runner = caps.js && (!useChanged || (changedJsFiles && changedJsFiles.length > 0)) ? findOxlintRunner(root) : null;
  const oxGate = runner
    ? probeOxlintParity(root, {
        info,
        cfg,
        strictReact,
        strict: effectiveStrict,
        explanatoryComments,
        level: effectiveLevel,
        ruleOverrides: effectiveRuleOverrides,
        files: useChanged ? changedJsFiles : undefined,
        runner,
      })
    : emptyParityResult(null);

  if (!oxGate.used && runner && oxGate.reasons.length) {
    parts.push(`WARN  oxlint parity gate — falling back to eslint (${oxGate.reasons.join("; ")})`);
  }

  if (!oxGate.used && !useChanged && (cfg.lintCmd || runner?.isVp)) {
    const extLint = formatExternalRepoLint(root, runner, cfg);
    if (extLint) {
      parts.push(extLint.text);
      if (extLint.failed) code = 1;
    }
  }

  if (caps.cpp) {
    const cppRes = useChanged && changedCppFiles.length === 0
      ? {
          findings: [],
          fail: 0,
          warn: 0,
          exitCode: 0,
          text: "SKIP  drogon lint (changed) — 0 changed C++ files (try --base <ref> to check committed changes)",
        }
      : runDrogonLint(root, {
          dirs: cfg.dirs,
          multiProduct: cfg.multiProduct,
          ignores: cfg.ignores,
          ...(useChanged ? { files: changedCppFiles } : {}),
          userConfig: cfg,
        });
    parts.push(cppRes.text);
    pushRuleFindings(rules, cppRes.findings, "rule");
    if (cppRes.exitCode !== 0) code = 1;
  }

  if (caps.cpp && cfg.openwrt !== false) {
    const owRes = useChanged && changedCppFiles.length === 0
      ? { skipped: true, findings: [], fail: 0, warn: 0, exitCode: 0, text: "" }
      : runOpenWrtLint(root, {
          uciWriter: cfg.dirs?.uciWriter,
          ignores: cfg.ignores,
          ...(useChanged ? { files: changedCppFiles } : {}),
        });
    if (!owRes.skipped) {
      parts.push(owRes.text);
      pushRuleFindings(rules, owRes.findings, "rule");
      if (owRes.exitCode !== 0) code = 1;
    }
  }

  const scanMeta = {
    scope: useChanged ? "changed" : "all",
    ...(useChanged && Array.isArray(changedFiles) ? { scannedFiles: changedFiles.slice(0, 200) } : {}),
  };
  const baselineByRule = baselineByRuleMap(baseline);

  if (!caps.js) {
    if (!caps.cpp && !hasCustomRules) {
      parts.push("FAIL  no JS/TS or C++ lint surface detected");
      return { text: parts.join("\n"), exitCode: 1, rules, ...scanMeta };
    }
    return { text: parts.join("\n"), exitCode: code, rules, ...scanMeta };
  }

  let adapterRes;
  if (oxGate.used) {
    adapterRes = {
      ok: true,
      label: oxGate.label,
      durationMs: oxGate.durationMs,
      fileCount: oxGate.numberOfFiles,
      diagnostics: oxGate.diagnostics,
      failedRaw: oxGate.exitCode !== 0 || oxGate.diagnostics.some((d) => d.severity === "error"),
      rawText: "",
    };
  } else {
    if (useChanged && changedJsFiles.length === 0) {
      const skipLabel = findOxlintRunner(root)?.label ?? "eslint";
      parts.push(`SKIP  guardrails ${skipLabel} (changed) — 0 changed JS/TS files (try --base <ref> to check committed changes)`);
      return { text: parts.join("\n"), exitCode: code, rules, ...scanMeta };
    }
    if (!exists(lintConfig)) {
      parts.push("FAIL  eslint.config.guardrails.mjs missing. Run `./node_modules/.bin/gai init` first.");
      return { text: parts.join("\n"), exitCode: 1, rules, ...scanMeta };
    }
    adapterRes = await runEslintAdapter(root, {
      info,
      cfg,
      strictReact,
      strict: effectiveStrict,
      explanatoryComments,
      level: effectiveLevel,
      ruleOverrides: effectiveRuleOverrides,
      targets: useChanged ? changedJsFiles : ["."],
      needFormatted: !baseline,
    });
    if (!adapterRes.ok) {
      parts.push(adapterRes.errorText);
      return { text: parts.join("\n"), exitCode: 1, rules, ...scanMeta };
    }
  }

  rules.push(...diagnosticsToTelemetryRules(adapterRes.diagnostics));
  const ratchet = evaluateRatchet({
    root,
    label: adapterRes.label,
    durationMs: adapterRes.durationMs,
    fileCount: adapterRes.fileCount,
    diagnostics: adapterRes.diagnostics,
    baseline,
    useChanged,
    failedRaw: adapterRes.failedRaw,
    rawText: adapterRes.rawText,
  });
  parts.push(ratchet.text);
  if (ratchet.failed) code = 1;

  return {
    text: parts.join("\n"),
    exitCode: code,
    rules,
    ...scanMeta,
    ...(typeof ratchet.baselined === "number" ? { baselined: ratchet.baselined } : {}),
    ...(baselineByRule ? { baselineByRule } : {}),
  };
}

export async function runBaseline(root, { strict = undefined, json = false, userConfig = undefined } = {}) {
  const { cfg, info, strictReact, strict: cfgStrict, explanatoryComments } = await resolveLintContext(root, { userConfig });
  const useStrict = strict !== undefined ? Boolean(strict) : cfgStrict;

  const oxGate = probeOxlintParity(root, {
    info,
    cfg,
    strictReact,
    strict: useStrict,
    explanatoryComments,
  });
  if (oxGate.used && oxGate.runner) {
    const baseline = { ...buildBaselineMapFromDiagnostics(oxGate.diagnostics), strict: useStrict };
    saveBaseline(root, baseline);
    if (json) {
      return { text: JSON.stringify(baseline, null, 2), baseline, exitCode: 0 };
    }
    const bridgeNote =
      baseline.total > 0
        ? `\nnote: ${oxGate.runner.label} does not read ${BASELINE_REL} directly. Keep lint.level safe for whole-repo ${oxGate.runner.label} and put stricter ratchet rules in lint.changedLevel / lint.changedRules (enforced by \`gai check --changed\`).`
        : "";
    return { text: formatBaselineSummary(baseline) + bridgeNote, baseline, exitCode: 0 };
  }

  const adapterRes = await runEslintAdapter(root, {
    info,
    cfg,
    strictReact,
    strict: useStrict,
    explanatoryComments,
    level: cfg.lint?.level,
    ruleOverrides: cfg.lint?.rules,
    targets: ["."],
    needFormatted: false,
  });
  if (!adapterRes.ok) {
    return { text: adapterRes.errorText, exitCode: 1 };
  }
  const baseline = { ...buildBaselineMapFromDiagnostics(adapterRes.diagnostics), strict: useStrict };
  saveBaseline(root, baseline);

  if (json) {
    return { text: JSON.stringify(baseline, null, 2), baseline, exitCode: 0 };
  }
  return { text: formatBaselineSummary(baseline), baseline, exitCode: 0 };
}

function parseTscFindings(root, output) {
  const findings = [];
  for (const rawLine of String(output ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    const m = line.match(TSC_ERR_RE);
    if (!m) continue;
    const rawFile = m[1].replace(/\\/g, "/");
    const rel = path.isAbsolute(rawFile)
      ? path.relative(root, rawFile).replace(/\\/g, "/")
      : rawFile.replace(/^\.\//, "");
    const lineNo = Number(m[2] ?? m[4]);
    findings.push({
      ruleId: `tsc/${m[6]}`,
      severity: "error",
      file: rel,
      ...(Number.isInteger(lineNo) && lineNo > 0 ? { line: lineNo } : {}),
      message: m[7].trim(),
    });
  }
  return findings;
}

export function isTypecheckEnabled(cfg, explicitFlag = undefined) {
  if (typeof explicitFlag === "boolean") return explicitFlag;
  if (cfg?.typecheck === true) return true;
  if (cfg?.typecheck === false) return false;
  if (cfg?.typecheck && typeof cfg.typecheck === "object") {
    if (cfg.typecheck.enabled === false) return false;
    if (cfg.typecheck.enabled === true) return true;
    return Boolean(cfg.typecheck.cmd || cfg.typecheck.tsconfig);
  }
  return false;
}

/**
 * Quote a single argument for Windows `cmd.exe /d /s /c` when `spawnSync(..., { shell: true })` is used.
 */
export function quoteWinArg(arg) {
  const s = String(arg ?? "");
  if (!s) return '""';
  if (!/[\s&()^|<>!;,=%"]/.test(s)) return s;
  // cmd.exe expands %VAR% even inside double quotes; break out with ^%.
  return `"${s.replace(/"/g, '""').replace(/%/g, '"^%"')}"`;
}

/** @param {string} root @param {{ cfg?: Record<string, any> }} [options] */
export function runTypecheck(root, { cfg = {} } = {}) {
  const tcCfg = cfg?.typecheck && typeof cfg.typecheck === "object" ? cfg.typecheck : {};
  const start = Date.now();
  let res;
  if (tcCfg.cmd) {
    res = spawnSync(tcCfg.cmd, { cwd: root, shell: true, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  } else {
    const binExt = process.platform === "win32" ? ".cmd" : "";
    const localTsc = path.join(root, "node_modules", ".bin", "tsc" + binExt);
    if (!exists(localTsc)) {
      return {
        text: "FAIL  typecheck — local tsc not found (install typescript or configure typecheck.cmd)",
        exitCode: 1,
        findings: [{ ruleId: "tsc/missing", severity: "error", file: "", message: "local tsc binary not found" }],
      };
    }
    const args = ["--noEmit"];
    if (tcCfg.tsconfig) args.push("-p", tcCfg.tsconfig);
    const useShell = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(localTsc);
    res = spawnSync(
      useShell ? quoteWinArg(localTsc) : localTsc,
      useShell ? args.map(quoteWinArg) : args,
      { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, shell: useShell },
    );
  }
  const combined = ((res.stdout ?? "") + "\n" + (res.stderr ?? "")).trim();
  const ms = Date.now() - start;
  if (res.status === 0) {
    return { text: `PASS  typecheck (${ms}ms)`, exitCode: 0, findings: [] };
  }
  const findings = parseTscFindings(root, combined);
  const lines = [`FAIL  typecheck (${ms}ms)${findings.length ? ` — ${findings.length} error(s)` : ""}`];
  if (combined) {
    const preview = combined.split(/\r?\n/).slice(0, 40).join("\n");
    lines.push(preview);
  }
  return { text: lines.join("\n"), exitCode: 1, findings };
}
