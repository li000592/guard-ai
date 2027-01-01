import fs from "node:fs";
import path from "node:path";
import { appendLog, buildCatchPromotionSuggestion, isBurnInEnabled, readLogs } from "./telemetry.mjs";

export const LEARNED_START = "<!-- guard-ai:learned:start -->";
export const LEARNED_END = "<!-- guard-ai:learned:end -->";
export const MAX_LEARNED_BULLETS = 12;

function normalizeBullet(raw) {
  return String(raw ?? "")
    .replace(/\r?\n+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[-*]\s+/, "")
    .trim();
}

export function extractLearnedBullets(agentsText) {
  if (typeof agentsText !== "string") return [];
  const start = agentsText.indexOf(LEARNED_START);
  const end = agentsText.indexOf(LEARNED_END);
  if (start < 0 || end <= start) return [];
  const inner = agentsText.slice(start + LEARNED_START.length, end);
  return inner
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+/.test(line))
    .map((line) => normalizeBullet(line))
    .filter(Boolean);
}

export function countLearnedBullets(agentsText) {
  return extractLearnedBullets(agentsText).length;
}

export function upsertLearnedBullets(root, additions, options = {}) {
  const maxBullets =
    Number.isInteger(options.maxBullets) && options.maxBullets > 0
      ? options.maxBullets
      : MAX_LEARNED_BULLETS;
  const agentsPath = path.join(root, "AGENTS.md");
  const current = fs.existsSync(agentsPath) ? fs.readFileSync(agentsPath, "utf8") : "";
  const existing = extractLearnedBullets(current);
  const seen = new Set(existing.map((b) => b.toLowerCase()));
  const added = [];
  const skipped = [];

  for (const raw of Array.isArray(additions) ? additions : [additions]) {
    const bullet = normalizeBullet(raw);
    if (!bullet) continue;
    const key = bullet.toLowerCase();
    if (seen.has(key)) {
      skipped.push(bullet);
      continue;
    }
    if (existing.length + added.length >= maxBullets) {
      return {
        ok: false,
        overflow: true,
        count: existing.length,
        maxBullets,
        added: [],
        skipped,
        rejected: bullet,
        path: "AGENTS.md",
      };
    }
    seen.add(key);
    added.push(bullet);
  }

  const all = [...existing, ...added];
  if (added.length === 0) {
    return {
      ok: true,
      overflow: false,
      changed: false,
      count: existing.length,
      maxBullets,
      added,
      skipped,
      path: "AGENTS.md",
    };
  }

  const block = [
    LEARNED_START,
    "## Learned Notes",
    ...all.map((b) => `- ${b}`),
    LEARNED_END,
  ].join("\n");

  const start = current.indexOf(LEARNED_START);
  const end = current.indexOf(LEARNED_END);
  let next;
  if (start >= 0 && end > start) {
    next = current.slice(0, start) + block + current.slice(end + LEARNED_END.length);
  } else if (!current) {
    next = block + "\n";
  } else {
    const sep = current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n";
    next = current + sep + block + "\n";
  }

  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(agentsPath, next);
  return {
    ok: true,
    overflow: false,
    changed: true,
    count: all.length,
    maxBullets,
    added,
    skipped,
    path: "AGENTS.md",
  };
}

