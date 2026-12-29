import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { normalizeOxlintReport } from "./diagnostics.mjs";
import { loadGitignoreDirNames } from "./rules-preset.mjs";

const JS_TS_EXT_RE = /\.(?:js|mjs|cjs|jsx|ts|mts|cts|tsx)$/i;
const UNSUPPORTED_PARSER_EXT_RE = /\.(?:vue|svelte)$/i;
const WALK_SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "out",
  "build",
  "coverage",
  ".guardrails",
  ".worktrees",
  ".git",
  "target",
  "vendor",
]);

/**
 * Scan repository for JS/TS source presence and files needing ESLint custom parsers (`.vue`, `.svelte`).
 */
export function scanJsTsSurface(root) {
  const { exactPaths, anyNames } = loadGitignoreDirNames(root);
  let hasJsTsSources = false;
  let unsupportedSample = null;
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
      const name = ent.name;
      if (ent.isDirectory()) {
        if (WALK_SKIP_DIRS.has(name) || name.startsWith("cmake-build-") || name.startsWith("dist-")) continue;
        const rel = path.relative(root, path.join(cur, name)).split(path.sep).join("/");
        if (rel === "src-tauri/target" || rel === "src-tauri/gen" || rel === "src/generated") continue;
        if (anyNames.has(name) || exactPaths.has(rel)) continue;
        stack.push(path.join(cur, name));
        continue;
      }
      if (UNSUPPORTED_PARSER_EXT_RE.test(name)) {
        if (!unsupportedSample) {
          unsupportedSample = path.relative(root, path.join(cur, name)).split(path.sep).join("/");
        }
      } else if (!hasJsTsSources && JS_TS_EXT_RE.test(name)) {
        const rel = path.relative(root, path.join(cur, name)).split(path.sep).join("/");
        if (rel !== "eslint.config.guardrails.mjs") hasJsTsSources = true;
      }
    }
    if (hasJsTsSources && unsupportedSample) break;
  }
  return {
    hasJsTsSources,
    hasUnsupportedParserFiles: Boolean(unsupportedSample),
    unsupportedSample,
  };
}

function isErrorLevel(value) {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === 2) return true;
  const s = String(raw ?? "").toLowerCase();
  return s === "error" || s === "deny";
}

function extractOptions(value) {
  return Array.isArray(value) ? value.slice(1) : [];
}

function hasGuardAiPlugin(jsPlugins) {
  if (!Array.isArray(jsPlugins)) return false;
  return jsPlugins.some((entry) => {
    const spec = typeof entry === "string" ? entry : typeof entry?.specifier === "string" ? entry.specifier : "";
    if (!spec) return false;
    const norm = spec.split("\\").join("/");
    return (
      norm === "guard-ai/eslint-plugin" ||
      norm.endsWith("/guard-ai/src/eslint-plugin.mjs") ||
      norm.endsWith("/node_modules/guard-ai/src/eslint-plugin.mjs")
    );
  });
}

function checkRuleOptions(ruleName, actualOpts, expectedOpts) {
  if (ruleName === "no-empty") {
    const opt = actualOpts[0];
    if (opt && typeof opt === "object" && opt.allowEmptyCatch === true) {
      return "no-empty has allowEmptyCatch: true";
    }
  }
  if (ruleName === "ui-guardrails/no-product-use-effect") {
    const actualAllow = actualOpts[0]?.allow;
    const expectedAllow = Array.isArray(expectedOpts[0]?.allow) ? expectedOpts[0].allow : [];
    if (Array.isArray(actualAllow)) {
      const broadened = actualAllow.filter((entry) => !expectedAllow.includes(entry));
      if (broadened.length) {
        return `ui-guardrails/no-product-use-effect broadens allow list (${broadened.join(", ")})`;
      }
    }
  }
  return null;
}

/**
 * Strictly validate an Oxlint / `vp lint --print-config` object before allowing ESLint to be skipped.
 */
