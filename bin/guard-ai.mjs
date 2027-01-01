#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CliUsageError, parseArgs, resolveInitMode } from "../src/cli-args.mjs";
import { COMMANDS, formatCommandHelp, formatTopLevelHelp, suggestCommand } from "../src/cli-help.mjs";
import { parseTools, runInit } from "../src/init.mjs";
import { findConfigFile, loadUserConfig } from "../src/config.mjs";
import { runCheck, runDoctor } from "../src/doctor.mjs";
import { isTypecheckEnabled, runBaseline, runLint } from "../src/lint-gate.mjs";
import { runIntegrity } from "../src/integrity.mjs";
import { formatJsonResult, integrityFindingsToRules } from "../src/diagnostics.mjs";
import { runVerifyDeps } from "../src/verify-deps.mjs";
import {
  appendAutoLog,
  appendLog,
  formatBurnInHint,
  formatCatchPrompt,
  formatReport,
  isBurnInEnabled,
  readLogs,
  resetLogs,
  setBurnIn,
} from "../src/telemetry.mjs";
import { withCommittedTree } from "../src/committed-tree.mjs";
import { getPrePushHookStatus, installPrePushHook, uninstallPrePushHook } from "../src/hooks.mjs";
import { createStyler, formatBanner, formatBurnInOutput, formatStatusOutput } from "../src/ui.mjs";
import { buildLearnDigest, captureHookEvent, formatLearnDigest, upsertLearnedBullets } from "../src/learn.mjs";
import { runPerf } from "../src/perf.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(here, "..", "package.json"), "utf8"));
const VERSION = pkg.version ?? "0.1.0";

const styler = createStyler();
const BANNER = formatBanner(VERSION, styler);

function extractScanMeta(res) {
  return {
    ...(res.scope ? { scope: res.scope } : {}),
    ...(Array.isArray(res.scannedFiles) ? { scannedFiles: res.scannedFiles } : {}),
    ...(typeof res.baselined === "number" ? { baselined: res.baselined } : {}),
    ...(res.baselineByRule ? { baselineByRule: res.baselineByRule } : {}),
  };
}

