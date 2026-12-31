import fs from "node:fs";
import path from "node:path";
import { isCppPath, scanCpp } from "./cpp-scan.mjs";

const JS_EXT_RE = /\.(?:js|mjs|cjs|jsx|ts|mts|cts|tsx)$/i;
const DEFAULT_SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "out",
  "build",
  "coverage",
  ".worktrees",
  ".guardrails",
  "target",
  "third_party",
  "vendor",
]);

function normalizeSlashes(p) {
  return String(p ?? "").split("\\").join("/").replace(/^\.\//, "");
}

const MAX_BRACE_EXPANSIONS = 128;
const MAX_REGEX_LENGTH = 512;
const NESTED_QUANTIFIER_RE = /\([^()]*[+*][^()]*\)[+*?]/;
const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "in",
  "of",
  "typeof",
  "void",
  "delete",
  "await",
  "yield",
  "new",
  "else",
  "do",
]);

function expandBraces(pattern, budget = { remaining: MAX_BRACE_EXPANSIONS }) {
  if (budget.remaining <= 0) return [pattern];
  const m = pattern.match(/\{([^{}]+)\}/);
  if (!m) {
    budget.remaining -= 1;
    return [pattern];
  }
  const prefix = pattern.slice(0, m.index);
  const suffix = pattern.slice(m.index + m[0].length);
  const out = [];
  for (const part of m[1].split(",")) {
    if (budget.remaining <= 0) break;
    out.push(...expandBraces(prefix + part.trim() + suffix, budget));
  }
  return out;
}

