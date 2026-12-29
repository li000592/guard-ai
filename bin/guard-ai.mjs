#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseTools, runInit } from "../src/init.mjs";
import { findConfigFile, loadUserConfig } from "../src/config.mjs";
import { runBaseline, runCheck, runDoctor, runLint } from "../src/doctor.mjs";
import { runIntegrity } from "../src/integrity.mjs";
import { runVerifyDeps } from "../src/verify-deps.mjs";
import { runInitWizard } from "../src/wizard.mjs";
import {
  appendAutoLog,
  appendLog,
  formatBurnInHint,
  formatReport,
  isBurnInEnabled,
  setBurnIn,
} from "../src/telemetry.mjs";
import { createStyler, formatBanner, formatBurnInOutput, formatStatusOutput } from "../src/ui.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8"));
const VERSION = pkg.version ?? "0.1.0";

const styler = createStyler();
const BANNER = formatBanner(VERSION, styler);

const USAGE = `${BANNER} — Vite+ style unified AI engineering guardrails

Usage:
  gai                                    Interactive setup wizard (after local install: \`./node_modules/.bin/gai\`)
  gai init [dir] [options]               Scaffold guard.config.mjs, AGENTS.md, rules & verify harness
  gai check [dir]                        All-in-one check (lint + integrity + doc refs + verify --doctor)
  gai lint [dir]                         Run guardrail lint (vp lint / eslint / ratchet baseline)
  gai baseline [dir] [--json]            Snapshot legacy violations into .guardrails/baseline.json (strict ratchet)
  gai integrity [dir]                    Catch AI test tampering (.skip/.only, lowered coverage, bare suppressions)
  gai verify-deps [dir] [pkg...]         Catch hallucinated (404), deprecated, or <7d-old npm packages
  gai doctor [dir]                       Inspect installation health, config & stale doc refs
  gai burn-in [dir] [on|off|status]      Toggle or inspect burn-in telemetry mode
  gai log [dir] --event <type> [...]     Record burn-in outcome (catch | false-positive | override | skill | note)
  gai report [dir]                       Summarize burn-in telemetry from .guardrails/log.jsonl

Options (init):
  -y, --yes                     Skip interactive wizard (use auto-detected defaults)
  --dry-run                     Print planned changes without writing files
  --stack <tauri|web|electron|drogon>  Override auto-detected stack
  --tools <list>                Comma-separated: antigravity,cursor,claude,copilot (default: all)
  --strict-react                Enable ui-guardrails/no-product-use-effect rule
  --multi-product               Inject Drogon multi-product hardware isolation rules
  --no-multi-product            Keep single-product Drogon rules even if platforms/ exists
  --compact / --no-compact      Inject compact AGENTS.md block (matrix + CLI commands only)
  --burn-in / --no-burn-in      Enable or disable burn-in telemetry logging
  --force                       Overwrite user-edited managed files
  -v, --version                 Print version
  -h, --help                    Show this help
`;

