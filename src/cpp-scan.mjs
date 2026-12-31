/**
 * Pure-JS C++ lexer and shared NOLINT scanner.
 *
 * Phase 2 AST work should prefer web-tree-sitter (WASM) over native N-API
 * bindings so guard-ai keeps a no-native-compile install.
 *
 * NOLINT policy (C++):
 * - Check names are required; https:// URLs are a JS/TS suppression rule, not a C++ one.
 * - Bare NOLINT / NOLINTNEXTLINE / NOLINTBEGIN, empty (), and any '*' glob are rejected.
 * - NOLINTEND must repeat the same check list as its NOLINTBEGIN.
 *   clang-tidy allows a bare // NOLINTEND to close the nearest block; guard-ai does not.
 */

import { globToRegExp } from "./custom-rules.mjs";

const CPP_EXT_RE = /\.(?:c|cc|cpp|cxx|h|hh|hpp|hxx|ipp|inl)$/i;
const IGNORE_DIR_RE = /(?:^|\/)(?:build|target|vendor|models|views|third_party|3rdparty|node_modules|\.git|cmake-build-[^/]+)(?:\/|$)/;
const NOLINT_RE = /\bNOLINT(BEGIN|END|NEXTLINE)?\b(?:\(([^)]*)\))?/g;

export function isCppPath(file) {
  return CPP_EXT_RE.test(String(file).split("\\").join("/"));
}

