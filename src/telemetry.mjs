import fs from "node:fs";
import path from "node:path";
import { readConfigSync, updateConfigBurnIn } from "./config.mjs";
import { normalizeSeverity } from "./diagnostics.mjs";

const MANIFEST_REL = path.join(".guardrails", "manifest.json");
const LOG_REL = path.join(".guardrails", "log.jsonl");

export const MAX_RULES_PER_RUN = 200;
export const MAX_LOG_BYTES = 512 * 1024;

export function logFilePath(root) {
  return path.join(root, LOG_REL);
}

export function isBurnInEnabled(root, userConfig = undefined, cliOverride = undefined) {
  if (typeof cliOverride === "boolean") {
    return cliOverride;
  }
  const config = userConfig !== undefined ? (userConfig ?? {}) : readConfigSync(root).config;
  if (typeof config.burnIn === "boolean") {
    return config.burnIn;
  }
  try {
    const raw = fs.readFileSync(path.join(root, MANIFEST_REL), "utf8");
    const manifest = JSON.parse(raw);
    return manifest.burnIn !== false;
  } catch {
    return true;
  }
}

export function setBurnIn(root, enabled) {
  updateConfigBurnIn(root, enabled);
  const file = path.join(root, MANIFEST_REL);
  let manifest = { version: 1, files: {} };
  if (fs.existsSync(file)) {
    try {
      manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      manifest = { version: 1, files: {} };
    }
  }
  manifest.burnIn = Boolean(enabled);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n");
  return manifest.burnIn;
}

function normalizeRelFile(root, file) {
  if (!file || typeof file !== "string") return "";
  const normalized = path.isAbsolute(file) ? path.relative(root, file) : file;
  return normalized.replace(/\\/g, "/").replace(/^\.\//, "");
}

export function summarizeRuleHits(root, items, cap = MAX_RULES_PER_RUN) {
  if (!Array.isArray(items) || items.length === 0) {
    return { rules: [], truncated: 0 };
  }
  const agg = new Map();
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const ruleId = String(item.ruleId ?? item.rule ?? item.kind ?? "unknown");
    const severity = normalizeSeverity(item.severity);
    const file = normalizeRelFile(root, item.file);
    const count = Number.isFinite(item.count) && item.count > 0 ? Math.floor(item.count) : 1;
    const key = `${ruleId}\0${severity}\0${file}`;
    const prev = agg.get(key);
    if (prev) {
      prev.count += count;
    } else {
      agg.set(key, { ruleId, severity, count, file });
    }
  }
  const all = [...agg.values()].sort(
    (a, b) => b.count - a.count || a.ruleId.localeCompare(b.ruleId) || a.file.localeCompare(b.file),
  );
  if (all.length <= cap) {
    return { rules: all, truncated: 0 };
  }
  return { rules: all.slice(0, cap), truncated: all.length - cap };
}

function rotateLogIfNeeded(file, maxBytes = MAX_LOG_BYTES) {
  try {
    const stat = fs.statSync(file);
    if (stat.size <= maxBytes) return;
    const targetBytes = Math.floor(maxBytes * 0.75);
    const content = fs.readFileSync(file, "utf8");
    const lines = content.split(/\r?\n/).filter(Boolean);
    const kept = [];
    let bytes = 0;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const lineBytes = Buffer.byteLength(lines[i], "utf8") + 1;
      if (kept.length > 0 && bytes + lineBytes > targetBytes) break;
      kept.push(lines[i]);
      bytes += lineBytes;
    }
    kept.reverse();
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, kept.length ? kept.join("\n") + "\n" : "");
    fs.renameSync(tmp, file);
  } catch {
    return;
  }
}

export function appendLog(root, entry) {
  try {
    const file = logFilePath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const record = {
      ts: new Date().toISOString(),
      source: entry.source ?? "manual",
      ...entry,
    };
    fs.appendFileSync(file, JSON.stringify(record) + "\n");
    rotateLogIfNeeded(file);
    return record;
  } catch {
    return null;
  }
}

