import fs from "node:fs";
import path from "node:path";
import { isCppPath, isCppTestPath, isIgnoredCppPath, scanCpp } from "./cpp-scan.mjs";

const SYSTEM_CALL_RE = /\b(?:std::)?(?:system|popen)\s*\(/g;
const ETC_CONFIG_RE = /\/etc\/config\//;
const WRITE_API_RE = /\b(?:std::ofstream|ofstream)\b|\b(?:fopen|std::filesystem::rename|rename)\s*\(/;
const UCI_CMD_RE = /aircraft\/uci\/cmd\//;
const RETAIN_TRUE_RE = /,\s*true\s*\)|retained\s*[:=]\s*true|retain\s*[:=]\s*true/i;

function walkFiles(root, ignores = []) {
  const out = [];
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
      const abs = path.join(cur, ent.name);
      const rel = path.relative(root, abs).split(path.sep).join("/");
      if (ent.isDirectory()) {
        if (!isIgnoredCppPath(rel + "/", ignores)) stack.push(abs);
        continue;
      }
      if (!isIgnoredCppPath(rel, ignores)) out.push({ abs, rel });
    }
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

function isUnderDir(rel, dir) {
  if (!dir) return false;
  const clean = dir.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  return rel === clean || rel.startsWith(clean + "/");
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === "\n") line += 1;
  }
  return line;
}

export function isOpenWrtRepo(root, files = null) {
  if (fs.existsSync(path.join(root, "deploy", "openwrt"))) return true;
  if (fs.existsSync(path.join(root, "services", "mqtt-uci-cpp"))) return true;
  const list = files ?? walkFiles(root);
  return list.some((f) => f.rel.includes("openwrt") || f.rel.includes("mqtt-uci-cpp"));
}

export function runOpenWrtLint(root, options = {}) {
  const start = Date.now();
  const ignores = Array.isArray(options.ignores) ? options.ignores : [];
  const files = Array.isArray(options.files)
    ? options.files
        .map((entry) => {
          const raw = String(entry ?? "").trim();
          if (!raw) return null;
          const abs = path.isAbsolute(raw) ? raw : path.resolve(root, raw);
          const rel = path.relative(root, abs).split(path.sep).join("/");
          if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
          if (!fs.existsSync(abs) || isIgnoredCppPath(rel, ignores)) return null;
          return { abs, rel };
        })
        .filter(Boolean)
        .sort((a, b) => a.rel.localeCompare(b.rel))
    : walkFiles(root, ignores);
  const enabled = options.force === true || isOpenWrtRepo(root, files);
  if (!enabled) {
    return { skipped: true, findings: [], fail: 0, warn: 0, exitCode: 0, text: "" };
  }

  const uciWriter =
    typeof options.uciWriter === "string"
      ? options.uciWriter
      : fs.existsSync(path.join(root, "services", "mqtt-uci-cpp"))
        ? "services/mqtt-uci-cpp"
        : null;

  const findings = [];
  const push = (severity, rule, file, line, message) => {
    findings.push({ severity, rule, file, line, message: `${file}:${line}: ${message}` });
  };

  let scannedCpp = 0;
  let scannedCmake = 0;

  for (const file of files) {
    if (path.basename(file.rel) === "CMakeLists.txt") {
      const content = fs.readFileSync(file.abs, "utf8");
      if (/\b(?:add_executable|add_library)\s*\(/.test(content)) {
        scannedCmake += 1;
        if (!/-Werror\b/.test(content)) {
          push(
            "WARN",
            "openwrt/cmake-missing-werror",
            file.rel,
            1,
            "missing -Werror in CMakeLists.txt; add target_compile_options(... PRIVATE -Wall -Wextra -Werror)",
          );
        }
      }
      continue;
    }

    if (!isCppPath(file.rel)) continue;
    scannedCpp += 1;
    const raw = fs.readFileSync(file.abs, "utf8");
    const isTest = isCppTestPath(file.rel);
    const { stripped: code } = scanCpp(raw);

    if (!isTest) {
      SYSTEM_CALL_RE.lastIndex = 0;
      let m;
      while ((m = SYSTEM_CALL_RE.exec(code)) !== null) {
        const line = lineNumberAt(code, m.index);
        push(
          "FAIL",
          "openwrt/no-system-or-popen",
          file.rel,
          line,
          "avoid system()/popen() (shell injection, signals, hard to mock); use fork()+execvp() or posix_spawn() with timeout",
        );
      }
    }

    if (!isTest && uciWriter && !isUnderDir(file.rel, uciWriter)) {
      const rawLines = raw.split(/\r?\n/);
      if (ETC_CONFIG_RE.test(raw) && WRITE_API_RE.test(code)) {
        const idx = rawLines.findIndex((l) => ETC_CONFIG_RE.test(l));
        push(
          "FAIL",
          "openwrt/no-direct-uci-write-outside-writer",
          file.rel,
          idx >= 0 ? idx + 1 : 1,
          `direct write to /etc/config/ outside single writer (${uciWriter}); publish aircraft/uci/cmd/{pkg}/{section} instead`,
        );
      }
    }

    const rawLines = raw.split(/\r?\n/);
    for (let i = 0; i < rawLines.length; i += 1) {
      if (UCI_CMD_RE.test(rawLines[i]) && RETAIN_TRUE_RE.test(rawLines[i])) {
        push(
          "FAIL",
          "openwrt/no-retained-uci-cmd",
          file.rel,
          i + 1,
          "aircraft/uci/cmd/* must use retained=false to prevent replaying stale commands on reconnect",
        );
      }
    }
  }

  const fail = findings.filter((f) => f.severity === "FAIL").length;
  const warn = findings.filter((f) => f.severity === "WARN").length;
  const status = fail ? "FAIL" : warn ? "WARN" : "PASS";
  const header = `${status}  openwrt lint (${Date.now() - start}ms) — ${
    findings.length === 0
      ? `0 findings (${scannedCpp} C++ files, ${scannedCmake} CMakeLists)`
      : `${fail} fail, ${warn} warn (${scannedCpp} C++ files, ${scannedCmake} CMakeLists)`
  }`;
  const details = findings.map((f) => `  ${f.severity.padEnd(4)}  ${f.rule}  ${f.message}`);
  return { skipped: false, findings, fail, warn, exitCode: fail ? 1 : 0, text: [header, ...details].join("\n") };
}
