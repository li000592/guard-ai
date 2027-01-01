export const COMMANDS = Object.freeze([
  "init",
  "upgrade",
  "hook",
  "check",
  "lint",
  "baseline",
  "integrity",
  "verify-deps",
  "doctor",
  "learn",
  "perf",
  "burn-in",
  "log",
  "report",
]);

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

export function suggestCommand(raw) {
  if (!raw || typeof raw !== "string") return null;
  const lower = raw.toLowerCase();
  let best = null;
  let bestDist = Infinity;
  for (const cmd of COMMANDS) {
    const dist = levenshtein(lower, cmd);
    if (dist < bestDist) {
      bestDist = dist;
      best = cmd;
    }
  }
  return best && bestDist <= 2 ? best : null;
}

export function formatTopLevelHelp(banner) {
  return `${banner} — unified AI engineering guardrails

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
  gai learn [dir] [--capture|--add]      Summarize/capture session telemetry or append capped note to AGENTS.md
  gai perf [dir] [--input|--update]      Compare benchmark JSON metrics against .guardrails/perf-baseline.json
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

Options (hook):
  --base <ref>                  Base ref passed to the installed pre-push hook
  --skip <list>                 Checks skipped by the installed pre-push hook (default: evidence)
  --typecheck / --no-typecheck  Include or omit tsc --noEmit in the installed pre-push hook
  --dry-run                     Preview hook uninstall without modifying files

Options (log / burn-in / report):
  --event <type>                Event kind: catch | false-positive | override | skill | note
  --target <name>               Rule or skill identifier associated with the log event
  --msg <text>                  Short context message for the log event
  --since <date|Nd>             Filter telemetry entries since ISO date (e.g. 2026-12-01) or duration (e.g. 7d, 24h)
  --dry-run                     Preview burn-in reset without deleting .guardrails/log.jsonl

Global options:
  --burn-in / --no-burn-in      Enable or disable local-only burn-in logging (.guardrails/log.jsonl; no upload)
  --json                        Emit machine-readable JSON output (lint, check, integrity, baseline, verify-deps, doctor, hook status, burn-in status)
  -v, --version                 Print version
  -h, --help                    Show help (or 'gai <command> --help' for focused command help)

Examples:
  gai init --yes --dry-run
  gai init --yes --stack react,electron --level recommended --hook
  gai check --changed --json
  gai check --committed --base origin/main --skip evidence
  gai hook status --json
  gai log --event catch --target no-raw-timers --msg "caught retry loop"

Exit codes:
  0                             Pass
  1                             Guardrail failure
  2                             Invalid CLI usage or config error
`;
}

