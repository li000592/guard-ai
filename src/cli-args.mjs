import fs from "node:fs";

export class CliUsageError extends Error {
  constructor(message) {
    super(message);
    this.name = "CliUsageError";
    this.exitCode = 2;
  }
}

const ALLOWED_SKIP = new Set(["integrity", "lint", "verify", "docs", "evidence", "typecheck"]);

const BOOL_FLAGS = {
  "-y": ["yes", true],
  "--yes": ["yes", true],
  "--all": ["all", true],
  "--json": ["json", true],
  "--offline": ["offline", true],
  "--dry-run": ["dryRun", true],
  "--local": ["local", true],
  "--no-local": ["local", false],
  "--hook": ["hook", true],
  "--strict-react": ["strictReact", true],
  "--multi-product": ["multiProduct", true],
  "--no-multi-product": ["multiProduct", false],
  "--compact": ["compactAgents", true],
  "--no-compact": ["compactAgents", false],
  "--burn-in": ["burnIn", true],
  "--no-burn-in": ["burnIn", false],
  "--no-ci": ["ci", false],
  "--ci": ["ci", true],
  "--no-agent": ["agent", false],
  "--no-verify": ["verify", false],
  "--staged": ["staged", true],
  "--changed": ["changed", true],
  "--typecheck": ["typecheck", true],
  "--no-typecheck": ["typecheck", false],
  "--committed": ["committed", true],
  "--capture": ["capture", true],
  "--update": ["update", true],
  "--force": ["force", true],
};

const VALUE_FLAGS = {
  "--since": { key: "since", requiredMsg: "--since requires a date or duration (e.g. --since 7d or --since 2026-12-01)" },
  "--base": { key: "base", requiredMsg: "--base requires a git ref (e.g. --base origin/main)" },
  "--level": { key: "level", requiredMsg: "--level requires a tier: essential | recommended | strict (e.g. gai init --level strict)" },
  "--tools": { key: "tools", requiredMsg: "--tools requires a comma-separated list: antigravity,cursor,claude,copilot (e.g. gai init --tools antigravity,cursor)" },
  "--stack": { key: "stack", requiredMsg: "--stack requires preset name(s), e.g. gai init --stack react,electron" },
  "--event": { key: "event", requiredMsg: "--event requires one of: catch | false-positive | override | skill | note (e.g. gai log --event catch --target <rule>)" },
  "--target": { key: "target", requiredMsg: "--target requires a rule or skill name (e.g. gai log --event catch --target no-raw-timers)" },
  "--msg": { key: "msg", requiredMsg: "--msg requires a message string (e.g. gai log --event note --msg \"context\")" },
  "--add": { key: "add", requiredMsg: "--add requires a concise rule string (e.g. gai learn --add \"Check generated types\")" },
  "--max": { key: "max", requiredMsg: "--max requires a positive integer (e.g. gai learn --max 12)" },
  "--input": { key: "input", requiredMsg: "--input requires a JSON file path (e.g. gai perf --input bench.json)" },
};

function createDefaultOpts(cmd, bare = false) {
  return {
    bare,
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
    capture: false,
    update: false,
    add: null,
    max: null,
    input: null,
    since: null,
  };
}

function parseModePositionals(positionals, modes, usage, opts) {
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
    throw new CliUsageError(usage);
  }
}

export function parseArgs(argv) {
  const args = argv.slice(2);
  if (args.includes("-h") || args.includes("--help")) {
    const firstCmd = args.find((a) => !a.startsWith("-")) ?? null;
    return { help: true, cmd: firstCmd };
  }
  if (args.includes("-v") || args.includes("--version")) return { version: true };
  if (!args.length) {
    return createDefaultOpts("init", true);
  }

  const cmd = args[0];
  const opts = createDefaultOpts(cmd, false);
  const positionals = [];

  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (Object.prototype.hasOwnProperty.call(BOOL_FLAGS, a)) {
      const [key, val] = BOOL_FLAGS[a];
      opts[key] = val;
      continue;
    }
    if (a === "--skip" || a.startsWith("--skip=")) {
      const val = a === "--skip" ? args[i + 1] : a.slice("--skip=".length);
      if (!val || (a === "--skip" && val.startsWith("-"))) throw new CliUsageError("--skip requires a check name");
      if (a === "--skip") i += 1;
      for (const s of val.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean)) {
        if (!ALLOWED_SKIP.has(s)) {
          throw new CliUsageError(`Unknown --skip check '${s}'. Allowed values: ${[...ALLOWED_SKIP].join(", ")}`);
        }
        opts.skip.push(s);
      }
      continue;
    }

    const eqIdx = a.indexOf("=");
    const flagName = eqIdx >= 0 ? a.slice(0, eqIdx) : a;
    if (Object.prototype.hasOwnProperty.call(VALUE_FLAGS, flagName)) {
      const spec = VALUE_FLAGS[flagName];
      const inline = eqIdx >= 0;
      const val = inline ? a.slice(eqIdx + 1) : args[i + 1];
      if (spec.requiredMsg) {
        if (!val || val.startsWith("-")) throw new CliUsageError(spec.requiredMsg);
        opts[spec.key] = inline ? val : args[++i];
      } else if (inline) {
        opts[spec.key] = val;
      } else if (i + 1 < args.length) {
        opts[spec.key] = args[++i];
      } else {
        throw new CliUsageError(`${flagName} requires a value`);
      }
      continue;
    }

    if (!a.startsWith("-")) {
      positionals.push(a);
    } else {
      throw new CliUsageError("Unknown argument: " + a);
    }
  }

  if (cmd === "burn-in") {
    parseModePositionals(
      positionals,
      new Set(["on", "off", "status", "reset"]),
      "Usage: gai burn-in [dir] [on|off|status|reset]",
      opts,
    );
  } else if (cmd === "hook") {
    parseModePositionals(
      positionals,
      new Set(["install", "uninstall", "status"]),
      "Usage: gai hook [dir] [install|uninstall|status]",
      opts,
    );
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