function parseHookPayload(stdinText) {
  const trimmed = String(stdinText ?? "").trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function captureHookEvent(root, options = {}) {
  const enabled =
    options.burnIn !== undefined ? Boolean(options.burnIn) : isBurnInEnabled(root, options.userConfig);
  if (!enabled) {
    return { ok: true, skipped: true, reason: "burn-in mode is OFF", record: null };
  }

  const eventName = String(options.event || "stop").trim().toLowerCase() || "stop";
  const payload =
    options.payload && typeof options.payload === "object"
      ? options.payload
      : parseHookPayload(options.stdinText);

  const sessionId = String(
    payload?.session_id ??
      payload?.sessionId ??
      payload?.conversation_id ??
      payload?.conversationId ??
      payload?.id ??
      "",
  ).trim();
  const status = String(payload?.status ?? payload?.stop_reason ?? payload?.reason ?? "").trim();
  const msg = String(options.msg ?? payload?.msg ?? payload?.message ?? payload?.summary ?? "").trim();
  const target = String(options.target ?? payload?.target ?? eventName).trim() || eventName;

  const entries = readLogs(root);
  const recentFailures = [];
  for (let i = entries.length - 1; i >= 0 && recentFailures.length < 5; i -= 1) {
    const e = entries[i];
    if (e.source === "hook") break;
    if (e.cmd && e.exitCode && e.exitCode !== 0) {
      recentFailures.push(`${e.cmd} (exit ${e.exitCode})`);
    }
  }
  recentFailures.reverse();

  const summaryMsg =
    msg ||
    (recentFailures.length
      ? `session ${eventName}: failed ${recentFailures.join(", ")}`
      : status
        ? `session ${eventName}: ${status}`
        : `session ${eventName} captured`);

  const signature = `${eventName}|${sessionId}|${status}|${recentFailures.join(",")}|${msg}`;
  if (sessionId) {
    const prevIdx = entries.findLastIndex(
      (e) =>
        e.source === "hook" &&
        e.sessionId === sessionId &&
        e.event === eventName &&
        (e.status ?? "") === status &&
        (!msg || e.msg === msg),
    );
    if (prevIdx >= 0 && recentFailures.length === 0) {
      return { ok: true, skipped: true, reason: "duplicate hook event for session", record: null };
    }
  }

  const record = appendLog(root, {
    source: "hook",
    event: eventName,
    target,
    msg: summaryMsg,
    ...(sessionId ? { sessionId } : {}),
    ...(status ? { status } : {}),
    ...(recentFailures.length ? { failedCmds: recentFailures } : {}),
    signature,
  });

  return { ok: true, skipped: false, reason: null, record };
}

export function buildLearnDigest(root) {
  const entries = readLogs(root);
  const ruleStats = new Map();
  const catchStats = new Map();
  const hookEvents = [];
  let failedRuns = 0;

  for (const e of entries) {
    if (e.source === "hook") {
      hookEvents.push({
        ts: e.ts ?? "",
        event: e.event ?? "stop",
        msg: e.msg ?? "",
        failedCmds: Array.isArray(e.failedCmds) ? e.failedCmds : [],
      });
      continue;
    }
    if (e.source === "manual" || (!e.cmd && Boolean(e.event))) {
      if (e.event === "catch" || e.event === "override" || e.event === "false-positive") {
        const key = `${e.event}:${String(e.target || "(untagged)").trim() || "(untagged)"}`;
        const prev = catchStats.get(key) ?? {
          event: e.event,
          target: String(e.target || "(untagged)").trim() || "(untagged)",
          count: 0,
          lastMsg: "",
        };
        prev.count += 1;
        if (e.msg) prev.lastMsg = String(e.msg);
        catchStats.set(key, prev);
      }
      continue;
    }
    if (e.cmd && e.exitCode && e.exitCode !== 0) failedRuns += 1;
    if (Array.isArray(e.rules)) {
      const seenInRun = new Set();
      for (const r of e.rules) {
        if (!r || !r.ruleId) continue;
        const id = String(r.ruleId);
        const count = Number.isFinite(r.count) && r.count > 0 ? Math.floor(r.count) : 1;
        const prev = ruleStats.get(id) ?? { ruleId: id, hits: 0, runs: 0, severity: r.severity ?? "warn" };
        prev.hits += count;
        if (r.severity === "error") prev.severity = "error";
        ruleStats.set(id, prev);
        seenInRun.add(id);
      }
      for (const id of seenInRun) {
        ruleStats.get(id).runs += 1;
      }
    }
  }

  const rulePromotions = [...catchStats.values()]
    .filter((item) => item.event === "catch" && item.count >= 2)
    .sort((a, b) => b.count - a.count || a.target.localeCompare(b.target))
    .map((item) => ({
      target: item.target,
      count: item.count,
      lastMsg: item.lastMsg,
      suggestion: buildCatchPromotionSuggestion(item.target, item.lastMsg),
    }));

  const recurringRules = [...ruleStats.values()]
    .filter((r) => r.runs >= 2)
    .sort((a, b) => b.runs - a.runs || b.hits - a.hits || a.ruleId.localeCompare(b.ruleId))
    .slice(0, 10);

  const reviewSignals = [...catchStats.values()]
    .filter((item) => item.event !== "catch" || item.count === 1)
    .sort((a, b) => b.count - a.count || a.target.localeCompare(b.target));

  const agentsPath = path.join(root, "AGENTS.md");
  const learnedBullets = fs.existsSync(agentsPath)
    ? extractLearnedBullets(fs.readFileSync(agentsPath, "utf8"))
    : [];

  return {
    records: entries.length,
    failedRuns,
    hookCount: hookEvents.length,
    learnedCount: learnedBullets.length,
    maxLearnedBullets: MAX_LEARNED_BULLETS,
    learnedBullets,
    rulePromotions,
    recurringRules,
    reviewSignals,
    recentHooks: hookEvents.slice(-5),
  };
}

export function formatLearnDigest(digest) {
  const lines = [
    `guard-ai learn digest (${digest.records} record(s), ${digest.failedRuns} failed run(s), ${digest.hookCount} hook capture(s))`,
    `AGENTS.md learned block: ${digest.learnedCount}/${digest.maxLearnedBullets} bullet(s)`,
  ];

  lines.push("", "Promote to guard.config.mjs (deterministic rule/test first):");
  if (digest.rulePromotions.length === 0) {
    lines.push("  (none >=2x yet — log recurring catches or review failed runs below)");
  } else {
    for (const p of digest.rulePromotions) {
      lines.push(`  - ${p.target} (${p.count}x)${p.lastMsg ? `: ${p.lastMsg}` : ""}`);
      lines.push(p.suggestion);
    }
  }

  lines.push("", "Recurring rule hits (>=2 runs):");
  if (digest.recurringRules.length === 0) {
    lines.push("  (none)");
  } else {
    for (const r of digest.recurringRules) {
      lines.push(`  - ${r.ruleId}: ${r.hits} hit(s) across ${r.runs} run(s) [${r.severity}]`);
    }
  }

  if (digest.reviewSignals.length > 0) {
    lines.push("", "Single catches / overrides / false-positives:");
    for (const s of digest.reviewSignals) {
      lines.push(`  - [${s.event}] ${s.target} (${s.count}x)${s.lastMsg ? `: ${s.lastMsg}` : ""}`);
    }
  }

  lines.push("", "Recent hook captures:");
  if (digest.recentHooks.length === 0) {
    lines.push("  (none yet — wire `gai learn --capture --event stop` in Cursor/Claude hooks; see `gai learn --help`)");
  } else {
    for (const h of digest.recentHooks) {
      lines.push(`  - [${h.event}] ${h.msg}`);
    }
  }

  lines.push(
    "",
    'Record durable judgment (capped): gai learn --add "<one concise rule>"',
  );
  return lines.join("\n");
}
