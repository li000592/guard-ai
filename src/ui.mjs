const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
  magenta: "\x1b[35m",
};

export function createStyler(enabled = Boolean(process.stdout.isTTY && !process.env.NO_COLOR)) {
  const wrap = (code) => (s) => (enabled ? `${code}${s}${ANSI.reset}` : s);
  return {
    enabled,
    bold: wrap(ANSI.bold),
    dim: wrap(ANSI.dim),
    red: wrap(ANSI.red),
    green: wrap(ANSI.green),
    yellow: wrap(ANSI.yellow),
    cyan: wrap(ANSI.cyan),
    magenta: wrap(ANSI.magenta),
  };
}

export function formatBanner(version, styler = createStyler()) {
  if (!styler.enabled) return `gai v${version} (guard-ai)`;
  return `${styler.cyan("🛡️")}  ${styler.bold(styler.cyan("gai"))} ${styler.dim(`v${version} · guard-ai`)}`;
}

export function formatStatusOutput(text, styler = createStyler()) {
  if (!styler.enabled || !text) return text;
  return text
    .split("\n")
    .map((line) => {
      const rowMatch = line.match(/^(PASS|WARN|FAIL)(\s{2,})([^—]+?)(?:\s—\s(.*))?$/);
      if (rowMatch) {
        const [, status, gap, label, detail] = rowMatch;
        const icon = status === "PASS" ? "✔" : status === "WARN" ? "⚠" : "✖";
        const color = status === "PASS" ? styler.green : status === "WARN" ? styler.yellow : styler.red;
        const statusText = styler.bold(color(`${icon} ${status}${gap}`));
        const detailText = detail ? ` ${styler.dim("—")} ${status === "PASS" ? styler.dim(detail) : color(detail)}` : "";
        return `${statusText}${label}${detailText}`;
      }

      const summaryMatch = line.match(/^(doctor|check|lint):\s+(PASS|WARN|FAIL)(.*)$/);
      if (summaryMatch) {
        const [, cmd, status, rest] = summaryMatch;
        const emoji = status === "PASS" ? "✨" : status === "WARN" ? "⚠️" : "💥";
        const color = status === "PASS" ? styler.green : status === "WARN" ? styler.yellow : styler.red;
        return `\n${emoji} ${styler.bold(color(`${cmd}: ${status}`))}${styler.dim(rest)}`;
      }

      if (line.startsWith("next:")) {
        return `${styler.cyan("👉")} ${styler.bold(styler.cyan(line))}`;
      }

      if (line.includes("no-explanatory-comments") || line.includes("no-suppression-comments") || line.includes("ui-layer-boundary")) {
        return styler.red(line);
      }

      return line;
    })
    .join("\n");
}

export function formatBurnInOutput(text, styler = createStyler()) {
  if (!styler.enabled || !text) return text;
  return text
    .split("\n")
    .map((line) => {
      if (line.startsWith("burn-in: 0 hits")) {
        return `${styler.cyan("📊")} ${styler.dim(line)}`;
      }
      if (line.startsWith("burn-in: hit")) {
        return `${styler.yellow("🚨")} ${styler.bold(styler.yellow(line))}`;
      }
      if (line.startsWith("feedback:")) {
        return `${styler.cyan("💬")} ${styler.cyan(line)}`;
      }
      if (line.startsWith("guard-ai burn-in report")) {
        return `${styler.cyan("📊")} ${styler.bold(styler.cyan(line))}`;
      }
      if (line.startsWith("Rule telemetry (auto):")) {
        return `${styler.bold("📏 " + line)}`;
      }
      if (line.startsWith("Manual outcomes")) {
        return `${styler.bold("🐞 " + line)}`;
      }
      if (line.startsWith("Improvement hints:")) {
        return `${styler.bold("💡 " + line)}`;
      }
      return line;
    })
    .join("\n");
}
