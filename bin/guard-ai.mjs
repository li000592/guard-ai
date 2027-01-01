#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CliUsageError, parseArgs, resolveInitMode } from "../src/cli-args.mjs";
import { parseTools, runInit } from "../src/init.mjs";
import { findConfigFile, loadUserConfig } from "../src/config.mjs";
import { runCheck, runDoctor } from "../src/doctor.mjs";
import { isTypecheckEnabled, runBaseline, runLint } from "../src/lint-gate.mjs";
import { runIntegrity } from "../src/integrity.mjs";
import { runVerifyDeps } from "../src/verify-deps.mjs";
import {
  appendAutoLog,
  appendLog,
  formatBurnInHint,
  formatCatchPrompt,
  formatReport,
  isBurnInEnabled,
  resetLogs,
  setBurnIn,
} from "../src/telemetry.mjs";
import { withCommittedTree } from "../src/committed-tree.mjs";
import { getPrePushHookStatus, installPrePushHook, uninstallPrePushHook } from "../src/hooks.mjs";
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
  gai hook [dir] [install|uninstall|status]  Manage pre-push hook (native .vite-hooks/ or .git/hooks/)
  gai check [dir] [--base <ref>] [--json]  All-in-one check (lint + integrity + doc refs + verify --doctor)
  gai lint [dir] [--json]                Run guardrail lint (vp lint / eslint / ratchet baseline)
  gai baseline [dir] [--json]            Snapshot legacy violations into .guardrails/baseline.json (strict ratchet)
  gai integrity [dir] [--base <ref>] [--json]  Catch AI test tampering (.skip/.only, lowered coverage, bare suppressions)
  gai verify-deps [dir] [pkg...]         Catch hallucinated (404), deprecated, or <7d-old npm packages
  gai doctor [dir]                       Inspect installation health, config & stale doc refs
  gai burn-in [dir] [on|off|status|reset]  Toggle, inspect, or reset burn-in telemetry
  gai log [dir] --event <type> [...]     Record burn-in outcome (catch | false-positive | override | skill | note)
  gai report [dir] [--since <date|Nd>]   Summarize burn-in telemetry & rule signal-vs-noise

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
  --hook                        Install pre-push hook (gai check --committed) after init
  --no-ci                       Skip generating .github/workflows/ui-guardrails.yml
  --no-agent                    Skip generating AGENTS.md, BACKGROUND.md, and AI tool folders
  --no-verify                   Skip generating scripts/verify.mjs and docs/feature-map.md
  --local / --no-local          Keep setup local via .git/info/exclude (skip CI, package.json, .gitignore, eslint config & tracked files)
  --force                       Overwrite user-edited managed files

Options (check / lint / integrity):
  --base <ref>                  Compare git diff against <ref> via merge-base (auto-detected in CI)
  --staged                      Check only staged index changes (ideal for pre-commit hooks)
  --changed                     Scan only git-changed & untracked files (or set scope: "changed" in config)
  --typecheck / --no-typecheck  Force-enable or disable tsc --noEmit in gai check
  --committed                   Run check against a clean git archive of HEAD (catches half-committed files)
  --skip <list>                 Explicitly skip checks (integrity, lint, verify, docs, evidence, typecheck); always printed as SKIP

Options (verify-deps):
  --all                         Check all dependencies in package.json instead of only diff-added ones
  --offline                     Skip npm registry requests (warn instead of waiting on network)

Options (report):
  --since <date|Nd>             Filter telemetry entries since ISO date (e.g. 2026-12-01) or duration (e.g. 7d, 24h)

Global options:
  --burn-in / --no-burn-in      Enable or disable local-only burn-in logging (.guardrails/log.jsonl; no upload)
  --json                        Emit machine-readable JSON output (lint, check, integrity, baseline, verify-deps, doctor)
  -v, --version                 Print version
  -h, --help                    Show this help

Exit codes:
  0                             Pass
  1                             Guardrail failure
  2                             Invalid CLI usage or config error