export function evaluateOxlintConfig(printedConfig, requiredRules, surface = null) {
  const reasons = [];
  if (!printedConfig || typeof printedConfig !== "object") {
    return { ok: false, reasons: ["invalid --print-config JSON"] };
  }
  if (surface?.hasUnsupportedParserFiles) {
    reasons.push(`unsupported parser file present (${surface.unsupportedSample})`);
  }
  if (!hasGuardAiPlugin(printedConfig.jsPlugins)) {
    reasons.push("jsPlugins does not include guard-ai/eslint-plugin");
  }

  const actualRules = printedConfig.rules && typeof printedConfig.rules === "object" ? printedConfig.rules : {};
  const requiredEntries = Object.entries(requiredRules ?? {}).filter(([, val]) => isErrorLevel(val));

  for (const [ruleName, expectedVal] of requiredEntries) {
    if (!(ruleName in actualRules)) {
      reasons.push(`missing required rule '${ruleName}'`);
      continue;
    }
    const actualVal = actualRules[ruleName];
    if (!isErrorLevel(actualVal)) {
      reasons.push(`rule '${ruleName}' is downgraded (${JSON.stringify(Array.isArray(actualVal) ? actualVal[0] : actualVal)})`);
      continue;
    }
    const optIssue = checkRuleOptions(ruleName, extractOptions(actualVal), extractOptions(expectedVal));
    if (optIssue) reasons.push(optIssue);
  }

  if (Array.isArray(printedConfig.overrides)) {
    const requiredMap = new Map(requiredEntries);
    for (let i = 0; i < printedConfig.overrides.length; i += 1) {
      const ov = printedConfig.overrides[i];
      if (!ov || typeof ov !== "object" || !ov.rules || typeof ov.rules !== "object") continue;
      for (const [ruleName, ovVal] of Object.entries(ov.rules)) {
        if (!requiredMap.has(ruleName)) continue;
        if (!isErrorLevel(ovVal)) {
          reasons.push(
            `overrides[${i}] downgrades '${ruleName}' to ${JSON.stringify(Array.isArray(ovVal) ? ovVal[0] : ovVal)}`,
          );
          continue;
        }
        const optIssue = checkRuleOptions(
          ruleName,
          extractOptions(ovVal),
          extractOptions(requiredMap.get(ruleName)),
        );
        if (optIssue) reasons.push(`overrides[${i}] ${optIssue}`);
      }
    }
  }

  return { ok: reasons.length === 0, reasons };
}

function parseJsonStrict(raw) {
  if (!raw || !raw.trim()) return { ok: false, value: null };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, value: null };
  }
}

export function findOxlintRunner(root) {
  const binExt = process.platform === "win32" ? ".cmd" : "";
  const vpBin = path.join(root, "node_modules", ".bin", "vp" + binExt);
  if (fs.existsSync(vpBin)) return { bin: vpBin, isVp: true, label: "vp lint" };
  const oxBin = path.join(root, "node_modules", ".bin", "oxlint" + binExt);
  if (fs.existsSync(oxBin)) return { bin: oxBin, isVp: false, label: "oxlint" };
  return null;
}

/**
 * Attempt to satisfy JS guardrails linting purely via Oxlint / `vp lint`.
 * Falls back (`used: false`) with explicit reasons whenever parity cannot be guaranteed.
 */
export function tryRunOxlintGuardrails(root, requiredRules, runner = findOxlintRunner(root)) {
  if (!runner) return { used: false, reasons: ["no local vp or oxlint binary"] };
  const surface = scanJsTsSurface(root);
  if (surface.hasUnsupportedParserFiles) {
    return {
      used: false,
      reasons: [`unsupported parser file present (${surface.unsupportedSample})`],
    };
  }

  const printArgs = runner.isVp ? ["lint", "--print-config"] : ["--print-config"];
  const printRes = spawnSync(runner.bin, printArgs, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (printRes.status !== 0) {
    return { used: false, reasons: [`${runner.label} --print-config exited ${printRes.status}`] };
  }
  const parsedCfg = parseJsonStrict(printRes.stdout ?? "");
  if (!parsedCfg.ok) {
    return { used: false, reasons: [`${runner.label} --print-config did not return valid JSON`] };
  }
  const evalRes = evaluateOxlintConfig(parsedCfg.value, requiredRules, surface);
  if (!evalRes.ok) {
    return { used: false, reasons: evalRes.reasons };
  }

  const start = Date.now();
  const lintArgs = runner.isVp ? ["lint", "--format=json"] : ["--format=json", "."];
  const lintRes = spawnSync(runner.bin, lintArgs, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  const parsedOut = parseJsonStrict(lintRes.stdout ?? "");
  if (!parsedOut.ok) {
    return { used: false, reasons: [`${runner.label} --format=json did not return valid JSON`] };
  }
  const normalized = normalizeOxlintReport(root, parsedOut.value, root);
  if (surface.hasJsTsSources && (!normalized.numberOfFiles || normalized.numberOfFiles <= 0)) {
    return {
      used: false,
      reasons: [`${runner.label} scanned 0 files despite JS/TS sources existing (check ignorePatterns)`],
    };
  }
  return {
    used: true,
    label: runner.label,
    durationMs: Date.now() - start,
    numberOfFiles: normalized.numberOfFiles ?? 0,
    diagnostics: normalized.diagnostics,
    exitCode: lintRes.status ?? 0,
    reasons: [],
  };
}
