#!/usr/bin/env node
import path from "node:path";
import { parseTools, runInit } from "../src/init.mjs";
import { runCheck, runDoctor } from "../src/doctor.mjs";

const USAGE = `ui-guardrails — reusable AI guardrails for Tauri, Web, and Electron UI repos

Usage:
  ui-guardrails init [dir] [options]
  ui-guardrails doctor [dir]
  ui-guardrails check [dir]

Options (init):
  --dry-run                  Print planned changes without writing files
  --stack <tauri|web|electron>  Override auto-detected UI stack
  --tools <list>             Comma-separated: cursor,claude,copilot (default: all)
  --strict-react             Enable ui-guardrails/no-product-use-effect rule
  --force                    Overwrite user-edited managed files
  -h, --help                 Show this help
`;

function parseArgs(argv) {
  const args = argv.slice(2);
  if (!args.length || args.includes("-h") || args.includes("--help")) {
    return { help: true };
  }
  const cmd = args[0];
  const opts = { cmd, dir: ".", dryRun: false, strictReact: false, force: false, tools: null, stack: null };
  let dirSet = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--strict-react") opts.strictReact = true;
    else if (a === "--force") opts.force = true;
    else if (a === "--tools" && i + 1 < args.length) opts.tools = args[++i];
    else if (a.startsWith("--tools=")) opts.tools = a.slice("--tools=".length);
    else if (a === "--stack" && i + 1 < args.length) opts.stack = args[++i];
    else if (a.startsWith("--stack=")) opts.stack = a.slice("--stack=".length);
    else if (!a.startsWith("-") && !dirSet) {
      opts.dir = a;
      dirSet = true;
    } else {
      throw new Error("Unknown argument: " + a);
    }
  }
  return opts;
}

try {
  const opts = parseArgs(process.argv);
  if (opts.help) {
    console.log(USAGE);
    process.exit(0);
  }
  const root = path.resolve(opts.dir);
  if (opts.cmd === "init") {
    const tools = parseTools(opts.tools);
    const { text } = runInit(root, {
      dryRun: opts.dryRun,
      strictReact: opts.strictReact,
      force: opts.force,
      tools,
      stack: opts.stack,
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
} catch (err) {
  console.error("error:", err instanceof Error ? err.message : String(err));
  process.exit(1);
}
