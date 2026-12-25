#!/usr/bin/env node
import path from "node:path";
import { parseTools, runInit } from "../src/init.mjs";
import { runCheck, runDoctor } from "../src/doctor.mjs";
import { runInitWizard } from "../src/wizard.mjs";

const USAGE = `guardrails-for-ai — reusable AI guardrails for Tauri, Web, and Electron UI repos

Usage:
  guardrails-for-ai              Run interactive setup wizard (when in a TTY)
  guardrails-for-ai init [dir] [options]
  guardrails-for-ai doctor [dir]
  guardrails-for-ai check [dir]

Options (init):
  -y, --yes                  Skip interactive wizard (use auto-detected defaults)
  --dry-run                  Print planned changes without writing files
  --stack <tauri|web|electron>  Override auto-detected UI stack
  --tools <list>             Comma-separated: cursor,claude,copilot (default: all)
  --strict-react             Enable ui-guardrails/no-product-use-effect rule
  --force                    Overwrite user-edited managed files
  -h, --help                 Show this help
`;

function parseArgs(argv) {
  const args = argv.slice(2);
  if (args.includes("-h") || args.includes("--help")) {
    return { help: true };
  }
  if (!args.length) {
    return { cmd: "init", dir: ".", yes: false, dryRun: false, strictReact: false, force: false, tools: null, stack: null, explicitFlags: false };
  }
  const cmd = args[0];
  const opts = { cmd, dir: ".", yes: false, dryRun: false, strictReact: false, force: false, tools: null, stack: null, explicitFlags: false };
  let dirSet = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "-y" || a === "--yes") opts.yes = true;
    else if (a === "--dry-run") { opts.dryRun = true; opts.explicitFlags = true; }
    else if (a === "--strict-react") { opts.strictReact = true; opts.explicitFlags = true; }
    else if (a === "--force") { opts.force = true; opts.explicitFlags = true; }
    else if (a === "--tools" && i + 1 < args.length) { opts.tools = args[++i]; opts.explicitFlags = true; }
    else if (a.startsWith("--tools=")) { opts.tools = a.slice("--tools=".length); opts.explicitFlags = true; }
    else if (a === "--stack" && i + 1 < args.length) { opts.stack = args[++i]; opts.explicitFlags = true; }
    else if (a.startsWith("--stack=")) { opts.stack = a.slice("--stack=".length); opts.explicitFlags = true; }
    else if (!a.startsWith("-") && !dirSet) {
      opts.dir = a;
      dirSet = true;
    } else {
      throw new Error("Unknown argument: " + a);
    }
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv);
  if (opts.help) {
    console.log(USAGE);
    process.exit(0);
  }
  let root = path.resolve(opts.dir);
  if (opts.cmd === "init") {
    let stack = opts.stack;
    let toolsRaw = opts.tools;
    let strictReact = opts.strictReact;
    if (!opts.yes && !opts.explicitFlags && process.stdin.isTTY) {
      const wiz = await runInitWizard(opts.dir);
      if (wiz.cancelled) {
        console.log("Cancelled.");
        return;
      }
      root = wiz.root;
      stack = wiz.stack;
      toolsRaw = wiz.tools;
      strictReact = wiz.strictReact;
    }
    const tools = parseTools(toolsRaw);
    const { text } = runInit(root, {
      dryRun: opts.dryRun,
      strictReact,
      force: opts.force,
      tools,
      stack,
    });
    console.log(text);
  } else if (opts.cmd === "doctor") {
    const res = runDoctor(root);
    console.log(res.text);
    process.exit(res.exitCode);
  } else if (opts.cmd === "check") {
    const res = runCheck(root);
    console.log(res.text);
    process.exit(res.exitCode);
  } else {
    throw new Error("Unknown command: " + opts.cmd);
  }
}

main().catch((err) => {
  console.error("error:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