function parseArgs(argv) {
  const args = argv.slice(2);
  if (args.includes("-h") || args.includes("--help")) return { help: true };
  if (args.includes("-v") || args.includes("--version")) return { version: true };
  if (!args.length) {
    return { cmd: "init", dir: ".", yes: false, dryRun: false, strictReact: undefined, multiProduct: undefined, compactAgents: undefined, burnIn: undefined, force: false, tools: null, stack: null, explicitFlags: false };
  }
  const cmd = args[0];
  const opts = { cmd, dir: ".", mode: null, all: false, json: false, packages: [], yes: false, dryRun: false, strictReact: undefined, multiProduct: undefined, compactAgents: undefined, burnIn: undefined, force: false, tools: null, stack: null, explicitFlags: false, event: null, target: null, msg: null };
  const positionals = [];
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "-y" || a === "--yes") opts.yes = true;
    else if (a === "--all") opts.all = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--dry-run") { opts.dryRun = true; opts.explicitFlags = true; }
    else if (a === "--strict-react") { opts.strictReact = true; opts.explicitFlags = true; }
    else if (a === "--multi-product") { opts.multiProduct = true; opts.explicitFlags = true; }
    else if (a === "--no-multi-product") { opts.multiProduct = false; opts.explicitFlags = true; }
    else if (a === "--compact") { opts.compactAgents = true; opts.explicitFlags = true; }
    else if (a === "--no-compact") { opts.compactAgents = false; opts.explicitFlags = true; }
    else if (a === "--burn-in") { opts.burnIn = true; opts.explicitFlags = true; }
    else if (a === "--no-burn-in") { opts.burnIn = false; opts.explicitFlags = true; }
    else if (a === "--force") { opts.force = true; opts.explicitFlags = true; }
    else if (a === "--tools" && i + 1 < args.length) { opts.tools = args[++i]; opts.explicitFlags = true; }
    else if (a.startsWith("--tools=")) { opts.tools = a.slice("--tools=".length); opts.explicitFlags = true; }
    else if (a === "--stack" && i + 1 < args.length) { opts.stack = args[++i]; opts.explicitFlags = true; }
    else if (a.startsWith("--stack=")) { opts.stack = a.slice("--stack=".length); opts.explicitFlags = true; }
    else if (a === "--event" && i + 1 < args.length) opts.event = args[++i];
    else if (a.startsWith("--event=")) opts.event = a.slice("--event=".length);
    else if (a === "--target" && i + 1 < args.length) opts.target = args[++i];
    else if (a.startsWith("--target=")) opts.target = a.slice("--target=".length);
    else if (a === "--msg" && i + 1 < args.length) opts.msg = args[++i];
    else if (a.startsWith("--msg=")) opts.msg = a.slice("--msg=".length);
    else if (!a.startsWith("-")) {
      positionals.push(a);
    } else {
      throw new Error("Unknown argument: " + a);
    }
  }

  if (cmd === "burn-in") {
    const modes = new Set(["on", "off", "status"]);
    if (positionals.length === 1 && modes.has(positionals[0])) {
      opts.mode = positionals[0];
    } else if (positionals.length === 1) {
      opts.dir = positionals[0];
      opts.mode = "status";
    } else if (positionals.length === 2 && modes.has(positionals[1])) {
      opts.dir = positionals[0];
      opts.mode = positionals[1];
    } else if (positionals.length === 0) {
      opts.mode = "status";
    } else {
      throw new Error("Usage: gai burn-in [dir] [on|off|status]");
    }
  } else if (cmd === "verify-deps") {
    if (positionals.length > 0 && fs.existsSync(positionals[0]) && fs.statSync(positionals[0]).isDirectory()) {
      opts.dir = positionals[0];
      opts.packages = positionals.slice(1);
    } else {
      opts.packages = positionals;
    }
  } else if (positionals.length <= 1) {
    if (positionals.length === 1) opts.dir = positionals[0];
  } else {
    throw new Error("Unknown argument: " + positionals[1]);
  }

  return opts;
}

