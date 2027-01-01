import fs from "node:fs";
import path from "node:path";

const MAX_BRACE_EXPANSIONS = 128;

export function normalizeSlashes(p) {
  return String(p ?? "").split("\\").join("/").replace(/^\.\//, "");
}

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

export function matchesIgnorePattern(norm, rawPattern) {
  const pat = normalizeSlashes(rawPattern).trim();
  if (!pat) return false;
  if (!/[*?{}]/.test(pat)) {
    const clean = pat.replace(/\/+$/, "");
    if (!clean) return false;
    return norm === clean || norm.startsWith(clean + "/") || norm.includes("/" + clean + "/");
  }
  const re = globToRegExp(pat);
  return re.test(norm) || re.test(norm.replace(/\/$/, ""));
}

export function parseGitignoreToGlobs(text) {
  if (!text || typeof text !== "string") return [];
  const out = [];
  const seen = new Set();
  const push = (glob) => {
    if (glob && !seen.has(glob)) {
      seen.add(glob);
      out.push(glob);
    }
  };
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("!")) continue;
    const anchored = trimmed.startsWith("/");
    const dirOnly = trimmed.endsWith("/");
    const body = trimmed.replace(/^\/+/, "").replace(/\/+$/, "");
    if (!body) continue;
    if (body === ".git" || body === "node_modules" || body === ".guardrails" || body.startsWith(".guardrails/")) continue;
    const hasGlob = /[*?[\]]/.test(body);
    const hasSlash = body.includes("/");
    if (dirOnly) {
      push(anchored || hasSlash ? `${body}/**` : `**/${body}/**`);
    } else if (hasGlob) {
      push(anchored || hasSlash ? body : `**/${body}`);
    } else if (anchored || hasSlash) {
      push(body);
      if (!/\.[a-z0-9]+$/i.test(body)) push(`${body}/**`);
    } else {
      push(`**/${body}`);
      if (!/\.[a-z0-9]+$/i.test(body)) push(`**/${body}/**`);
    }
  }
  return out;
}

export function loadGitignoreGlobs(root) {
  try {
    const abs = path.join(root, ".gitignore");
    if (!fs.existsSync(abs)) return [];
    return parseGitignoreToGlobs(fs.readFileSync(abs, "utf8"));
  } catch {
    return [];
  }
}
