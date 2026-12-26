#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const ROOT = process.cwd();
const STATE_DIR = path.join(ROOT, ".guardrails");
const STATE_FILE = path.join(STATE_DIR, "verify-state.json");
const EVIDENCE_DIR = path.join(STATE_DIR, "evidence");
const LOG_FILE = path.join(STATE_DIR, "verify-launch.log");

const args = process.argv.slice(2);
const cmd = args[0] ?? "--doctor";

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch {
    return null;
  }
}

function pidAlive(pid) {
  if (!pid || typeof pid !== "number") return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function hasFile(rel) {
  return fs.existsSync(path.join(ROOT, rel));
}

function doctor() {
  const pkgPath = path.join(ROOT, "package.json");
  const pkg = hasFile("package.json") ? JSON.parse(fs.readFileSync(pkgPath, "utf8")) : {};
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const rows = [];
  rows.push([hasFile("package.json") ? "PASS" : "FAIL", "package.json", pkg.name ?? "missing"]);
  if (!hasFile("docs/feature-map.md")) {
    rows.push(["WARN", "docs/feature-map.md", "missing"]);
  } else {
    const fm = fs.readFileSync(path.join(ROOT, "docs/feature-map.md"), "utf8");
    const isStub = /_\(fill in|_\(\.\.\.\)_/.test(fm);
    rows.push([isStub ? "WARN" : "PASS", "docs/feature-map.md", isStub ? "template placeholders remain" : "populated"]);
  }
  rows.push([hasFile(".guardrails/BACKGROUND.md") ? "PASS" : "WARN", ".guardrails/BACKGROUND.md", "background context"]);
  if (deps.playwright || deps["@playwright/test"]) {
    rows.push(["PASS", "playwright", "available for real-user browser verification"]);
  } else {
    rows.push(["WARN", "playwright", "not installed (install if running automated UI verification)"]);
  }
  const state = readState();
  if (state?.pid) {
    rows.push([pidAlive(state.pid) ? "PASS" : "WARN", "managed process", `pid=${state.pid} url=${state.url ?? "n/a"}`]);
  }
  const fail = rows.filter((r) => r[0] === "FAIL").length;
  for (const [s, k, v] of rows) console.log(`${s.padEnd(4)}  ${k} — ${v}`);
  process.exit(fail ? 1 : 0);
}

function readVerifyConfig() {
  for (const name of ["guard.config.mjs", "guard.config.js", "guardrails.config.mjs", "guardrails.config.js"]) {
    const p = path.join(ROOT, name);
    if (!fs.existsSync(p)) continue;
    const text = fs.readFileSync(p, "utf8");
    const block = text.match(/\bverify\s*:\s*\{([\s\S]*?)\}/);
    if (!block) return {};
    const cmdM = block[1].match(/\bcmd\s*:\s*["']([^"']+)["']/);
    const urlM = block[1].match(/\burl\s*:\s*["']([^"']+)["']/);
    return { cmd: cmdM?.[1], url: urlM?.[1] };
  }
  return {};
}

function launch() {
  const cfg = readVerifyConfig();
  const url = process.env.VERIFY_URL || cfg.url || "http://127.0.0.1:5173";
  const devCmd = process.env.VERIFY_CMD || cfg.cmd || "pnpm dev";
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const logFd = fs.openSync(LOG_FILE, "a");
  const child = spawn(devCmd, {
    cwd: ROOT,
    shell: true,
    detached: true,
    stdio: ["ignore", logFd, logFd],
  });
  child.unref();
  fs.writeFileSync(STATE_FILE, JSON.stringify({ pid: child.pid, url, cmd: devCmd, startedAt: new Date().toISOString() }, null, 2));
  console.log(`Launched pid=${child.pid} (${devCmd}) url=${url}`);
  console.log(`Log: ${LOG_FILE}`);
}

function evidence() {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = path.join(EVIDENCE_DIR, `run-${stamp}.txt`);
  const state = readState();
  const body = [
    `timestamp: ${new Date().toISOString()}`,
    `url: ${state?.url ?? "not-launched"}`,
    `pid: ${state?.pid ?? "none"}`,
    `note: replace with real Playwright screenshot / API trace paths from create-verification-skill`,
  ].join("\n");
  fs.writeFileSync(target, body + "\n");
  console.log(`Evidence written: ${target}`);
}

function cleanup() {
  const state = readState();
  if (!state?.pid) {
    console.log("No managed verify process recorded.");
    return;
  }
  if (pidAlive(state.pid)) {
    try {
      process.kill(-state.pid, "SIGTERM");
    } catch {
      try {
        process.kill(state.pid, "SIGTERM");
      } catch {
        void 0;
      }
    }
    console.log(`Stopped managed verify process group pid=${state.pid}`);
  } else {
    console.log(`Managed pid=${state.pid} was not running.`);
  }
  fs.rmSync(STATE_FILE, { force: true });
}

if (cmd === "--doctor") doctor();
else if (cmd === "--launch") launch();
else if (cmd === "--evidence") evidence();
else if (cmd === "--cleanup") cleanup();
else {
  console.error("Usage: node scripts/verify.mjs [--doctor | --launch | --evidence | --cleanup]");
  process.exit(2);
}