async function main() {
  const opts = parseArgs(process.argv);
  if (opts.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (opts.version) {
    console.log(`guard-ai v${VERSION}`);
    process.exit(0);
  }

  let root = path.resolve(opts.dir);
  const startMs = Date.now();

  if (opts.cmd === "init") {
    let stack = opts.stack;
    let toolsRaw = opts.tools;
    let strictReact = opts.strictReact;
    let multiProduct = opts.multiProduct;
    let burnIn = opts.burnIn;
    if (!opts.yes && !opts.explicitFlags && process.stdin.isTTY) {
      const wiz = await runInitWizard(opts.dir, VERSION);
      if (wiz.cancelled) {
        console.log("Cancelled.");
        return;
      }
      root = wiz.root;
      stack = wiz.stack;
      toolsRaw = wiz.tools;
      strictReact = wiz.strictReact;
      multiProduct = wiz.multiProduct;
      burnIn = wiz.burnIn;
    }
    const { config: userConfig } = await loadUserConfig(root);
    const { text, plan } = runInit(root, {
      dryRun: opts.dryRun,
      strictReact,
      multiProduct,
      compactAgents: opts.compactAgents,
      burnIn,
      force: opts.force,
      tools: toolsRaw ? parseTools(toolsRaw) : undefined,
      stack,
      userConfig,
    });
    console.log(BANNER);
    console.log(formatStatusOutput(text, styler));
    if (!opts.dryRun) {
      appendAutoLog(
        root,
        { cmd: "init", exitCode: 0, durationMs: Date.now() - startMs, target: plan.info.stack.kind },
        plan.burnIn,
      );
    }
  } else if (opts.cmd === "baseline") {
    if (!opts.json) console.log(BANNER);
    const res = await runBaseline(root, { strict: true, json: opts.json });
    console.log(opts.json ? res.text : formatStatusOutput(res.text, styler));
    process.exit(res.exitCode);
  } else if (opts.cmd === "lint") {
    console.log(BANNER);
    const { config: userConfig } = await loadUserConfig(root);
    const burnOn = isBurnInEnabled(root, userConfig);
    const res = await runLint(root);
    console.log(formatStatusOutput(res.text, styler));
    const rec = appendAutoLog(
      root,
      { cmd: "lint", exitCode: res.exitCode, durationMs: Date.now() - startMs, rules: res.rules ?? [] },
      burnOn,
    );
    const hint = formatBurnInHint(root, burnOn, rec?.rules ?? []);
    if (hint) console.log(formatBurnInOutput(hint, styler));
    process.exit(res.exitCode);
  } else if (opts.cmd === "integrity") {
    console.log(BANNER);
    const { config: userConfig } = await loadUserConfig(root);
    const burnOn = isBurnInEnabled(root, userConfig);
    const res = runIntegrity(root);
    console.log(formatStatusOutput(res.text, styler));
    const rec = appendAutoLog(
      root,
      {
        cmd: "integrity",
        exitCode: res.exitCode,
        durationMs: Date.now() - startMs,
        fail: res.fail,
        warn: res.warn,
        rules: (res.findings ?? []).map((f) => ({
          ruleId: f.kind ?? "integrity",
          severity: f.severity === "FAIL" ? "error" : "warn",
          file: f.file,
        })),
      },
      burnOn,
    );
    const hint = formatBurnInHint(root, burnOn, rec?.rules ?? []);
    if (hint) console.log(formatBurnInOutput(hint, styler));
    process.exit(res.exitCode);
  } else if (opts.cmd === "verify-deps") {
    console.log(BANNER);
    const { config: userConfig } = await loadUserConfig(root);
    const res = await runVerifyDeps(root, { packages: opts.packages, all: opts.all });
    console.log(formatStatusOutput(res.text, styler));
    appendAutoLog(
      root,
      { cmd: "verify-deps", exitCode: res.exitCode, durationMs: Date.now() - startMs, fail: res.fail, warn: res.warn },
      isBurnInEnabled(root, userConfig),
    );
    process.exit(res.exitCode);
  } else if (opts.cmd === "doctor") {
    console.log(BANNER);
    const { config: userConfig } = await loadUserConfig(root);
    const res = runDoctor(root, userConfig);
    console.log(formatStatusOutput(res.text, styler));
    appendAutoLog(
      root,
      { cmd: "doctor", exitCode: res.exitCode, durationMs: Date.now() - startMs, fail: res.fail, warn: res.warn },
      isBurnInEnabled(root, userConfig),
    );
    process.exit(res.exitCode);
  } else if (opts.cmd === "check") {
    console.log(BANNER);
    const { config: userConfig } = await loadUserConfig(root);
    const burnOn = isBurnInEnabled(root, userConfig);
    const res = await runCheck(root);
    console.log(formatStatusOutput(res.text, styler));
    const rec = appendAutoLog(
      root,
      { cmd: "check", exitCode: res.exitCode, durationMs: Date.now() - startMs, rules: res.rules ?? [] },
      burnOn,
    );
    const hint = formatBurnInHint(root, burnOn, rec?.rules ?? []);
    if (hint) console.log(formatBurnInOutput(hint, styler));
    process.exit(res.exitCode);
  } else if (opts.cmd === "burn-in") {
    if (opts.mode === "on" || opts.mode === "off") {
      const next = setBurnIn(root, opts.mode === "on");
      const target = findConfigFile(root) ?? path.join(".guardrails", "manifest.json");
      console.log(`burn-in mode: ${next ? "ON" : "OFF"} (${path.join(root, target)})`);
    } else {
      const { config: userConfig } = await loadUserConfig(root);
      console.log(`burn-in mode: ${isBurnInEnabled(root, userConfig) ? "ON" : "OFF"}`);
    }
  } else if (opts.cmd === "log") {
    if (!opts.event) throw new Error("--event is required (catch | false-positive | override | skill | note)");
    const { config: userConfig } = await loadUserConfig(root);
    if (!isBurnInEnabled(root, userConfig)) {
      console.log("Skipped: burn-in mode is OFF. Enable with: gai burn-in on");
      return;
    }
    const rec = appendLog(root, { event: opts.event, target: opts.target ?? undefined, msg: opts.msg ?? undefined });
    console.log("Logged:", JSON.stringify(rec));
  } else if (opts.cmd === "report") {
    console.log(BANNER);
    console.log(formatBurnInOutput(formatReport(root), styler));
  } else {
    throw new Error("Unknown command: " + opts.cmd);
  }
}

main().catch((err) => {
  console.error("error:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