export function appendAutoLog(root, entry, explicitEnabled = undefined) {
  const enabled = explicitEnabled !== undefined ? Boolean(explicitEnabled) : isBurnInEnabled(root);
  if (!enabled) return null;
  const payload = { ...entry, source: "auto" };
  if (Array.isArray(entry.rules)) {
    const { rules, truncated } = summarizeRuleHits(root, entry.rules);
    payload.rules = rules;
    if (truncated > 0) payload.rulesTruncated = truncated;
  }
  return appendLog(root, payload);
}

export function readLogs(root) {
  const file = logFilePath(root);
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function slugifyRuleTarget(target) {
  const cleaned = String(target ?? "custom-rule")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "custom-rule";
}

export function buildCatchPromotionSuggestion(target, msg = "") {
  const id = `custom/${slugifyRuleTarget(target)}`;
  const safeMsg = String(msg || `prevent recurring '${target || "issue"}'`).replace(/"/g, "'");
  return [
    `  Promote to guard.config.mjs? Add a customRules or boundaries entry:`,
    `    customRules: [`,
    `      { id: "${id}", files: "src/**/*.{ts,tsx,js,cpp,h}", match: "<pattern>", message: "${safeMsg}", severity: "error" },`,
    `    ],`,
  ].join("\n");
}

function collectCatchStats(entries) {
  const catchByTarget = new Map();
  for (const e of entries) {
    const isManual = e.source === "manual" || (!e.cmd && Boolean(e.event));
    if (!isManual || e.event !== "catch") continue;
    const key = String(e.target || "(untagged)").trim() || "(untagged)";
    const prev = catchByTarget.get(key) ?? { count: 0, lastMsg: "" };
    prev.count += 1;
    if (e.msg) prev.lastMsg = String(e.msg);
    catchByTarget.set(key, prev);
  }
  return catchByTarget;
}

export function formatCatchPrompt(root, target, msg = "") {
  const entries = readLogs(root);
  const stats = collectCatchStats(entries);
  const key = String(target || "(untagged)").trim() || "(untagged)";
  const count = stats.get(key)?.count ?? 1;
  const repeatNote = count >= 2 ? ` (${count}x caught — consider enforcing it now)` : "";
  return [
    `Rule proposal for catch '${key}'${repeatNote}:`,
    buildCatchPromotionSuggestion(key, msg || stats.get(key)?.lastMsg || ""),
  ].join("\n");
}

export function resetLogs(root) {
  const file = logFilePath(root);
  if (!fs.existsSync(file)) return { removed: false, count: 0 };
  const count = readLogs(root).length;
  fs.rmSync(file, { force: true });
  return { removed: true, count };
}

export function parseSince(value) {
  if (value === undefined || value === null || value === "") return null;
  const raw = String(value).trim();
  const relMatch = raw.match(/^(\d+)([smhdw])$/i);
  if (relMatch) {
    const amount = Number(relMatch[1]);
    const unit = relMatch[2].toLowerCase();
    const mult =
      unit === "s" ? 1000
      : unit === "m" ? 60 * 1000
      : unit === "h" ? 60 * 60 * 1000
      : unit === "d" ? 24 * 60 * 60 * 1000
      : 7 * 24 * 60 * 60 * 1000;
    return {
      iso: new Date(Date.now() - amount * mult).toISOString(),
      label: raw,
    };
  }
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  const parsed = Date.parse(dateOnly ? `${raw}T00:00:00.000Z` : raw);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid --since value '${raw}'. Use ISO date (e.g. 2026-12-01) or relative duration (e.g. 7d, 24h, 2w).`);
  }
  return {
    iso: new Date(parsed).toISOString(),
    label: dateOnly ? raw : new Date(parsed).toISOString().slice(0, 10),
  };
}

export function formatBurnInHint(root, enabled = undefined, rules = [], options = {}) {
  const on = enabled !== undefined ? Boolean(enabled) : isBurnInEnabled(root);
  if (!on) return "";
  const entries = readLogs(root);
  const runEntries = entries.filter((e) => Boolean(e.cmd));
  const runs = runEntries.length;
  const failed = runEntries.filter((e) => Boolean(e.exitCode && e.exitCode !== 0)).length;
  const passed = runs - failed;
  const stats = `${runs} run${runs === 1 ? "" : "s"} (${passed} pass, ${failed} fail)`;
  const baselined =
    Number.isFinite(options?.baselined) && options.baselined > 0
      ? Math.floor(options.baselined)
      : 0;
  if (baselined > 0 && options?.exitCode !== 1) {
    return `burn-in: clean (${baselined} baselined) · ${stats} -> ${LOG_REL}`;
  }
  if (!Array.isArray(rules) || rules.length === 0) {
    return `burn-in: 0 hits · ${stats} -> ${LOG_REL}`;
  }
  const byRule = new Map();
  for (const r of rules) {
    if (!r || !r.ruleId) continue;
    const count = Number.isFinite(r.count) && r.count > 0 ? Math.floor(r.count) : 1;
    byRule.set(r.ruleId, (byRule.get(r.ruleId) ?? 0) + count);
  }
  if (byRule.size === 0) {
    return `burn-in: 0 hits · ${stats} -> ${LOG_REL}`;
  }
  const hasError = rules.some((r) => {
    if (!r || !r.ruleId) return false;
    const sev = String(r.severity ?? "error").toLowerCase();
    return sev === "error" || sev === "fail";
  });
  const sorted = [...byRule.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const shown = sorted.slice(0, 5).map(([id, n]) => `${id} (${n})`);
  const more = sorted.length > 5 ? `, +${sorted.length - 5} more` : "";
  const label = hasError ? "hit" : "warn";
  const repeatedCatches = [...collectCatchStats(entries).entries()].filter(([, info]) => info.count >= 2);
  const catchHint = repeatedCatches.length
    ? `\npropose rule: ${repeatedCatches.map(([t, info]) => `${t} (${info.count}x)`).join(", ")} -> add to customRules/boundaries in guard.config.mjs`
    : "";
  const targetRule = sorted[0]?.[0] ?? "<rule>";
  return `burn-in: ${label} ${shown.join(", ")}${more} · ${stats}\nfeedback: gai log --event false-positive|catch --target ${targetRule}${catchHint}`;
}

const INVARIANT_RULE_RE =
  /^(?:no-eval$|ui-guardrails\/(?:no-implied-eval|no-suppression-comments|electron-boundary|no-exposed-ipc-renderer|no-danger|no-sync-ipc-and-exec|ui-layer-boundary)$|drogon\/(?:no-platform-include-in-shared|no-sync-db-and-orm|no-sync-http-and-redis|no-sync-future-wait|test-integrity|unit-test-no-drogon)$|openwrt\/(?:no-system-or-popen|no-direct-uci-write-outside-writer)$|cpp\/(?:no-shell-exec|gtest-integrity|no-mixed-test-frameworks)$|integrity\/|tsc\/|(?:skipped-or-focused-test|lowered-coverage|bare-suppression|rule-removed|rule-disabled|rule-downgraded|config-file-deleted|weakened-assertions|empty-test|weak-assertion|ci-base-missing|integrity-git-error)$)/;

const INTEGRITY_KIND_RE =
  /^(?:skipped-or-focused-test|lowered-coverage|bare-suppression|rule-removed|rule-disabled|rule-downgraded|config-file-deleted|weakened-assertions|empty-test|weak-assertion|ci-base-missing|integrity-git-error|integrity\/)/;

function rulePhase(ruleId) {
  const id = String(ruleId ?? "");
  if (id.startsWith("tsc/")) return "typecheck";
  if (id.startsWith("verify/")) return "evidence";
  if (id === "clang-tidy" || id.startsWith("clang-tidy/")) return "clang-tidy";
  if (INTEGRITY_KIND_RE.test(id)) return "integrity";
  return "lint";
}

function canRecordCoverRule(entry, skippedSet, prev) {
  if (entry.rulesTruncated > 0) return false;
  if (Boolean(entry.committed) !== prev.committed) return false;
  const phase = rulePhase(prev.ruleId);
  if (skippedSet.has(phase)) return false;
  if (phase === "clang-tidy" && skippedSet.has("lint")) return false;
  if (phase === "evidence" && skippedSet.has("verify")) return false;
  if (entry.cmd === "lint" && phase !== "lint") return false;
  return true;
}

export function isInvariantRule(ruleId) {
  return INVARIANT_RULE_RE.test(String(ruleId ?? ""));
}

/**
 * Derive automatic fail->fix (`autoCatches`) and baseline-absorbed (`baselineSilenced`) counts
 * from sequential auto telemetry records without manual `gai log` entries.
 *
 * @param {any[]} entries
 * @param {{ fileExists?: (rel: string) => boolean }} [options]
 */
export function analyzeRuleOutcomes(entries, { fileExists = (_rel) => true } = {}) {
  const autoCatches = new Map();
  const baselineSilenced = new Map();
  const pending = new Map();
  let prevBaselineByRule = null;

  for (const e of entries) {
    const isManual = e.source === "manual" || (!e.cmd && Boolean(e.event));
    if (isManual) continue;
    if (e.cmd !== "lint" && e.cmd !== "check") continue;

    const hasBaselineByRule = Object.prototype.hasOwnProperty.call(e, "baselineByRule");
    const curBaselineByRule =
      e.baselineByRule && typeof e.baselineByRule === "object" ? e.baselineByRule : null;
    if (curBaselineByRule && prevBaselineByRule) {
      for (const [ruleId, rawCount] of Object.entries(curBaselineByRule)) {
        const cur = Number.isFinite(rawCount) ? Number(rawCount) : 0;
        const prev = Number.isFinite(prevBaselineByRule[ruleId]) ? Number(prevBaselineByRule[ruleId]) : 0;
        if (cur > prev) {
          baselineSilenced.set(ruleId, (baselineSilenced.get(ruleId) ?? 0) + (cur - prev));
        }
      }
    }

    const curHits = new Map();
    if (Array.isArray(e.rules)) {
      for (const r of e.rules) {
        if (!r || !r.ruleId) continue;
        const file = String(r.file ?? "");
        const key = `${r.ruleId}\0${file}`;
        const count = Number.isFinite(r.count) && r.count > 0 ? Math.floor(r.count) : 1;
        curHits.set(key, (curHits.get(key) ?? 0) + count);
      }
    }

    const isFullScope = e.scope === "all";
    const scannedSet = Array.isArray(e.scannedFiles) ? new Set(e.scannedFiles) : null;
    const skippedSet = new Set(
      Array.isArray(e.skipped) ? e.skipped.map((s) => String(s).trim().toLowerCase()) : [],
    );
    const runBaselined = typeof e.baselined === "number" ? e.baselined : 0;
    const isCommitted = Boolean(e.committed);

    for (const [key, prev] of [...pending.entries()]) {
      if (curHits.has(key)) {
        prev.count = curHits.get(key);
        if (curBaselineByRule !== null) {
          prev.baselineCount = Number(curBaselineByRule[prev.ruleId]) || 0;
        }
        prev.runBaselined = runBaselined;
        continue;
      }
      if (!canRecordCoverRule(e, skippedSet, prev)) continue;
      const covered = isFullScope || (scannedSet !== null && prev.file !== "" && scannedSet.has(prev.file));
      if (!covered) continue;

      if (prev.file && !fileExists(prev.file)) {
        pending.delete(key);
        continue;
      }

      const curRuleBase = curBaselineByRule ? (Number(curBaselineByRule[prev.ruleId]) || 0) : 0;
      const silencedByRule = curBaselineByRule !== null && curRuleBase > prev.baselineCount;
      const silencedByTotal =
        curBaselineByRule === null && typeof e.baselined === "number" && runBaselined > prev.runBaselined;
      if (silencedByRule || silencedByTotal) {
        if (curBaselineByRule === null) {
          baselineSilenced.set(prev.ruleId, (baselineSilenced.get(prev.ruleId) ?? 0) + 1);
        }
        pending.delete(key);
        continue;
      }

      autoCatches.set(prev.ruleId, (autoCatches.get(prev.ruleId) ?? 0) + 1);
      pending.delete(key);
    }

    for (const [key, count] of curHits.entries()) {
      if (pending.has(key)) continue;
      const sep = key.indexOf("\0");
      const ruleId = sep >= 0 ? key.slice(0, sep) : key;
      const file = sep >= 0 ? key.slice(sep + 1) : "";
      pending.set(key, {
        ruleId,
        file,
        count,
        originCmd: e.cmd,
        committed: isCommitted,
        baselineCount: curBaselineByRule ? (Number(curBaselineByRule[ruleId]) || 0) : 0,
        runBaselined,
      });
    }

    if (curBaselineByRule) {
      prevBaselineByRule = curBaselineByRule;
    } else if (hasBaselineByRule && e.baselineByRule === null && isFullScope) {
      prevBaselineByRule = null;
    }
  }

  return { autoCatches, baselineSilenced };
}

export function formatReport(root, options = {}) {
  const enabled = isBurnInEnabled(root);
  const sinceSpec = parseSince(options?.since);
  const allEntries = readLogs(root);
  const entries = sinceSpec
    ? allEntries.filter((e) => typeof e.ts === "string" && e.ts >= sinceSpec.iso)
    : allEntries;
  if (!entries.length) {
    if (sinceSpec && allEntries.length > 0) {
      return `Burn-in mode: ${enabled ? "ON" : "OFF"} [since=${sinceSpec.label}]\nNo burn-in records since ${sinceSpec.label} in ${LOG_REL} (${allEntries.length} older record(s)).`;
    }
    return `Burn-in mode: ${enabled ? "ON" : "OFF"}\nNo burn-in records yet in ${LOG_REL}.\nLog escaped bugs or manual outcomes with: gai log --event catch --target <name> --msg "<what happened>"`;
  }

  let runs = 0;
  let failedRuns = 0;
  let autoCount = 0;
  let manualCount = 0;
  let hookCount = 0;

  const manualByEvent = new Map();
  const fpByTarget = new Map();
  const ovrByTarget = new Map();
  const catchByTarget = new Map();
  const ruleStats = new Map();
  const ruleRuns = [];

  for (const e of entries) {
    if (e.source === "hook") {
      hookCount += 1;
      continue;
    }
    const isManual = e.source === "manual" || (!e.cmd && Boolean(e.event));
    if (isManual) {
      manualCount += 1;
      const ev = e.event ?? "note";
      manualByEvent.set(ev, (manualByEvent.get(ev) ?? 0) + 1);
      if (e.target) {
        if (ev === "false-positive") {
          fpByTarget.set(e.target, (fpByTarget.get(e.target) ?? 0) + 1);
        } else if (ev === "override") {
          ovrByTarget.set(e.target, (ovrByTarget.get(e.target) ?? 0) + 1);
        } else if (ev === "catch") {
          const prev = catchByTarget.get(e.target) ?? { count: 0, lastMsg: "" };
          prev.count += 1;
          if (e.msg) prev.lastMsg = String(e.msg);
          catchByTarget.set(e.target, prev);
        }
      } else if (ev === "catch") {
        const prev = catchByTarget.get("(untagged)") ?? { count: 0, lastMsg: "" };
        prev.count += 1;
        if (e.msg) prev.lastMsg = String(e.msg);
        catchByTarget.set("(untagged)", prev);
      }
      continue;
    }

    autoCount += 1;
    if (e.cmd) {
      runs += 1;
      if (e.exitCode && e.exitCode !== 0) failedRuns += 1;
    }

    if (Array.isArray(e.rules)) {
      const isPassingBaselinedRun =
        Number(e.baselined) > 0 && (!e.exitCode || e.exitCode === 0);
      const firedInRun = new Set();
      for (const r of e.rules) {
        if (!r || !r.ruleId) continue;
        const id = String(r.ruleId);
        const count = Number.isFinite(r.count) && r.count > 0 ? Math.floor(r.count) : 1;
        let st = ruleStats.get(id);
        if (!st) {
          st = {
            ruleId: id,
            hits: 0,
            runs: 0,
            passingBaselinedRuns: 0,
            cleanStreak: 0,
            severity: r.severity ?? "warn",
            lastTs: "",
          };
          ruleStats.set(id, st);
        }
        st.hits += count;
        if (r.severity === "error") st.severity = "error";
        if (e.ts && e.ts > st.lastTs) st.lastTs = e.ts;
        firedInRun.add(id);
      }
      for (const id of firedInRun) {
        const st = ruleStats.get(id);
        st.runs += 1;
        if (isPassingBaselinedRun) st.passingBaselinedRuns += 1;
      }
      ruleRuns.push(firedInRun);
    }
  }

  const fileExists =
    typeof options?.fileExists === "function"
      ? options.fileExists
      : (rel) => fs.existsSync(path.join(root, rel));
  const { autoCatches, baselineSilenced } = analyzeRuleOutcomes(entries, { fileExists });

  for (const target of new Set([
    ...fpByTarget.keys(),
    ...ovrByTarget.keys(),
    ...autoCatches.keys(),
    ...baselineSilenced.keys(),
  ])) {
    if (!ruleStats.has(target)) {
      ruleStats.set(target, {
        ruleId: target,
        hits: 0,
        runs: 0,
        passingBaselinedRuns: 0,
        cleanStreak: 0,
        severity: "warn",
        lastTs: "",
      });
    }
  }

  for (const st of ruleStats.values()) {
    let streak = 0;
    for (let i = ruleRuns.length - 1; i >= 0; i -= 1) {
      if (ruleRuns[i].has(st.ruleId)) break;
      streak += 1;
    }
    st.cleanStreak = streak;
  }

  const sinceTag = sinceSpec ? ` [since=${sinceSpec.label}]` : "";
  const lines = [
    `guard-ai burn-in report [mode=${enabled ? "ON" : "OFF"}]${sinceTag} (${entries.length} records, ${LOG_REL})`,
    `CLI runs: ${runs} (${failedRuns} failed) · auto-telemetry: ${autoCount} · hook captures: ${hookCount} · manual logs: ${manualCount}`,
  ];

  const sortedRules = [...ruleStats.values()].sort(
    (a, b) =>
      b.hits - a.hits ||
      (autoCatches.get(b.ruleId) ?? 0) - (autoCatches.get(a.ruleId) ?? 0) ||
      (fpByTarget.get(b.ruleId) ?? 0) - (fpByTarget.get(a.ruleId) ?? 0) ||
      a.ruleId.localeCompare(b.ruleId),
  );

  lines.push("", "Rule telemetry (auto):");
  if (sortedRules.length === 0) {
    lines.push("  (no rule hits recorded yet — runs with rules[] will appear here automatically)");
  } else {
    const colW = Math.max(24, ...sortedRules.map((r) => r.ruleId.length));
    lines.push(`  ${"rule".padEnd(colW)}  hits  auto  sil  runs  clean  fp  ovr  last`);
    for (const r of sortedRules) {
      const auto = autoCatches.get(r.ruleId) ?? 0;
      const sil = baselineSilenced.get(r.ruleId) ?? 0;
      const fp = fpByTarget.get(r.ruleId) ?? 0;
      const ovr = ovrByTarget.get(r.ruleId) ?? 0;
      const last = r.lastTs ? r.lastTs.slice(0, 10) : "-";
      lines.push(
        `  ${r.ruleId.padEnd(colW)}  ${String(r.hits).padStart(4)}  ${String(auto).padStart(4)}  ${String(sil).padStart(3)}  ${String(r.runs).padStart(4)}  ${String(r.cleanStreak).padStart(5)}  ${String(fp).padStart(2)}  ${String(ovr).padStart(3)}  ${last}`,
      );
    }
  }

  lines.push("", "Manual outcomes (escaped bugs / overrides / skills):");
  if (manualByEvent.size === 0) {
    lines.push("  (none yet — record linter-missed bugs via `gai log --event catch --target <name> --msg \"...\"`)");
  } else {
    for (const [ev, count] of [...manualByEvent.entries()].sort((a, b) => b[1] - a[1])) {
      lines.push(`  ${ev.padEnd(18)} ${count}`);
    }
  }

  const falsePositives = manualByEvent.get("false-positive") ?? 0;
  const overrides = manualByEvent.get("override") ?? 0;
  const catches = manualByEvent.get("catch") ?? 0;
  const gradReady = sortedRules.filter((r) => r.hits > 0 && r.cleanStreak >= 5);
  const highValue = sortedRules.filter(
    (r) => (autoCatches.get(r.ruleId) ?? 0) > 0 || (catchByTarget.get(r.ruleId)?.count ?? 0) > 0,
  );
  const noiseCandidates = sortedRules.filter((r) => {
    const auto = autoCatches.get(r.ruleId) ?? 0;
    const manual = catchByTarget.get(r.ruleId)?.count ?? 0;
    const sil = baselineSilenced.get(r.ruleId) ?? 0;
    const fp = fpByTarget.get(r.ruleId) ?? 0;
    if (auto > 0 || manual > 0) return false;
    if (isInvariantRule(r.ruleId)) return false;
    const onlyPassingBaselined = r.runs > 0 && r.passingBaselinedRuns === r.runs;
    return fp > 0 || sil > 0 || (!onlyPassingBaselined && r.hits >= 5 && r.runs >= 3);
  });
  const noisyInvariants = sortedRules.filter((r) => {
    if (!isInvariantRule(r.ruleId)) return false;
    const auto = autoCatches.get(r.ruleId) ?? 0;
    const manual = catchByTarget.get(r.ruleId)?.count ?? 0;
    const fp = fpByTarget.get(r.ruleId) ?? 0;
    const sil = baselineSilenced.get(r.ruleId) ?? 0;
    return auto === 0 && manual === 0 && (fp > 0 || sil > 0);
  });
  const nonInvariantFalsePositives = [...fpByTarget.entries()].reduce(
    (sum, [target, count]) => (isInvariantRule(target) ? sum : sum + count),
    0,
  );
  const untaggedFalsePositives = Math.max(
    0,
    falsePositives - [...fpByTarget.values()].reduce((sum, c) => sum + c, 0),
  );
  const actionableFalsePositives = nonInvariantFalsePositives + untaggedFalsePositives;

  lines.push("", "Improvement hints:");
  if (highValue.length > 0) {
    lines.push(
      `  - High-value (keep error): ${highValue
        .map((r) => {
          const auto = autoCatches.get(r.ruleId) ?? 0;
          const manual = catchByTarget.get(r.ruleId)?.count ?? 0;
          return manual > 0 ? `${r.ruleId} (auto=${auto}, manual=${manual})` : `${r.ruleId} (auto=${auto})`;
        })
        .join(", ")}`,
    );
  }
  if (noiseCandidates.length > 0) {
    lines.push(
      `  - Suspected noise (0 catches — consider downgrading to warn or disabling): ${noiseCandidates
        .map((r) => `${r.ruleId} (hits=${r.hits}, sil=${baselineSilenced.get(r.ruleId) ?? 0}, fp=${fpByTarget.get(r.ruleId) ?? 0})`)
        .join(", ")}`,
    );
  }
  if (noisyInvariants.length > 0) {
    lines.push(
      `  - Protected safety/boundary rule(s) with FP/baseline noise (tighten pattern, do not disable): ${noisyInvariants.map((r) => r.ruleId).join(", ")}`,
    );
  }
  if (gradReady.length > 0) {
    lines.push(
      `  - ${gradReady.length} rule(s) clean for >=5 consecutive runs: ${gradReady.map((r) => r.ruleId).join(", ")}`,
    );
  }
  if (actionableFalsePositives > 0) {
    lines.push(`  - ${actionableFalsePositives} false positive(s): tighten or remove noisy rules.`);
  }
  if (overrides > 0) {
    lines.push(`  - ${overrides} override(s): investigate why the rule was bypassed.`);
  }
  if (catches > 0) {
    const repeated = [...catchByTarget.entries()]
      .filter(([, info]) => info.count >= 2)
      .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]));
    if (repeated.length > 0) {
      lines.push(
        `  - ${catches} manual catch(es) outside linter coverage — repeated target(s) ready to promote to guard.config.mjs:`,
      );
      for (const [target, info] of repeated) {
        lines.push(`    * ${target} (${info.count}x)`);
        lines.push(buildCatchPromotionSuggestion(target, info.lastMsg));
      }
    } else {
      lines.push(`  - ${catches} manual catch(es) outside linter coverage: consider promoting to customRules/boundaries in guard.config.mjs.`);
      const [firstTarget, firstInfo] = [...catchByTarget.entries()][0] ?? [];
      if (firstTarget) {
        lines.push(buildCatchPromotionSuggestion(firstTarget, firstInfo.lastMsg));
      }
    }
  }
  if (
    highValue.length === 0 &&
    noiseCandidates.length === 0 &&
    noisyInvariants.length === 0 &&
    gradReady.length === 0 &&
    falsePositives === 0 &&
    overrides === 0 &&
    catches === 0
  ) {
    lines.push("  - Keep running `gai lint` / `gai check` (or install `gai hook install` for automatic pre-push tracking).");
  }

  return lines.join("\n");
}
