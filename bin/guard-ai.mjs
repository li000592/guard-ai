#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, resolveInitMode } from "../src/cli-args.mjs";
import { parseTools, runInit } from "../src/init.mjs";
import { findConfigFile, loadUserConfig } from "../src/config.mjs";
import { runBaseline, runCheck, runDoctor, runLint } from "../src/doctor.mjs";
import { runIntegrity } from "../src/integrity.mjs";
import { runVerifyDeps } from "../src/verify-deps.mjs";
import {
  appendAutoLog,
  appendLog,
  formatBurnInHint,
  formatCatchPrompt,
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

const USAGE = `${BANNER} — unified AI engineering guardrails

Usage:
  gai                                    Open setup wizard in a TTY, print help otherwise
  gai init [dir] [options]               Scaffold guard.config.mjs, AGENTS.md, rules & verify harness
  gai upgrade [dir] [--yes|--dry-run]    Refresh managed guard-ai templates safely (preserves edited files)
  gai check [dir] [--base <ref>]         All-in-one check (lint + integrity + doc refs + verify --doctor)
  gai lint [dir]                         Run guardrail lint (vp lint / eslint / ratchet baseline)
  gai baseline [dir] [--json]            Snapshot legacy violations into .guardrails/baseline.json (strict ratchet)
  gai integrity [dir] [--base <ref>]     Catch AI test tampering (.skip/.only, lowered coverage, bare suppressions)
  gai verify-deps [dir] [pkg...]         Catch hallucinated (404), deprecated, or <7d-old npm packages
  gai doctor [dir]                       Inspect installation health, config & stale doc refs
  gai burn-in [dir] [on|off|status]      Toggle or inspect burn-in telemetry mode
  gai log [dir] --event <type> [...]     Record burn-in outcome (catch | false-positive | override | skill | note)
  gai report [dir]                       Summarize burn-in telemetry from .guardrails/log.jsonl

Options (init / upgrade):
  -y, --yes                     Skip wizard (required in non-interactive shells to write files)
  --dry-run                     Print planned changes without writing files
  --stack <presets>             Override stack/preset(s), e.g. react, electron, tauri, web, cpp, drogon, openwrt
  --level <essential|recommended|strict>  Rule strictness tier (default: recommended)
  --tools <list>                Comma-separated: antigravity,cursor,claude,copilot (default: detected, or antigravity)
  --strict-react                Enable ui-guardrails/no-product-use-effect rule
  --multi-product               Inject Drogon multi-product hardware isolation rules
  --no-multi-product            Keep single-product Drogon rules even if platforms/ exists
  --compact / --no-compact      Inject compact AGENTS.md block (matrix + CLI commands only)
  --burn-in / --no-burn-in      Enable or disable local-only burn-in logging (.guardrails/log.jsonl; no upload)
  --no-ci                       Skip generating .github/workflows/ui-guardrails.yml
  --no-agent                    Skip generating AGENTS.md, BACKGROUND.md, and AI tool folders
  --no-verify                   Skip generating scripts/verify.mjs and docs/feature-map.md
  --force                       Overwrite user-edited managed files

Options (check / integrity):
  --base <ref>                  Compare git diff against <ref> via merge-base (auto-detected in CI)
  --staged                      Check only staged index changes (ideal for pre-commit hooks)
  --skip <list>                 Explicitly skip checks (e.g. --skip integrity); always printed as SKIP

Global options:
  -v, --version                 Print version
  -h, --help                    Show this help
`;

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
  const isInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);

  if (opts.cmd === "init" || opts.cmd === "upgrade") {
    const isUpgrade = opts.cmd === "upgrade";
    const mode = isUpgrade
      ? opts.dryRun
        ? "dry-run"
        : opts.yes || isInteractive
          ? "write"
          : "refuse-non-tty"
      : resolveInitMode(opts, isInteractive);
    if (mode === "help") {
      console.log(USAGE);
      return;
    }
    if (mode === "refuse-non-tty") {
      console.error(
        `error: refusing to write files in a non-interactive shell without --yes. Re-run with \`gai ${opts.cmd} --yes\` (or \`--dry-run\` to preview).`,
      );
      process.exit(1);
    }

    let stack = opts.stack;
    let presets;
    let level = opts.level;
    let toolsRaw = opts.tools;
    let strictReact = opts.strictReact;
    let multiProduct = opts.multiProduct;
    let compactAgents = opts.compactAgents;
    let burnIn = opts.burnIn;
    let force = opts.force;
    if (mode === "wizard") {
      const { runInitWizard } = await import("../src/wizard.mjs");
      const wiz = await runInitWizard(opts.dir, VERSION, {
        stack,
        level,
        tools: toolsRaw,
        strictReact,
        multiProduct,
        compactAgents,
        burnIn,
        ci: opts.ci,
        agent: opts.agent,
        verify: opts.verify,
        force,
      });
      if (wiz.cancelled) {
        console.log("Cancelled.");
        return;
      }
      root = wiz.root;
      stack = wiz.stack;
      presets = wiz.presets;
      level = wiz.level;
      toolsRaw = wiz.tools;
      strictReact = wiz.strictReact;
      multiProduct = wiz.multiProduct;
      compactAgents = wiz.compactAgents;
      burnIn = wiz.burnIn;
      force = wiz.force;
    }
    const { config: userConfig } = await loadUserConfig(root);
    const { text, plan } = runInit(root, {
      dryRun: opts.dryRun,
      strictReact,
      multiProduct,
      compactAgents,
      burnIn,
      ci: opts.ci,
      agent: opts.agent,
      verify: opts.verify,
      level,
      force,
      tools: toolsRaw ? parseTools(toolsRaw) : undefined,
      stack,
      presets,
      prune: isUpgrade,
      userConfig,
    });
    console.log(BANNER);
    console.log(formatStatusOutput(text, styler));
    if (!opts.dryRun) {
      appendAutoLog(
        root,
        { cmd: opts.cmd, exitCode: 0, durationMs: Date.now() - startMs, target: plan.info.stack.kind },
        plan.burnIn,
      );
    }
  } else if (opts.cmd === "baseline") {
    if (!opts.json) console.log(BANNER);
    const { config: userConfig } = await loadUserConfig(root);
    const res = await runBaseline(root, { json: opts.json, userConfig });
    console.log(opts.json ? res.text : formatStatusOutput(res.text, styler));
    process.exit(res.exitCode);
  } else if (opts.cmd === "lint") {
    console.log(BANNER);
    const { config: userConfig } = await loadUserConfig(root);
    const burnOn = isBurnInEnabled(root, userConfig);
    const res = await runLint(root, { userConfig });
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
    const effectiveBase = opts.base ?? userConfig?.integrity?.base;
    const strictCi = Boolean(userConfig?.integrity?.strictCi);
    const res = runIntegrity(root, {
      base: effectiveBase,
      staged: opts.staged,
      strictCi,
      allowTicketId: Boolean(userConfig?.allowTicketId),
    });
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
    const res = await runVerifyDeps(root, { packages: opts.packages, all: opts.all, base: opts.base ?? null });
    console.log(formatStatusOutput(res.text, styler));
    appendAutoLog(
      root,
      { cmd: "verify-deps", exitCode: res.exitCode, durationMs: Date.now() - startMs, fail: res.fail, warn: res.warn },
      isBurnInEnabled(root, userConfig),
    );
    process.exit(res.exitCode);
  } else if (opts.cmd === "doctor") {
    console.log(BANNER);
    const { config: userConfig, warnings } = await loadUserConfig(root);
    const res = runDoctor(root, userConfig, warnings);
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
    const effectiveBase = opts.base ?? userConfig?.integrity?.base;
    const res = await runCheck(root, { base: effectiveBase, staged: opts.staged, skip: opts.skip, userConfig });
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
    if (opts.event === "catch") {
      console.log(formatBurnInOutput(formatCatchPrompt(root, opts.target, opts.msg), styler));
    }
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