function matchesIgnorePattern(norm, rawPattern) {
  const pat = String(rawPattern ?? "").replace(/\\/g, "/").replace(/^\.\//, "").trim();
  if (!pat) return false;
  if (!/[*?]/.test(pat)) {
    const clean = pat.replace(/\/+$/, "");
    if (!clean) return false;
    return norm === clean || norm.startsWith(clean + "/") || norm.includes("/" + clean + "/");
  }
  const re = globToRegExp(pat);
  return re.test(norm) || re.test(norm.replace(/\/$/, ""));
}

export function isIgnoredCppPath(file, ignores = []) {
  const norm = String(file).split("\\").join("/").replace(/^\.\//, "");
  if (IGNORE_DIR_RE.test(norm)) return true;
  if (Array.isArray(ignores) && ignores.length > 0) {
    return ignores.some((pat) => matchesIgnorePattern(norm, pat));
  }
  return false;
}

export function isCppTestPath(file, content = "") {
  const norm = String(file).split("\\").join("/");
  if (/(?:^|\/)(?:__tests__|tests?|e2e)\//.test(norm)) return true;
  if (/(?:^|\/)test_[^/]+\.(?:cc|cpp|cxx)$/i.test(norm)) return true;
  if (/(?:_test|Test)\.(?:cc|cpp|cxx)$/.test(norm)) return true;
  return /#\s*include\s*[<"](?:drogon\/drogon_test\.h|gtest\/gtest\.h)[>"]/.test(content);
}

export const DEFAULT_CPP_DIRS = {
  core: ["core"],
  hal: ["hal"],
  infra: ["infra"],
  platforms: ["platforms", "src/platforms"],
  unitTests: ["tests/unit"],
  httpTests: ["tests/http", "tests/integration"],
};

export function resolveCppDirs(dirs = {}) {
  const out = {};
  for (const [key, fallback] of Object.entries(DEFAULT_CPP_DIRS)) {
    const value = dirs?.[key];
    out[key] = Array.isArray(value) && value.length
      ? value.map((item) => String(item).replace(/\\/g, "/").replace(/\/$/, ""))
      : fallback;
  }
  return out;
}

export function pathUnderDirs(file, dirs) {
  const norm = String(file).split("\\").join("/");
  return dirs.some((dir) => norm === dir || norm.startsWith(dir + "/"));
}

function buildLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

function lineOfStarts(starts, index) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

export function isIdentChar(c) {
  return Boolean(c) && /[A-Za-z0-9_]/.test(c);
}

function matchRawPrefix(source, i) {
  const rest = source.slice(i);
  const m = rest.match(/^(?:u8|u|U|L)?R"/);
  return m ? m[0].length : 0;
}

function matchStringPrefix(source, i) {
  const rest = source.slice(i);
  const m = rest.match(/^(?:u8|u|U|L)(?=["'])/);
  return m ? m[0].length : 0;
}

function ppActive(stack) {
  return stack.every((frame) => frame.active);
}

function evalPpCond(kind, expr) {
  const text = expr.trim();
  if (kind === "if" || kind === "elif") {
    if (text === "0") return false;
    if (text === "1") return true;
    return true;
  }
  return true;
}

function readDirective(source, i) {
  let j = i;
  while (j < source.length && (source[j] === " " || source[j] === "\t")) j += 1;
  if (source[j] !== "#") return null;
  j += 1;
  while (j < source.length && (source[j] === " " || source[j] === "\t")) j += 1;
  const start = j;
  while (j < source.length && /[A-Za-z]/.test(source[j])) j += 1;
  const kind = source.slice(start, j);
  if (!/^(?:if|ifdef|ifndef|elif|else|endif)$/.test(kind)) return null;
  const exprStart = j;
  while (j < source.length && source[j] !== "\n") j += 1;
  return { kind, expr: source.slice(exprStart, j), end: j };
}

/**
 * Lex C++ source into comments, an active-code mask, and brace scopes.
 * Inactive `#if 0` regions stay lexed so strings/comments cannot desync the scanner,
 * but they are blanked out of `stripped`.
 */
export function scanCpp(source, { stripStrings = true } = {}) {
  const text = String(source ?? "");
  const lineStarts = buildLineStarts(text);
  const lineOf = (index) => lineOfStarts(lineStarts, index);
  const stripped = text.split("");
  const comments = [];
  const braces = [];
  const pp = [];
  const rootScope = { start: -1, end: text.length, parent: null, children: [] };
  const scopes = [rootScope];
  const scopeStack = [rootScope];
  let i = 0;
  let line = 1;
  let lineStart = true;
  let inNumber = false;
  let braceDepth = 0;

  const syncLine = () => {
    while (line < lineStarts.length && lineStarts[line] <= i) line += 1;
  };

  const blank = (from, to) => {
    for (let k = from; k < to; k += 1) {
      if (stripped[k] !== "\n") stripped[k] = " ";
    }
  };

  while (i < text.length) {
    syncLine();
    if (lineStart) {
      const dir = readDirective(text, i);
      if (dir) {
        const parentActive = ppActive(pp);
        if (dir.kind === "if" || dir.kind === "ifdef" || dir.kind === "ifndef") {
          const cond = evalPpCond(dir.kind === "if" ? "if" : "ifdef", dir.expr);
          pp.push({ parentActive, active: parentActive && cond, taken: parentActive && cond });
        } else if (dir.kind === "elif" && pp.length) {
          const frame = pp[pp.length - 1];
          if (frame.taken) frame.active = false;
          else {
            frame.active = frame.parentActive && evalPpCond("elif", dir.expr);
            if (frame.active) frame.taken = true;
          }
        } else if (dir.kind === "else" && pp.length) {
          const frame = pp[pp.length - 1];
          frame.active = frame.parentActive && !frame.taken;
          frame.taken = true;
        } else if (dir.kind === "endif" && pp.length) {
          pp.pop();
        }
        i = dir.end;
        lineStart = false;
        inNumber = false;
        continue;
      }
    }

    const c = text[i];
    const next = text[i + 1];
    const active = ppActive(pp);

    if (c === "\n") {
      lineStart = true;
      inNumber = false;
      i += 1;
      continue;
    }
    if (c !== " " && c !== "\t" && c !== "\r") lineStart = false;

    const rawPrefix = matchRawPrefix(text, i);
    if (rawPrefix) {
      const delimStart = i + rawPrefix;
      let delimEnd = delimStart;
      while (delimEnd < text.length && text[delimEnd] !== "(" && text[delimEnd] !== "\n") delimEnd += 1;
      if (text[delimEnd] === "(") {
        const delim = text.slice(delimStart, delimEnd);
        const close = ")" + delim + '"';
        const end = text.indexOf(close, delimEnd + 1);
        const stop = end < 0 ? text.length : end + close.length;
        if (stripStrings) blank(i, stop);
        i = stop;
        inNumber = false;
        continue;
      }
    }

    const strPrefix = matchStringPrefix(text, i);
    if ((strPrefix && (text[i + strPrefix] === '"' || text[i + strPrefix] === "'")) || c === '"' || c === "'") {
      const quoteIndex = strPrefix ? i + strPrefix : i;
      const quote = text[quoteIndex];
      if (quote === "'" && inNumber && /[0-9a-fA-F]/.test(text[quoteIndex + 1] ?? "")) {
        i = quoteIndex + 1;
        continue;
      }
      let j = quoteIndex + 1;
      if (quote === '"') {
        while (j < text.length) {
          if (text[j] === "\\") {
            j += 2;
            continue;
          }
          if (text[j] === '"' || text[j] === "\n") break;
          j += 1;
        }
        if (text[j] === '"') j += 1;
      } else {
        while (j < text.length) {
          if (text[j] === "\\") {
            j += 2;
            continue;
          }
          if (text[j] === "'" || text[j] === "\n") break;
          j += 1;
        }
        if (text[j] === "'") j += 1;
      }
      if (stripStrings) blank(i, j);
      i = j;
      inNumber = false;
      continue;
    }

    if (c === "/" && next === "/") {
      let j = i + 2;
      while (j < text.length) {
        if (text[j] === "\\" && (text[j + 1] === "\n" || (text[j + 1] === "\r" && text[j + 2] === "\n"))) {
          j += text[j + 1] === "\r" ? 3 : 2;
          continue;
        }
        if (text[j] === "\n") break;
        j += 1;
      }
      comments.push({
        start: i,
        end: j,
        line,
        text: text.slice(i + 2, j),
        raw: text.slice(i, j),
        active,
      });
      blank(i, j);
      i = j;
      inNumber = false;
      continue;
    }

    if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end < 0 ? text.length : end + 2;
      comments.push({
        start: i,
        end: stop,
        line,
        text: text.slice(i + 2, end < 0 ? text.length : end),
        raw: text.slice(i, stop),
        active,
      });
      blank(i, stop);
      i = stop;
      inNumber = false;
      continue;
    }

    if (!active && c !== "\n") {
      stripped[i] = " ";
      i += 1;
      inNumber = false;
      continue;
    }

    if (!inNumber && (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(next ?? "")))) {
      const prev = text[i - 1];
      if (!isIdentChar(prev)) inNumber = true;
    } else if (inNumber && !/[0-9a-zA-Z._']/.test(c)) {
      inNumber = false;
    }

    if (c === "{") {
      braces.push({ type: "open", index: i, depth: braceDepth, line });
      const parent = scopeStack[scopeStack.length - 1];
      const scope = { start: i, end: text.length, parent, children: [] };
      parent.children.push(scope);
      scopeStack.push(scope);
      scopes.push(scope);
      braceDepth += 1;
    } else if (c === "}") {
      braceDepth = Math.max(0, braceDepth - 1);
      braces.push({ type: "close", index: i, depth: braceDepth, line });
      if (scopeStack.length > 1) {
        scopeStack[scopeStack.length - 1].end = i;
        scopeStack.pop();
      }
    }

    i += 1;
  }

  return { source: text, stripped: stripped.join(""), comments, braces, scopes, lineStarts, lineOf };
}

function normalizeChecks(raw) {
  return String(raw ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function checksKey(checks) {
  return checks.join(",");
}

function nolintFinding(kind, line, message) {
  return { severity: "FAIL", kind, line, message };
}

function asScanned(content) {
  return content && typeof content === "object" && Array.isArray(content.comments) ? content : scanCpp(content);
}

export function scanCppNolint(content) {
  const { comments } = asScanned(content);
  const findings = [];
  const stack = [];

  for (const comment of comments) {
    NOLINT_RE.lastIndex = 0;
    let match;
    while ((match = NOLINT_RE.exec(comment.text))) {
      const suffix = match[1] ?? "";
      const hasParens = match[0].includes("(");
      const checks = normalizeChecks(match[2]);
      const token = match[0];
      const line = comment.line;

      if (!hasParens || checks.length === 0) {
        findings.push(
          nolintFinding(
            "cpp/no-bare-nolint",
            line,
            suffix === "END"
              ? `bare ${token}: guard-ai requires NOLINTEND(check-name) matching the NOLINTBEGIN list; clang-tidy allows a bare NOLINTEND, this repo does not`
              : `bare ${token}: name the exact clang-tidy check, e.g. NOLINT(bugprone-use-after-move); wildcards and empty lists are rejected`,
          ),
        );
        if (suffix === "BEGIN") stack.push({ key: "", line, invalid: true });
        continue;
      }

      if (checks.some((name) => name.includes("*"))) {
        findings.push(
          nolintFinding(
            "cpp/no-bare-nolint",
            line,
            `${token}: wildcard check names are rejected; list exact clang-tidy checks`,
          ),
        );
        if (suffix === "BEGIN") stack.push({ key: checksKey(checks), line, invalid: true });
        continue;
      }

      if (suffix === "BEGIN") {
        stack.push({ key: checksKey(checks), line, invalid: false });
        continue;
      }

      if (suffix === "END") {
        const top = stack.pop();
        if (!top) {
          findings.push(
            nolintFinding("cpp/nolint-pair-integrity", line, `${token} has no matching NOLINTBEGIN`),
          );
        } else if (top.key !== checksKey(checks)) {
          findings.push(
            nolintFinding(
              "cpp/nolint-pair-integrity",
              line,
              `${token} does not match NOLINTBEGIN(${top.key}) at line ${top.line}; guard-ai requires NOLINTEND to repeat the same check list in the same order`,
            ),
          );
        }
      }
    }
  }

  for (const open of stack) {
    findings.push(
      nolintFinding(
        "cpp/nolint-pair-integrity",
        open.line,
        `NOLINTBEGIN(${open.key || "..."}) at line ${open.line} has no matching NOLINTEND`,
      ),
    );
  }

  return findings;
}

export function enclosingScope(scopes, index) {
  let best = scopes[0];
  for (const scope of scopes) {
    if (scope.start < index && index <= scope.end && scope.start >= best.start) best = scope;
  }
  return best;
}

export function scopeStartingAt(scopes, braceIndex) {
  let lo = 0;
  let hi = scopes.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const start = scopes[mid].start;
    if (start === braceIndex) return scopes[mid];
    if (start < braceIndex) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

export function enclosingBlock(stripped, index, scopes) {
  if (scopes) {
    const scope = enclosingScope(scopes, index);
    const start = scope.parent ? scope.start : 0;
    const end = scope.parent ? scope.end : stripped.length;
    return { start, end, text: stripped.slice(start, end + (scope.parent ? 1 : 0)) };
  }
  let depth = 0;
  let start = 0;
  for (let i = index; i >= 0; i -= 1) {
    if (stripped[i] === "}") depth += 1;
    else if (stripped[i] === "{") {
      if (depth === 0) {
        start = i;
        break;
      }
      depth -= 1;
    }
  }
  depth = 0;
  let end = stripped.length;
  for (let i = start; i < stripped.length; i += 1) {
    if (stripped[i] === "{") depth += 1;
    else if (stripped[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  return { start, end, text: stripped.slice(start, end + 1) };
}