function singleGlobToRegExp(glob) {
  const norm = normalizeSlashes(glob);
  let re = "^";
  for (let i = 0; i < norm.length; i += 1) {
    const c = norm[i];
    if (c === "*") {
      if (norm[i + 1] === "*") {
        if (norm[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 2;
        } else {
          re += ".*";
          i += 1;
        }
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else if (/[.+^$()|[\]\\]/.test(c)) {
      re += "\\" + c;
    } else {
      re += c;
    }
  }
  re += "$";
  return new RegExp(re);
}

export function globToRegExp(glob) {
  const expanded = expandBraces(normalizeSlashes(glob));
  if (expanded.length === 1) return singleGlobToRegExp(expanded[0]);
  return new RegExp(expanded.map((p) => `(?:${singleGlobToRegExp(p).source})`).join("|"));
}

export function matchGlob(file, patterns) {
  const norm = normalizeSlashes(file);
  const list = Array.isArray(patterns) ? patterns : patterns ? [patterns] : [];
  if (!list.length) return false;
  return list.some((pat) => {
    if (pat instanceof RegExp) return pat.test(norm);
    if (typeof pat !== "string" || !pat.trim()) return false;
    return globToRegExp(pat.trim()).test(norm);
  });
}

function buildLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

function lineOfOffset(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function isRegexStart(prevToken) {
  if (!prevToken) return true;
  if (REGEX_PRECEDING_KEYWORDS.has(prevToken)) return true;
  return /^[({[,:;?=!&|%+\-*^~<>]$/.test(prevToken);
}

/**
 * Strip JS/TS comments, regex literal interiors, and string literal interiors
 * while preserving newlines and character offsets so line numbers stay exact.
 */
export function stripJsCode(source, { stripStrings = true } = {}) {
  const text = String(source ?? "");
  const out = text.split("");
  const blank = (from, to) => {
    for (let k = from; k < to; k += 1) {
      if (out[k] !== "\n") out[k] = " ";
    }
  };
  let i = 0;
  let prevToken = "";
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    if (c === "/" && next === "/") {
      let j = i + 2;
      while (j < text.length && text[j] !== "\n") j += 1;
      blank(i, j);
      i = j;
      continue;
    }
    if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (c === "/" && isRegexStart(prevToken)) {
      let j = i + 1;
      let inClass = false;
      let closed = false;
      while (j < text.length && text[j] !== "\n") {
        if (text[j] === "\\") {
          j += 2;
          continue;
        }
        if (text[j] === "[") inClass = true;
        else if (text[j] === "]" && inClass) inClass = false;
        else if (text[j] === "/" && !inClass) {
          j += 1;
          while (j < text.length && /[A-Za-z]/.test(text[j])) j += 1;
          closed = true;
          break;
        }
        j += 1;
      }
      if (closed) {
        if (stripStrings) blank(i, j);
        prevToken = "literal";
        i = j;
        continue;
      }
    }
    if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === "\\") {
          j += 2;
          continue;
        }
        if (text[j] === c) {
          j += 1;
          break;
        }
        j += 1;
      }
      if (stripStrings) {
        blank(i, j);
      }
      prevToken = "literal";
      i = j;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < text.length && /[A-Za-z0-9_$]/.test(text[j])) j += 1;
      prevToken = text.slice(i, j);
      i = j;
      continue;
    }
    prevToken = c;
    i += 1;
  }
  return out.join("");
}

function inferLang(file, explicitLang) {
  if (explicitLang === "js" || explicitLang === "cpp" || explicitLang === "any") {
    return explicitLang;
  }
  if (isCppPath(file)) return "cpp";
  if (JS_EXT_RE.test(file)) return "js";
  return "any";
}

function toGlobalRegex(match, flags = "") {
  if (match instanceof RegExp) {
    const nextFlags = match.flags.includes("g") ? match.flags : `${match.flags}g`;
    return new RegExp(match.source, nextFlags);
  }
  const cleanFlags = typeof flags === "string" ? flags : "";
  const nextFlags = cleanFlags.includes("g") ? cleanFlags : `${cleanFlags}g`;
  return new RegExp(String(match), nextFlags);
}

/**
 * Extract import / require / export-from specifiers (JS/TS) or #include headers (C++).
 */
export function extractImports(file, source, explicitLang = undefined) {
  const lang = inferLang(file, explicitLang);
  const text = String(source ?? "");
  const starts = buildLineStarts(text);
  const imports = [];

  if (lang === "cpp") {
    const scanned = scanCpp(text);
    const rawLines = text.split("\n");
    const strippedLines = scanned.stripped.split("\n");
    for (let idx = 0; idx < rawLines.length; idx += 1) {
      const strippedLine = strippedLines[idx] ?? "";
      if (!/^\s*#\s*include\b/.test(strippedLine)) continue;
      const rawLine = rawLines[idx] ?? "";
      const m = rawLine.match(/^\s*#\s*include\s*([<"])([^>"]+)[>"]/);
      if (m) {
        imports.push({ specifier: m[2].trim(), line: idx + 1, kind: m[1] === "<" ? "system-include" : "include" });
      }
    }
    return imports;
  }

  if (lang === "js") {
    const code = stripJsCode(text, { stripStrings: false });
    const patterns = [
      /\b(?:import|export)\s+(?:type\s+)?(?:[^;]*?\s+from\s+)?["']([^"'\n]+)["']/g,
      /\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
      /\brequire\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
    ];
    for (const re of patterns) {
      let m;
      while ((m = re.exec(code)) !== null) {
        imports.push({
          specifier: m[1].trim(),
          line: lineOfOffset(starts, m.index),
          kind: "import",
        });
      }
    }
    return imports;
  }

  return imports;
}

function parseJsonc(raw) {
  const withoutComments = String(raw ?? "").replace(
    /("(?:\\.|[^"\\])*")|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
    (m, str) => (str ? str : ""),
  );
  const withoutTrailingCommas = withoutComments.replace(/,\s*([}\]])/g, "$1");
  return JSON.parse(withoutTrailingCommas);
}

function loadTsPathAliases(root) {
  const tsconfigPath = path.join(root, "tsconfig.json");
  if (!fs.existsSync(tsconfigPath)) return null;
  try {
    const parsed = parseJsonc(fs.readFileSync(tsconfigPath, "utf8"));
    const opts = parsed?.compilerOptions;
    if (!opts || typeof opts !== "object") return null;
    const baseUrl = typeof opts.baseUrl === "string" && opts.baseUrl.trim() ? normalizeSlashes(opts.baseUrl.trim()) : ".";
    const rawPaths = opts.paths && typeof opts.paths === "object" ? opts.paths : {};
    const entries = [];
    for (const [pattern, targets] of Object.entries(rawPaths)) {
      if (!Array.isArray(targets)) continue;
      const normPat = normalizeSlashes(pattern);
      const cleanTargets = targets.filter((t) => typeof t === "string" && t.trim()).map((t) => normalizeSlashes(t.trim()));
      if (cleanTargets.length) entries.push({ pattern: normPat, targets: cleanTargets });
    }
    if (!entries.length && baseUrl === ".") return null;
    return { baseUrl, entries };
  } catch {
    return null;
  }
}

function resolveImportCandidates(fileRel, specifier, lang, tsAliases) {
  const rawSpec = String(specifier ?? "").split("\\").join("/");
  const spec = normalizeSlashes(specifier);
  const candidates = new Set([spec]);
  if (lang === "js") {
    if (rawSpec.startsWith("./") || rawSpec.startsWith("../")) {
      const dir = path.posix.dirname(normalizeSlashes(fileRel));
      const resolved = path.posix.normalize(path.posix.join(dir, rawSpec)).replace(/^\.\//, "");
      if (resolved && !resolved.startsWith("..")) candidates.add(resolved);
    } else if (tsAliases) {
      for (const { pattern, targets } of tsAliases.entries) {
        const starIdx = pattern.indexOf("*");
        if (starIdx >= 0) {
          const prefix = pattern.slice(0, starIdx);
          const suffix = pattern.slice(starIdx + 1);
          if (spec.startsWith(prefix) && spec.endsWith(suffix) && spec.length >= prefix.length + suffix.length) {
            const matched = spec.slice(prefix.length, spec.length - suffix.length);
            for (const target of targets) {
              const tPath = target.replace("*", matched);
              const resolved = path.posix.normalize(path.posix.join(tsAliases.baseUrl, tPath)).replace(/^\.\//, "");
              if (resolved && !resolved.startsWith("..")) candidates.add(resolved);
            }
          }
        } else if (spec === pattern) {
          for (const target of targets) {
            const resolved = path.posix.normalize(path.posix.join(tsAliases.baseUrl, target)).replace(/^\.\//, "");
            if (resolved && !resolved.startsWith("..")) candidates.add(resolved);
          }
        }
      }
      if (tsAliases.baseUrl !== "." && !spec.startsWith("@") && !spec.startsWith("node:")) {
        const resolved = path.posix.normalize(path.posix.join(tsAliases.baseUrl, spec)).replace(/^\.\//, "");
        if (resolved && !resolved.startsWith("..")) candidates.add(resolved);
      }
    }
  }
  return [...candidates];
}

function matchesForbidTarget(specifier, forbid) {
  const spec = normalizeSlashes(specifier);
  const list = Array.isArray(forbid) ? forbid : forbid ? [forbid] : [];
  return list.some((entry) => {
    if (entry instanceof RegExp) return entry.test(spec);
    if (typeof entry !== "string" || !entry.trim()) return false;
    const pat = normalizeSlashes(entry.trim());
    if (/[*?{}]/.test(pat)) {
      const re = globToRegExp(pat);
      return re.test(spec) || (pat.endsWith("/**") && spec === pat.slice(0, -3));
    }
    return spec === pat || spec.includes(pat);
  });
}

function walkFiles(root, extraIgnores = []) {
  const out = [];
  const skipGlobs = Array.isArray(extraIgnores) ? extraIgnores.filter((g) => typeof g === "string" && g.trim()) : [];

  const visit = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const name = entry.name;
      if (entry.isDirectory()) {
        if (DEFAULT_SKIP_DIRS.has(name) || name.startsWith("dist-") || name.startsWith("cmake-build-")) {
          continue;
        }
        const absDir = path.join(dir, name);
        const relDir = normalizeSlashes(path.relative(root, absDir));
        if (skipGlobs.length && matchGlob(`${relDir}/`, skipGlobs)) continue;
        visit(absDir);
      } else if (entry.isFile()) {
        const absFile = path.join(dir, name);
        const relFile = normalizeSlashes(path.relative(root, absFile));
        if (skipGlobs.length && matchGlob(relFile, skipGlobs)) continue;
        out.push(relFile);
      }
    }
  };

  visit(root);
  out.sort();
  return out;
}

function normalizeSeverity(sev) {
  return String(sev ?? "error").toLowerCase() === "warn" ? "WARN" : "FAIL";
}

export function validateCustomRuleSchemas(raw) {
  const warnings = [];
  if (!raw || typeof raw !== "object") return warnings;

  if (raw.customRules !== undefined) {
    if (!Array.isArray(raw.customRules)) {
      warnings.push("invalid customRules (expected an array of rule objects)");
    } else {
      raw.customRules.forEach((rule, idx) => {
        if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
          warnings.push(`invalid customRules[${idx}] (expected object)`);
          return;
        }
        if (typeof rule.id !== "string" || !rule.id.trim()) {
          warnings.push(`customRules[${idx}] missing non-empty 'id'`);
        }
        const hasFiles =
          (typeof rule.files === "string" && rule.files.trim()) ||
          (Array.isArray(rule.files) && rule.files.length > 0);
        if (!hasFiles) {
          warnings.push(`customRules[${idx}] ('${rule.id ?? "?"}') missing 'files' glob`);
        }
        const validMatch =
          rule.match instanceof RegExp ||
          (typeof rule.match === "string" && rule.match.length > 0);
        if (!validMatch) {
          warnings.push(`customRules[${idx}] ('${rule.id ?? "?"}') missing 'match' regex or string`);
        } else {
          const patternSrc = rule.match instanceof RegExp ? rule.match.source : rule.match;
          if (patternSrc.length > MAX_REGEX_LENGTH) {
            warnings.push(
              `customRules[${idx}] ('${rule.id ?? "?"}') regex length ${patternSrc.length} exceeds safe limit (${MAX_REGEX_LENGTH})`,
            );
          }
          if (NESTED_QUANTIFIER_RE.test(patternSrc)) {
            warnings.push(
              `customRules[${idx}] ('${rule.id ?? "?"}') regex may be vulnerable to catastrophic backtracking (nested quantifier)`,
            );
          }
          if (typeof rule.match === "string") {
            try {
              new RegExp(rule.match, typeof rule.flags === "string" ? rule.flags : "");
            } catch (err) {
              warnings.push(`customRules[${idx}] ('${rule.id ?? "?"}') invalid regex: ${err.message}`);
            }
          }
        }
        if (typeof rule.message !== "string" || !rule.message.trim()) {
          warnings.push(`customRules[${idx}] ('${rule.id ?? "?"}') missing 'message'`);
        }
        if (rule.severity !== undefined && rule.severity !== "error" && rule.severity !== "warn") {
          warnings.push(`customRules[${idx}] ('${rule.id ?? "?"}') invalid severity '${String(rule.severity)}' (expected: error, warn)`);
        }
        if (rule.lang !== undefined && rule.lang !== "js" && rule.lang !== "cpp" && rule.lang !== "any") {
          warnings.push(`customRules[${idx}] ('${rule.id ?? "?"}') invalid lang '${String(rule.lang)}' (expected: js, cpp, any)`);
        }
      });
    }
  }

  if (raw.boundaries !== undefined) {
    if (!Array.isArray(raw.boundaries)) {
      warnings.push("invalid boundaries (expected an array of boundary objects)");
    } else {
      raw.boundaries.forEach((rule, idx) => {
        if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
          warnings.push(`invalid boundaries[${idx}] (expected object)`);
          return;
        }
        if (typeof rule.id !== "string" || !rule.id.trim()) {
          warnings.push(`boundaries[${idx}] missing non-empty 'id'`);
        }
        const hasFrom =
          (typeof rule.from === "string" && rule.from.trim()) ||
          (Array.isArray(rule.from) && rule.from.length > 0);
        if (!hasFrom) {
          warnings.push(`boundaries[${idx}] ('${rule.id ?? "?"}') missing 'from' glob`);
        }
        const hasForbid =
          rule.forbidImportFrom instanceof RegExp ||
          (typeof rule.forbidImportFrom === "string" && rule.forbidImportFrom.trim()) ||
          (Array.isArray(rule.forbidImportFrom) && rule.forbidImportFrom.length > 0);
        if (!hasForbid) {
          warnings.push(`boundaries[${idx}] ('${rule.id ?? "?"}') missing 'forbidImportFrom'`);
        }
        if (typeof rule.message !== "string" || !rule.message.trim()) {
          warnings.push(`boundaries[${idx}] ('${rule.id ?? "?"}') missing 'message'`);
        }
        if (rule.severity !== undefined && rule.severity !== "error" && rule.severity !== "warn") {
          warnings.push(`boundaries[${idx}] ('${rule.id ?? "?"}') invalid severity '${String(rule.severity)}' (expected: error, warn)`);
        }
      });
    }
  }

  return warnings;
}

function compileIgnoreMatchers(raw) {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const out = [];
  for (const item of list) {
    if (item instanceof RegExp) out.push(new RegExp(item.source, item.flags.replace(/g/g, "")));
    else if (typeof item === "string" && item.trim()) {
      try {
        out.push(new RegExp(item));
      } catch {
        out.push(item);
      }
    }
  }
  return out;
}

function matchesIgnore(value, matchers) {
  if (!matchers.length) return false;
  return matchers.some((m) => (m instanceof RegExp ? m.test(value) : value.includes(m)));
}

/**
 * Evaluate declarative `customRules` and `boundaries` from `guard.config.mjs`.
 * Does not include raw matched source code in findings or telemetry.
 */
export function runCustomRules(root, { customRules = [], boundaries = [], ignores = [], files: explicitFiles = null } = {}) {
  const start = Date.now();
  const activeCustom = Array.isArray(customRules)
    ? customRules.filter((r) => r && typeof r === "object" && r.id && r.files && r.match && r.message)
    : [];
  const activeBoundaries = Array.isArray(boundaries)
    ? boundaries.filter((b) => b && typeof b === "object" && b.id && b.from && b.forbidImportFrom && b.message)
    : [];

  if (!activeCustom.length && !activeBoundaries.length) {
    return {
      findings: [],
      fail: 0,
      warn: 0,
      exitCode: 0,
      skipped: true,
      text: "",
    };
  }

  const skipGlobs = Array.isArray(ignores) ? ignores.filter((g) => typeof g === "string" && g.trim()) : [];
  const files = Array.isArray(explicitFiles)
    ? explicitFiles
        .map((entry) => {
          const raw = String(entry ?? "").trim();
          if (!raw) return null;
          const abs = path.isAbsolute(raw) ? raw : path.resolve(root, raw);
          const rel = normalizeSlashes(path.relative(root, abs));
          if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
          const parts = rel.split("/");
          if (parts.slice(0, -1).some((p) => DEFAULT_SKIP_DIRS.has(p) || p.startsWith("dist-") || p.startsWith("cmake-build-"))) {
            return null;
          }
          if (skipGlobs.length && matchGlob(rel, skipGlobs)) return null;
          if (!fs.existsSync(abs)) return null;
          return rel;
        })
        .filter(Boolean)
        .sort()
    : walkFiles(root, ignores);
  const tsAliases = activeBoundaries.length ? loadTsPathAliases(root) : null;
  const findings = [];
  const compiledCustom = [];

  for (const rule of activeCustom) {
    try {
      compiledCustom.push({
        ...rule,
        regex: toGlobalRegex(rule.match, rule.flags),
        severity: normalizeSeverity(rule.severity),
        preserveStrings: Boolean(rule.preserveStrings),
        ignoreMatchers: compileIgnoreMatchers(rule.ignoreMatch),
      });
    } catch {
      findings.push({
        severity: "FAIL",
        ruleId: String(rule.id),
        file: "guard.config.mjs",
        line: 0,
        message: `invalid regex in custom rule '${rule.id}'`,
      });
    }
  }

  for (const rel of files) {
    const matchedCustom = compiledCustom.filter(
      (r) => matchGlob(rel, r.files) && (!r.exclude || !matchGlob(rel, r.exclude)),
    );
    const matchedBoundaries = activeBoundaries.filter(
      (b) => matchGlob(rel, b.from) && (!b.exclude || !matchGlob(rel, b.exclude)),
    );
    if (!matchedCustom.length && !matchedBoundaries.length) continue;

    let raw;
    try {
      raw = fs.readFileSync(path.join(root, rel), "utf8");
    } catch {
      continue;
    }

    const lineStarts = buildLineStarts(raw);
    const rawLines = raw.split("\n");
    const strippedCache = new Map();
    const getScannedText = (lang, preserveStrings = false) => {
      const key = `${lang}:${preserveStrings ? "str" : "nostr"}`;
      if (strippedCache.has(key)) return strippedCache.get(key);
      let text = raw;
      if (lang === "cpp") text = scanCpp(raw, { stripStrings: !preserveStrings }).stripped;
      else if (lang === "js") text = stripJsCode(raw, { stripStrings: !preserveStrings });
      strippedCache.set(key, text);
      return text;
    };

    for (const rule of matchedCustom) {
      const lang = inferLang(rel, rule.lang);
      const target = getScannedText(lang, rule.preserveStrings);
      const re = new RegExp(rule.regex.source, rule.regex.flags);
      let m;
      while ((m = re.exec(target)) !== null) {
        const line = lineOfOffset(lineStarts, m.index);
        if (rule.ignoreMatchers.length) {
          const lineText = rawLines[line - 1] ?? "";
          if (matchesIgnore(m[0], rule.ignoreMatchers) || matchesIgnore(lineText, rule.ignoreMatchers)) {
            if (m[0].length === 0) re.lastIndex += 1;
            continue;
          }
        }
        findings.push({
          severity: rule.severity,
          ruleId: String(rule.id),
          file: rel,
          line,
          message: rule.message,
        });
        if (m[0].length === 0) re.lastIndex += 1;
      }
    }

    if (matchedBoundaries.length) {
      const lang = inferLang(rel);
      const imports = extractImports(rel, raw, lang);
      for (const rule of matchedBoundaries) {
        const severity = normalizeSeverity(rule.severity);
        for (const imp of imports) {
          const candidates = resolveImportCandidates(rel, imp.specifier, lang, tsAliases);
          if (candidates.some((cand) => matchesForbidTarget(cand, rule.forbidImportFrom))) {
            findings.push({
              severity,
              ruleId: String(rule.id),
              file: rel,
              line: imp.line,
              message: `${rule.message} (imported '${imp.specifier}')`,
            });
          }
        }
      }
    }
  }

  const fail = findings.filter((f) => f.severity === "FAIL").length;
  const warn = findings.filter((f) => f.severity === "WARN").length;
  const status = fail ? "FAIL" : warn ? "WARN" : "PASS";
  const countLabel = `${activeCustom.length} rule(s), ${activeBoundaries.length} boundary rule(s)`;
  const header = `${status}  custom rules (${Date.now() - start}ms, ${countLabel}) — ${
    findings.length === 0 ? "0 violations" : `${fail} fail, ${warn} warn`
  }`;
  const details = findings.map(
    (f) => `  ${f.severity.padEnd(4)}  ${f.file}${f.line ? `:${f.line}` : ""}  [${f.ruleId}] ${f.message}`,
  );

  return {
    findings,
    fail,
    warn,
    exitCode: fail ? 1 : 0,
    skipped: false,
    text: [header, ...details].join("\n"),
  };
}