`;

function normalizeFinding(f) {
  const rawSev = String(f?.severity ?? f?.status ?? "").toLowerCase();
  const severity = rawSev === "fail" || rawSev === "error" || rawSev === "2" ? "error" : "warn";
  const ruleId = String(f?.ruleId ?? f?.rule ?? f?.kind ?? f?.label ?? f?.name ?? "guard-ai");
  const file = typeof f?.file === "string" ? f.file : "";
  const out = { ruleId, severity, file };
  if (Number.isInteger(f?.line) && f.line > 0) out.line = f.line;
  const msg = f?.message ?? f?.reason ?? f?.detail;
  if (typeof msg === "string" && msg.length > 0) out.message = msg;
  return out;
}

function formatJsonResult(command, res, findings) {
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
      throw new CliUsageError(
        `refusing to write files in a non-interactive shell without --yes. Re-run with \`gai ${opts.cmd} --yes\` (or \`--dry-run\` to preview).`,
      );
    }

    let stack = opts.stack;
    let presets;
    let level = opts.level;
    let toolsRaw = opts.tools;
    let strictReact = opts.strictReact;
    let multiProduct = opts.multiProduct;
    let compactAgents = opts.compactAgents;
    let burnIn = opts.burnIn;
    let local = opts.local;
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
        local,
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
      local = wiz.local;
      force = wiz.force;
    }
    const { config: userConfig } = await loadUserConfig(root);
    const { text, plan } = runInit(root, {
      dryRun: opts.dryRun,
      strictReact,
      multiProduct,
      compactAgents,
      burnIn,
      local,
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
    if (opts.dryRun) {
      if (opts.hook) {
        console.log(formatStatusOutput("PLAN  hook pre-push — would install (skipped during --dry-run)", styler));
      }
    } else {
      let hookExit = 0;
      if (opts.hook) {
        const hookRes = installPrePushHook(root, {
          force,
          typecheck: isTypecheckEnabled(userConfig, opts.typecheck),
          skip: opts.skip.length ? opts.skip : ["evidence"],
          base: opts.base ?? userConfig?.integrity?.base ?? "",
        });
        console.log(formatStatusOutput(hookRes.text, styler));
        if (!hookRes.ok) hookExit = 1;
      }
      appendAutoLog(
        root,
        { cmd: opts.cmd, exitCode: hookExit, durationMs: Date.now() - startMs, target: plan.info.stack.kind },
        plan.burnIn,
      );
      if (hookExit !== 0) process.exit(hookExit);
    }
  } else if (opts.cmd === "baseline") {
    if (!opts.json) console.log(BANNER);
    const { config: userConfig } = await loadUserConfig(root);
    const res = await runBaseline(root, { json: opts.json, userConfig });
    console.log(opts.json ? res.text : formatStatusOutput(res.text, styler));
    process.exit(res.exitCode);
  } else if (opts.cmd === "lint") {
    if (!opts.json) console.log(BANNER);
    const { config: userConfig } = await loadUserConfig(root);
    const burnOn = isBurnInEnabled(root, userConfig, opts.burnIn);
    /** @type {any} */
    const res = await runLint(root, {
      userConfig,
      changed: opts.changed ? true : undefined,
      base: opts.base ?? userConfig?.integrity?.base,
      staged: opts.staged,
    });
    const rec = appendAutoLog(
      root,
      {
        cmd: "lint",
        exitCode: res.exitCode,
        durationMs: Date.now() - startMs,
        rules: res.rules ?? [],
        ...(res.scope ? { scope: res.scope } : {}),
        ...(Array.isArray(res.scannedFiles) ? { scannedFiles: res.scannedFiles } : {}),
        ...(typeof res.baselined === "number" ? { baselined: res.baselined } : {}),
        ...(res.baselineByRule ? { baselineByRule: res.baselineByRule } : {}),
      },
      burnOn,
    );
    if (opts.json) {
      console.log(formatJsonResult("lint", res, res.rules ?? []));
    } else {
      console.log(formatStatusOutput(res.text, styler));
      const hint = formatBurnInHint(root, burnOn, rec?.rules ?? [], {
        baselined: res.baselined,
        exitCode: res.exitCode,
      });
      if (hint) console.log(formatBurnInOutput(hint, styler));
    }
    process.exit(res.exitCode);
  } else if (opts.cmd === "integrity") {
    if (!opts.json) console.log(BANNER);
    const { config: userConfig } = await loadUserConfig(root);
    const burnOn = isBurnInEnabled(root, userConfig, opts.burnIn);
    const effectiveBase = opts.base ?? userConfig?.integrity?.base;
    const strictCi = Boolean(userConfig?.integrity?.strictCi);
    const res = runIntegrity(root, {
      base: effectiveBase,
      staged: opts.staged,
      strictCi,
      allowTicketId: Boolean(userConfig?.allowTicketId),
    });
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
    if (opts.json) {
      console.log(formatJsonResult("integrity", res, res.findings ?? []));
    } else {
      console.log(formatStatusOutput(res.text, styler));
      const hint = formatBurnInHint(root, burnOn, rec?.rules ?? []);
      if (hint) console.log(formatBurnInOutput(hint, styler));
    }
    process.exit(res.exitCode);
  } else if (opts.cmd === "verify-deps") {
    if (!opts.json) console.log(BANNER);
    const { config: userConfig } = await loadUserConfig(root);
    const res = await runVerifyDeps(root, {
      packages: opts.packages,
      all: opts.all,
      base: opts.base ?? null,
      offline: opts.offline || Boolean(userConfig?.verifyDeps?.offline),
    });
    const findings = (res.results ?? [])
      .filter((r) => r.status === "FAIL" || r.status === "WARN")
      .map((r) => ({
        ruleId: "verify-deps",
        severity: r.status === "FAIL" ? "error" : "warn",
        file: "package.json",
        message: `${r.name} — ${r.reason}`,
      }));
    if (opts.json) {
      console.log(formatJsonResult("verify-deps", res, findings));
    } else {
      console.log(formatStatusOutput(res.text, styler));
    }
    appendAutoLog(
      root,
      { cmd: "verify-deps", exitCode: res.exitCode, durationMs: Date.now() - startMs, fail: res.fail, warn: res.warn },
      isBurnInEnabled(root, userConfig, opts.burnIn),
    );
    process.exit(res.exitCode);
  } else if (opts.cmd === "doctor") {
    if (!opts.json) console.log(BANNER);
    const { config: userConfig, warnings } = await loadUserConfig(root);
    const res = runDoctor(root, userConfig, warnings);
    const findings = (res.rows ?? [])
      .filter((r) => r.status === "FAIL" || r.status === "WARN")
      .map((r) => ({
        ruleId: `doctor/${r.label}`,
        severity: r.status === "FAIL" ? "error" : "warn",
        file: "",
        message: r.detail,
      }));
    if (opts.json) {
      console.log(formatJsonResult("doctor", res, findings));
    } else {
      console.log(formatStatusOutput(res.text, styler));
    }
    appendAutoLog(
      root,
      { cmd: "doctor", exitCode: res.exitCode, durationMs: Date.now() - startMs, fail: res.fail, warn: res.warn },
      isBurnInEnabled(root, userConfig, opts.burnIn),
    );
    process.exit(res.exitCode);
  } else if (opts.cmd === "check") {
    if (!opts.json) console.log(BANNER);
    const { config: userConfig } = await loadUserConfig(root);
    const burnOn = isBurnInEnabled(root, userConfig, opts.burnIn);
    const effectiveBase = opts.base ?? userConfig?.integrity?.base;
    let res;
    if (opts.committed) {
      const { collectChangedFiles } = await import("../src/changed-files.mjs");
      const wantChanged = Boolean(opts.changed || userConfig?.scope === "changed");
      const preChanged = wantChanged
        ? collectChangedFiles(root, { base: effectiveBase, staged: false })
        : undefined;
      try {
        res = await withCommittedTree(root, async ({ workRoot }) => {
          const skipWork = [...new Set([...opts.skip, "integrity"])];
          const workRes = await runCheck(workRoot, {
            base: effectiveBase,
            staged: false,
            changed: wantChanged ? true : undefined,
            changedFiles: preChanged,
            typecheck: opts.typecheck,
            skip: skipWork,
            userConfig,
          });
          if (opts.skip.includes("integrity")) {
            return {
              ...workRes,
              text: `PASS  committed tree (git archive HEAD)\n${workRes.text}`,
            };
          }
          const intRes = runIntegrity(root, {
            base: effectiveBase,
            staged: false,
            strictCi: Boolean(userConfig?.integrity?.strictCi),
            allowTicketId: Boolean(userConfig?.allowTicketId),
          });
          const mergedRules = [
            ...(Array.isArray(workRes.rules) ? workRes.rules : []),
            ...(Array.isArray(intRes.findings)
              ? intRes.findings.map((f) => ({
                  ruleId: f.kind ?? "integrity",
                  severity: f.severity === "FAIL" ? "error" : "warn",
                  file: f.file,
                }))
              : []),
          ];
          const exitCode = workRes.exitCode !== 0 || intRes.exitCode !== 0 ? 1 : 0;
          return {
            ...workRes,
            text: `PASS  committed tree (git archive HEAD)\n${workRes.text}\n${intRes.text}`,
            exitCode,
            rules: mergedRules,
          };
        });
      } catch (err) {
        throw new CliUsageError(err instanceof Error ? err.message : String(err));
      }
    } else {
      res = await runCheck(root, {
        base: effectiveBase,
        staged: opts.staged,
        changed: opts.changed ? true : undefined,
        typecheck: opts.typecheck,
        skip: opts.skip,
        userConfig,
      });
    }
    const rec = appendAutoLog(
      root,
      {
        cmd: "check",
        exitCode: res.exitCode,
        durationMs: Date.now() - startMs,
        rules: res.rules ?? [],
        ...(opts.committed ? { committed: true } : {}),
        ...(opts.skip.length > 0 ? { skipped: opts.skip } : {}),
        ...(res.scope ? { scope: res.scope } : {}),
        ...(Array.isArray(res.scannedFiles) ? { scannedFiles: res.scannedFiles } : {}),
        ...(typeof res.baselined === "number" ? { baselined: res.baselined } : {}),
        ...(res.baselineByRule ? { baselineByRule: res.baselineByRule } : {}),
      },
      burnOn,
    );
    if (opts.json) {
      console.log(formatJsonResult("check", res, res.rules ?? []));
    } else {
      console.log(formatStatusOutput(res.text, styler));
      const hint = formatBurnInHint(root, burnOn, rec?.rules ?? [], {
        baselined: res.baselined,
        exitCode: res.exitCode,
      });
      if (hint) console.log(formatBurnInOutput(hint, styler));
    }
    process.exit(res.exitCode);
  } else if (opts.cmd === "hook") {
    if (opts.mode === "install") {
      const { config: userConfig } = await loadUserConfig(root);
      const res = installPrePushHook(root, {
        force: opts.force,
        typecheck: isTypecheckEnabled(userConfig, opts.typecheck),
        skip: opts.skip.length ? opts.skip : ["evidence"],
        base: opts.base ?? userConfig?.integrity?.base ?? "",
      });
      console.log(formatStatusOutput(res.text, styler));
      process.exit(res.ok ? 0 : 1);
    } else if (opts.mode === "uninstall") {
      const res = uninstallPrePushHook(root);
      console.log(formatStatusOutput(res.text, styler));
      process.exit(res.ok ? 0 : 1);
    } else {
      const st = getPrePushHookStatus(root);
      if (!st.ok) {
        console.log(`FAIL  hook pre-push — ${st.status}`);
        process.exit(1);
      }
      const kindLabel = st.isVitePlus ? " (vite+)" : "";
      if (st.installed) {
        console.log(formatStatusOutput(`PASS  hook pre-push${kindLabel} — installed (${st.hookPath})`, styler));
      } else if (st.status === "custom-hooks-path") {
        console.log(
          formatStatusOutput(
            `WARN  hook pre-push — not installed (core.hooksPath=${st.customHooksPath})`,
            styler,
          ),
        );
      } else {
        console.log(formatStatusOutput(`WARN  hook pre-push${kindLabel} — not installed (run: gai hook install)`, styler));
      }
    }
  } else if (opts.cmd === "burn-in") {
    if (opts.mode === "reset") {
      const { removed, count } = resetLogs(root);
      console.log(
        removed
          ? `burn-in log reset: removed ${count} record(s) (.guardrails/log.jsonl)`
          : "burn-in log reset: no log file found (.guardrails/log.jsonl)",
      );
    } else if (opts.mode === "on" || opts.mode === "off") {
      const next = setBurnIn(root, opts.mode === "on");
      const target = findConfigFile(root) ?? path.join(".guardrails", "manifest.json");
      console.log(`burn-in mode: ${next ? "ON" : "OFF"} (${path.join(root, target)})`);
    } else {
      const { config: userConfig } = await loadUserConfig(root);
      console.log(`burn-in mode: ${isBurnInEnabled(root, userConfig, opts.burnIn) ? "ON" : "OFF"}`);
    }
  } else if (opts.cmd === "log") {
    if (!opts.event) throw new CliUsageError("--event is required (catch | false-positive | override | skill | note)");
    const { config: userConfig } = await loadUserConfig(root);
    if (!isBurnInEnabled(root, userConfig, opts.burnIn)) {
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
    let text;
    try {
      text = formatReport(root, { since: opts.since });
    } catch (err) {
      throw new CliUsageError(err instanceof Error ? err.message : String(err));
    }
    console.log(formatBurnInOutput(text, styler));
  } else {
    throw new CliUsageError("Unknown command: " + opts.cmd);
  }
}

main().catch((err) => {
  console.error("error:", err instanceof Error ? err.message : String(err));
  const code = err && Number.isInteger(err.exitCode) ? err.exitCode : 1;
  process.exit(code);
});