async function main() {
  const opts = parseArgs(process.argv);
  if (opts.help) {
    const text = (opts.cmd && formatCommandHelp(opts.cmd, BANNER)) || formatTopLevelHelp(BANNER);
    console.log(text);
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
      console.log(formatTopLevelHelp(BANNER));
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
        ...extractScanMeta(res),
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
        rules: integrityFindingsToRules(res.findings),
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
      const { collectChangedFiles } = await import("../src/git-workspace.mjs");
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
            ...integrityFindingsToRules(intRes.findings),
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
        ...extractScanMeta(res),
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
      if (opts.dryRun) {
        const st = getPrePushHookStatus(root);
        if (opts.json) {
          console.log(JSON.stringify({ command: "hook", mode: "uninstall", dryRun: true, ...st }, null, 2));
        } else if (!st.ok) {
          console.log(`FAIL  hook uninstall — ${st.status}`);
          process.exit(1);
        } else if (st.installed) {
          console.log(formatStatusOutput(`PLAN  hook uninstall — would remove guard-ai block from ${st.hookPath} (skipped during --dry-run)`, styler));
        } else {
          console.log(formatStatusOutput("PASS  hook uninstall — not installed (no changes)", styler));
        }
        process.exit(st.ok ? 0 : 1);
      }
      const res = uninstallPrePushHook(root);
      if (opts.json) {
        console.log(JSON.stringify({ command: "hook", mode: "uninstall", ...res }, null, 2));
      } else {
        console.log(formatStatusOutput(res.text, styler));
      }
      process.exit(res.ok ? 0 : 1);
    } else {
      const st = getPrePushHookStatus(root);
      if (opts.json) {
        console.log(JSON.stringify({ command: "hook", mode: "status", ...st }, null, 2));
        process.exit(st.ok ? 0 : 1);
      }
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
      if (opts.dryRun) {
        const count = readLogs(root).length;
        if (opts.json) {
          console.log(JSON.stringify({ command: "burn-in", mode: "reset", dryRun: true, wouldRemove: count }, null, 2));
        } else {
          console.log(
            count > 0
              ? `PLAN  burn-in reset — would remove ${count} record(s) (.guardrails/log.jsonl) (skipped during --dry-run)`
              : "PASS  burn-in reset — no log records to remove (.guardrails/log.jsonl)",
          );
        }
        return;
      }
      const { removed, count } = resetLogs(root);
      if (opts.json) {
        console.log(JSON.stringify({ command: "burn-in", mode: "reset", removed, count }, null, 2));
      } else {
        console.log(
          removed
            ? `burn-in log reset: removed ${count} record(s) (.guardrails/log.jsonl)`
            : "burn-in log reset: no log file found (.guardrails/log.jsonl)",
        );
      }
    } else if (opts.mode === "on" || opts.mode === "off") {
      const next = setBurnIn(root, opts.mode === "on");
      const target = findConfigFile(root) ?? path.join(".guardrails", "manifest.json");
      if (opts.json) {
        console.log(JSON.stringify({ command: "burn-in", mode: opts.mode, enabled: next, file: path.join(root, target) }, null, 2));
      } else {
        console.log(`burn-in mode: ${next ? "ON" : "OFF"} (${path.join(root, target)})`);
      }
    } else {
      const { config: userConfig } = await loadUserConfig(root);
      const enabled = isBurnInEnabled(root, userConfig, opts.burnIn);
      if (opts.json) {
        console.log(JSON.stringify({ command: "burn-in", mode: "status", enabled }, null, 2));
      } else {
        console.log(`burn-in mode: ${enabled ? "ON" : "OFF"}`);
      }
    }
  } else if (opts.cmd === "log") {
    if (!opts.event) {
      throw new CliUsageError(
        '--event is required (catch | false-positive | override | skill | note). Example: gai log --event catch --target <rule> --msg "<what happened>"',
      );
    }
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
  } else if (opts.cmd === "learn") {
    if (opts.capture) {
      let stdinText = "";
      if (!process.stdin.isTTY) {
        try {
          stdinText = fs.readFileSync(0, "utf8");
        } catch {
          stdinText = "";
        }
      }
      const { config: userConfig } = await loadUserConfig(root);
      const burnOn = isBurnInEnabled(root, userConfig, opts.burnIn);
      const res = captureHookEvent(root, {
        event: opts.event ?? "stop",
        target: opts.target ?? undefined,
        msg: opts.msg ?? undefined,
        stdinText,
        burnIn: burnOn,
        userConfig,
      });
      if (opts.json) {
        console.log(JSON.stringify({ command: "learn", mode: "capture", ok: true, exitCode: 0, ...res }, null, 2));
      } else if (res.skipped) {
        console.log(`Skipped: ${res.reason}`);
      } else {
        console.log("Captured:", JSON.stringify(res.record));
      }
    } else if (opts.add !== null) {
      const maxVal = opts.max === null ? undefined : Number(opts.max);
      if (maxVal !== undefined && (!Number.isInteger(maxVal) || maxVal <= 0)) {
        throw new CliUsageError("--max must be a positive integer (e.g. gai learn --max 12)");
      }
      const res = upsertLearnedBullets(root, [opts.add], { maxBullets: maxVal });
      if (opts.json) {
        console.log(JSON.stringify({ command: "learn", ok: res.ok, exitCode: res.ok ? 0 : 1, ...res }, null, 2));
      } else if (!res.ok && res.overflow) {
        console.error(
          `FAIL  guard-ai:learned is full (${res.count}/${res.maxBullets} bullets). Promote recurring items to customRules/tests or prune AGENTS.md before adding more.`,
        );
      } else if (res.changed) {
        console.log(`PASS  updated AGENTS.md guard-ai:learned (${res.count}/${res.maxBullets} bullets)`);
      } else {
        console.log(`PASS  already present in AGENTS.md guard-ai:learned (${res.count}/${res.maxBullets} bullets)`);
      }
      if (!res.ok) process.exit(1);
    } else {
      const digest = buildLearnDigest(root);
      if (opts.json) {
        console.log(JSON.stringify({ command: "learn", ok: true, exitCode: 0, ...digest }, null, 2));
      } else {
        console.log(BANNER);
        console.log(formatBurnInOutput(formatLearnDigest(digest), styler));
      }
    }
  } else if (opts.cmd === "perf") {
    const { config: userConfig } = await loadUserConfig(root);
    const res = runPerf(root, {
      cfg: userConfig,
      inputPath: opts.input,
      update: Boolean(opts.update),
    });
    if (opts.json) {
      console.log(formatJsonResult("perf", res, res.findings ?? []));
    } else {
      console.log(BANNER);
      console.log(formatStatusOutput(res.text, styler));
    }
    process.exit(res.exitCode);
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
    const suggestion = suggestCommand(opts.cmd);
    const hint = suggestion ? ` (did you mean '${suggestion}'?)` : "";
    throw new CliUsageError(
      `Unknown command: ${opts.cmd}${hint}. Available commands: ${COMMANDS.join(", ")}. Run 'gai --help' for usage and examples.`,
    );
  }
}

main().catch((err) => {
  console.error("error:", err instanceof Error ? err.message : String(err));
  const code = err && Number.isInteger(err.exitCode) ? err.exitCode : 1;
  process.exit(code);
});
