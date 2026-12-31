import fs from "node:fs";

export class CliUsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "CliUsageError";
    this.exitCode = 2;
  }
}

export function parseArgs(argv) {
  const args = argv.slice(2);
  if (args.includes("-h") || args.includes("--help")) return { help: true };
  if (args.includes("-v") || args.includes("--version")) return { version: true };
  if (!args.length) {
    return {
      bare: true,
      cmd: "init",
      dir: ".",
      mode: null,
      all: false,
      json: false,
      packages: [],
      yes: false,
      dryRun: false,
      strictReact: undefined,
      multiProduct: undefined,
      compactAgents: undefined,
      burnIn: undefined,
      ci: undefined,
      agent: undefined,
      verify: undefined,
      level: null,
      force: false,
      tools: null,
      stack: null,
      base: null,
      staged: false,
      skip: [],
      event: null,
      target: null,
      msg: null,
      offline: false,
      local: undefined,
      changed: false,
      typecheck: undefined,
      committed: false,
      since: null,
    };
  }
  const cmd = args[0];
  const opts = {
    bare: false,
    cmd,
    dir: ".",
    mode: null,
    all: false,
    json: false,
    packages: [],
    yes: false,
    dryRun: false,
    strictReact: undefined,
    multiProduct: undefined,
    compactAgents: undefined,
    burnIn: undefined,
    ci: undefined,
    agent: undefined,
    verify: undefined,
    level: null,
    force: false,
    tools: null,
    stack: null,
    base: null,
    staged: false,
    skip: [],
    event: null,
    target: null,
    msg: null,
    offline: false,
    local: undefined,
    changed: false,
    typecheck: undefined,
    committed: false,
    hook: false,
    since: null,
  };
  const positionals = [];
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "-y" || a === "--yes") opts.yes = true;
    else if (a === "--all") opts.all = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--offline") opts.offline = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--local") opts.local = true;
    else if (a === "--no-local") opts.local = false;
    else if (a === "--hook") opts.hook = true;
    else if (a === "--strict-react") opts.strictReact = true;
    else if (a === "--multi-product") opts.multiProduct = true;
    else if (a === "--no-multi-product") opts.multiProduct = false;
    else if (a === "--compact") opts.compactAgents = true;
    else if (a === "--no-compact") opts.compactAgents = false;
    else if (a === "--burn-in") opts.burnIn = true;
    else if (a === "--no-burn-in") opts.burnIn = false;
    else if (a === "--no-ci") opts.ci = false;
    else if (a === "--ci") opts.ci = true;
    else if (a === "--no-agent") opts.agent = false;
    else if (a === "--no-verify") opts.verify = false;
    else if (a === "--staged") opts.staged = true;
    else if (a === "--changed") opts.changed = true;
    else if (a === "--typecheck") opts.typecheck = true;
    else if (a === "--no-typecheck") opts.typecheck = false;
    else if (a === "--committed") opts.committed = true;
    else if (a === "--force") opts.force = true;
    else if (a === "--skip" || a.startsWith("--skip=")) {
      const val = a === "--skip" ? args[i + 1] : a.slice("--skip=".length);
      if (!val || (a === "--skip" && val.startsWith("-"))) throw new CliUsageError("--skip requires a check name");
      if (a === "--skip") i += 1;
      const ALLOWED_SKIP = new Set(["integrity", "lint", "verify", "docs", "evidence", "typecheck"]);
      for (const s of val.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean)) {
        if (!ALLOWED_SKIP.has(s)) {
          throw new CliUsageError(`Unknown --skip check '${s}'. Allowed values: ${[...ALLOWED_SKIP].join(", ")}`);
        }
        opts.skip.push(s);
      }
    } else if (a === "--since") {
      const val = args[i + 1];
      if (!val || val.startsWith("-")) throw new CliUsageError("--since requires a date or duration (e.g. 7d, 2026-12-01)");
      opts.since = args[++i];
    } else if (a.startsWith("--since=")) {
      const val = a.slice("--since=".length);
      if (!val || val.startsWith("-")) throw new CliUsageError("--since requires a date or duration (e.g. 7d, 2026-12-01)");
      opts.since = val;
    } else if (a === "--level" && i + 1 < args.length) opts.level = args[++i];
    else if (a.startsWith("--level=")) opts.level = a.slice("--level=".length);
    else if (a === "--tools" && i + 1 < args.length) opts.tools = args[++i];
    else if (a.startsWith("--tools=")) opts.tools = a.slice("--tools=".length);
    else if (a === "--stack" && i + 1 < args.length) opts.stack = args[++i];
    else if (a.startsWith("--stack=")) opts.stack = a.slice("--stack=".length);
    else if (a === "--base") {
      const val = args[i + 1];
      if (!val || val.startsWith("-")) throw new CliUsageError("--base requires a git ref");
      opts.base = args[++i];
    } else if (a.startsWith("--base=")) {
      const val = a.slice("--base=".length);
      if (!val || val.startsWith("-")) throw new CliUsageError("--base requires a git ref");
      opts.base = val;
    } else if (a === "--event" && i + 1 < args.length) opts.event = args[++i];
    else if (a.startsWith("--event=")) opts.event = a.slice("--event=".length);
    else if (a === "--target" && i + 1 < args.length) opts.target = args[++i];
    else if (a.startsWith("--target=")) opts.target = a.slice("--target=".length);
    else if (a === "--msg" && i + 1 < args.length) opts.msg = args[++i];
    else if (a.startsWith("--msg=")) opts.msg = a.slice("--msg=".length);
    else if (!a.startsWith("-")) {
      positionals.push(a);
    } else {
      throw new CliUsageError("Unknown argument: " + a);
    }
  }

  if (cmd === "burn-in") {
    const modes = new Set(["on", "off", "status", "reset"]);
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
      throw new CliUsageError("Usage: gai burn-in [dir] [on|off|status|reset]");
    }
  } else if (cmd === "hook") {
    const modes = new Set(["install", "uninstall", "status"]);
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
      throw new CliUsageError("Usage: gai hook [dir] [install|uninstall|status]");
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
    throw new CliUsageError("Unknown argument: " + positionals[1]);
  }

  return opts;
}

export function resolveInitMode(opts, isInteractive) {
  if (opts.bare) {
    return isInteractive ? "wizard" : "help";
  }
  if (opts.dryRun) return "dry-run";
  if (opts.yes) return "write";
  return isInteractive ? "wizard" : "refuse-non-tty";
}
