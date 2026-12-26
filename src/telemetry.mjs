import fs from "node:fs";
import path from "node:path";
import { readConfigSync, updateConfigBurnIn } from "./config.mjs";

const MANIFEST_REL = path.join(".guardrails", "manifest.json");
const LOG_REL = path.join(".guardrails", "log.jsonl");

export function logFilePath(root) {
  return path.join(root, LOG_REL);
}

export function isBurnInEnabled(root, userConfig = undefined) {
  if (userConfig && typeof userConfig.burnIn === "boolean") {
    return userConfig.burnIn;
  }
  const { config } = readConfigSync(root);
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

export function appendLog(root, entry) {
  try {
    const file = logFilePath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const record = {
      ts: new Date().toISOString(),
      ...entry,
    };
    fs.appendFileSync(file, JSON.stringify(record) + "\n");
    return record;
  } catch {
    return null;
  }
}

export function appendAutoLog(root, entry, explicitEnabled = undefined) {
  const enabled = explicitEnabled !== undefined ? Boolean(explicitEnabled) : isBurnInEnabled(root);
  if (!enabled) return null;
  return appendLog(root, entry);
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

export function formatReport(root) {
  const enabled = isBurnInEnabled(root);
  const entries = readLogs(root);
  if (!entries.length) {
    return `Burn-in mode: ${enabled ? "ON" : "OFF"}\nNo burn-in records yet in ${LOG_REL}.\nLog events with: guardrails-for-ai log . --event catch --target <rule> --msg "<what happened>"`;
  }

  const byEvent = new Map();
  const byTarget = new Map();
  let runs = 0;
  let failedRuns = 0;

  for (const e of entries) {
    const ev = e.event ?? e.cmd ?? "unknown";
    byEvent.set(ev, (byEvent.get(ev) ?? 0) + 1);
    if (e.target) {
      const key = `${ev}:${e.target}`;
      byTarget.set(key, (byTarget.get(key) ?? 0) + 1);
    }
    if (e.cmd) {
      runs += 1;
      if (e.exitCode && e.exitCode !== 0) failedRuns += 1;
    }
  }

  const lines = [
    `guardrails-for-ai burn-in report [mode=${enabled ? "ON" : "OFF"}] (${entries.length} records, ${LOG_REL})`,
    `CLI runs: ${runs} (${failedRuns} failed)`,
    "",
    "Event counts:",
    ...[...byEvent.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `  ${k.padEnd(18)} ${v}`),
  ];

  if (byTarget.size) {
    lines.push("", "By target:");
    for (const [k, v] of [...byTarget.entries()].sort((a, b) => b[1] - a[1])) {
      lines.push(`  ${k.padEnd(32)} ${v}`);
    }
  }

  const falsePositives = byEvent.get("false-positive") ?? 0;
  const overrides = byEvent.get("override") ?? 0;
  const catches = byEvent.get("catch") ?? 0;

  lines.push("", "Improvement hints:");
  if (catches > 0) lines.push(`  - ${catches} real catch(es): keep or promote those checks higher (types/lint).`);
  if (falsePositives > 0) lines.push(`  - ${falsePositives} false positive(s): tighten or remove noisy rules.`);
  if (overrides > 0) lines.push(`  - ${overrides} override(s): investigate why the rule was bypassed.`);
  if (catches === 0 && falsePositives === 0 && overrides === 0) {
    lines.push("  - Record real outcomes with `log --event catch|false-positive|override|skill` to evaluate value.");
  }

  return lines.join("\n");
}