const COMMAND_HELP = {
  init: `Scaffold guard.config.mjs, AGENTS.md, rules, and verify harness.

Usage:
  gai init [dir] [options]

Options:
  -y, --yes                     Skip wizard (required in non-interactive shells to write files)
  --dry-run                     Print planned changes without writing files
  --stack <presets>             Override preset(s): react, electron, tauri, web, cpp, drogon, openwrt
  --level <tier>                essential | recommended | strict (default: recommended)
  --tools <list>                antigravity,cursor,claude,copilot (default: detected, or antigravity)
  --local / --no-local          Keep setup untracked via .git/info/exclude
  --hook                        Install pre-push hook after init
  --compact / --no-compact      Inject compact AGENTS.md block
  --strict-react                Enable ui-guardrails/no-product-use-effect
  --multi-product / --no-multi-product  Toggle Drogon multi-product isolation rules
  --no-ci                       Skip generating CI workflow
  --no-agent                    Skip generating AGENTS.md / tool directories
  --no-verify                   Skip generating verify harness
  --force                       Overwrite user-edited managed files
  --no-burn-in                  Disable local-only burn-in logging (.guardrails/log.jsonl; no upload)

Examples:
  gai init --yes --dry-run
  gai init --yes --local --hook
  gai init apps/web --yes --stack react --level strict --tools antigravity,cursor`,

  upgrade: `Refresh managed guard-ai templates safely (preserves user-edited files unless --force).

Usage:
  gai upgrade [dir] [--yes|--dry-run] [options]

Options:
  -y, --yes                     Apply changes without prompting (required in non-interactive shells)
  --dry-run                     Preview updates and pruning without writing files
  --force                       Overwrite user-edited managed files
  --hook                        Install or update pre-push hook after upgrading
  --local / --no-local          Switch or preserve local mode

Examples:
  gai upgrade --dry-run
  gai upgrade --yes
  gai upgrade apps/desktop --yes --force`,

  hook: `Manage the pre-push hook (native .vite-hooks/pre-push or .git/hooks/pre-push).

Usage:
  gai hook [dir] [install|uninstall|status] [options]

Options:
  --base <ref>                  Base ref passed to gai check --committed
  --skip <list>                 Comma-separated checks to skip (default: evidence)
  --typecheck / --no-typecheck  Force-enable or disable tsc --noEmit in the hook
  --force                       Overwrite an existing unmanaged pre-push hook block
  --dry-run                     Preview hook uninstall without modifying files
  --json                        Emit JSON status (status / uninstall)

Examples:
  gai hook status --json
  gai hook install --base origin/main --skip evidence
  gai hook uninstall --dry-run`,

  check: `Run the all-in-one check (lint + integrity + typecheck + doc refs + verify --doctor).

Usage:
  gai check [dir] [options]

Options:
  --base <ref>                  Compare git diff against <ref> via merge-base
  --staged                      Check only staged index changes
  --changed                     Scan only git-changed & untracked files
  --committed                   Run against a clean git archive of HEAD
  --typecheck / --no-typecheck  Force-enable or disable tsc --noEmit
  --skip <list>                 Skip checks: integrity, lint, verify, docs, evidence, typecheck
  --json                        Emit canonical JSON report
  --no-burn-in                  Skip writing to .guardrails/log.jsonl

Examples:
  gai check --json
  gai check --changed --skip evidence
  gai check --committed --base origin/main --json`,

  lint: `Run guardrail lint (vp lint / oxlint parity gate / ESLint / C++ / customRules / ratchet baseline).

Usage:
  gai lint [dir] [options]

Options:
  --changed                     Scan only git-changed & untracked files
  --staged                      Scan only staged index changes
  --base <ref>                  Compare changed files against <ref> via merge-base
  --json                        Emit canonical JSON report
  --no-burn-in                  Skip writing to .guardrails/log.jsonl

Examples:
  gai lint
  gai lint --changed --json
  gai lint apps/web --base origin/main --json`,

  baseline: `Snapshot current violations into .guardrails/baseline.json for strict ratcheting.

Usage:
  gai baseline [dir] [--json]

Options:
  --json                        Emit baseline JSON to stdout

Examples:
  gai baseline
  gai baseline apps/web --json`,

  integrity: `Detect AI test tampering (.skip/.only, lowered coverage, weak assertions, bare suppressions).

Usage:
  gai integrity [dir] [--base <ref>] [--staged] [--json]

Options:
  --base <ref>                  Compare git diff against <ref> via merge-base
  --staged                      Inspect only staged index changes
  --json                        Emit canonical JSON report
  --no-burn-in                  Skip writing to .guardrails/log.jsonl

Examples:
  gai integrity
  gai integrity --staged --json
  gai integrity --base origin/main --json`,

  "verify-deps": `Check npm packages for 404/hallucinations, deprecation, or age < 7 days.

Usage:
  gai verify-deps [dir] [pkg...] [options]

Options:
  --all                         Check all dependencies in package.json (not just diff-added)
  --base <ref>                  Compare package.json diff against <ref>
  --offline                     Skip npm registry requests (warn instead of failing)
  --json                        Emit canonical JSON report
  --no-burn-in                  Skip writing to .guardrails/log.jsonl

Examples:
  gai verify-deps
  gai verify-deps lodash zod --json
  gai verify-deps --all --offline --json`,

  doctor: `Inspect guard-ai installation health, config warnings, parity gate, and stale doc refs.

Usage:
  gai doctor [dir] [--json]

Options:
  --json                        Emit canonical JSON report
  --no-burn-in                  Skip writing to .guardrails/log.jsonl

Examples:
  gai doctor
  gai doctor apps/desktop --json`,

  "burn-in": `Toggle, inspect, or reset local-only burn-in telemetry (.guardrails/log.jsonl; no upload).

Usage:
  gai burn-in [dir] [on|off|status|reset] [options]

Options:
  --dry-run                     Preview how many records reset would remove without deleting
  --json                        Emit JSON status (status / reset)

Examples:
  gai burn-in status --json
  gai burn-in off
  gai burn-in reset --dry-run`,

  log: `Record a burn-in outcome event into .guardrails/log.jsonl (local-only; no upload).

Usage:
  gai log [dir] --event <type> [--target <name>] [--msg <text>]

Options:
  --event <type>                Required: catch | false-positive | override | skill | note
  --target <name>               Rule or skill identifier
  --msg <text>                  Short context note
  --no-burn-in                  Skip logging for this invocation

Examples:
  gai log --event catch --target no-raw-timers --msg "caught retry loop"
  gai log --event false-positive --target openwrt/no-raw-uci --msg "wrapped in helper"
  gai log --event note --msg "upgraded to recommended tier"`,

  report: `Summarize local burn-in telemetry and rule signal-vs-noise.

Usage:
  gai report [dir] [--since <date|Nd>]

Options:
  --since <date|Nd>             Filter entries since ISO date (2026-12-01) or duration (7d, 24h)

Examples:
  gai report
  gai report --since 7d
  gai report apps/web --since 2026-12-01`,

  learn: `Summarize telemetry/hook captures, receive editor session-end hooks (--capture), or append a capped note to AGENTS.md (--add).

Usage:
  gai learn [dir] [options]

Options:
  --capture                     Zero-LLM session-end hook receiver (reads optional JSON from stdin; always exits 0)
  --event <name>                Hook event label when used with --capture (default: stop)
  --target <name>               Optional target label for --capture
  --msg <text>                  Optional summary note for --capture
  --add <bullet>                Append a deduplicated bullet inside <!-- guard-ai:learned:start/end -->
  --max <n>                     Max bullets in guard-ai:learned block (default: 12)
  --json                        Emit machine-readable JSON output

Examples:
  gai learn
  gai learn --json
  gai learn --add "Check generated types before modifying Zod schemas"
  echo '{"session_id":"abc","status":"completed"}' | gai learn --capture --event stop --json`,

  perf: `Compare JSON performance metrics against .guardrails/perf-baseline.json and verify.perfBudgets.

Usage:
  gai perf [dir] [options]

Options:
  --input <file.json>           Read metrics from a JSON file instead of running verify.perfCmd
  --update                      Save current metrics as .guardrails/perf-baseline.json
  --json                        Emit machine-readable JSON output

Examples:
  gai perf --input bench.json --update
  gai perf --input bench.json --json
  gai perf`,
};

export function formatCommandHelp(cmd, banner) {
  const body = COMMAND_HELP[cmd];
  if (!body) return null;
  return `${banner} ${cmd}\n\n${body}\n`;
}
