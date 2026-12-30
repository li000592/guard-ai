import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { findGitRoot } from "./detect.mjs";

const DEFAULT_REGISTRY = "https://registry.npmjs.org";
const LOCAL_SPEC_RE = /^(?:workspace:|file:|link:|portal:|patch:|git\+|github:|https?:\/\/)/i;
const NEW_PKG_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000;

function isValidNpmName(name) {
  return /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(name);
}

/**
 * Read registry and `@scope:registry` mappings from `.npmrc` in `gitRoot` and `root`.
 * Intentionally ignores auth keys (`_authToken`, `_auth`, passwords) so secrets are never read or logged.
 */
export function readNpmrcRegistries(root) {
  const result = { defaultRegistry: DEFAULT_REGISTRY, scoped: {} };
  const dirs = [];
  const gitRoot = findGitRoot(root);
  if (gitRoot && path.resolve(gitRoot) !== path.resolve(root)) dirs.push(gitRoot);
  dirs.push(root);
  for (const dir of dirs) {
    const file = path.join(dir, ".npmrc");
    if (!fs.existsSync(file)) continue;
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#") || line.startsWith(";")) continue;
      if (/auth|password|_token/i.test(line)) continue;
      const scopedM = line.match(/^(@[a-z0-9-~][a-z0-9-._~]*):registry\s*=\s*(.+)$/i);
      if (scopedM) {
        const url = scopedM[2].trim().replace(/\/+$/, "");
        if (/^https?:\/\//i.test(url)) result.scoped[scopedM[1].toLowerCase()] = url;
        continue;
      }
      const defM = line.match(/^registry\s*=\s*(.+)$/i);
      if (defM) {
        const url = defM[1].trim().replace(/\/+$/, "");
        if (/^https?:\/\//i.test(url)) result.defaultRegistry = url;
      }
    }
  }
  return result;
}

export function resolveRegistryForPackage(name, registries) {
  if (!registries) return DEFAULT_REGISTRY;
  if (name.startsWith("@")) {
    const slash = name.indexOf("/");
    if (slash > 1) {
      const scope = name.slice(0, slash).toLowerCase();
      if (registries.scoped?.[scope]) return registries.scoped[scope];
    }
  }
  return registries.defaultRegistry || DEFAULT_REGISTRY;
}

/**
 * Extracts newly added dependency names from a `git diff` of `package.json`.
 */
export function extractAddedDepsFromDiff(diffText) {
  if (!diffText || !diffText.trim()) return [];
  const added = new Set();
  for (const line of diffText.split(/\r?\n/)) {
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    const m = line.match(/^\+\s*"((?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*)"\s*:\s*"([^"]+)"/);
    if (!m) continue;
    const [, pkgName, spec] = m;
    if (
      [
        "name",
        "version",
        "description",
        "type",
        "main",
        "module",
        "types",
        "license",
        "homepage",
        "packageManager",
      ].includes(pkgName)
    ) {
      continue;
    }
    if (LOCAL_SPEC_RE.test(spec)) continue;
    if (isValidNpmName(pkgName)) added.add(pkgName);
  }
  return [...added];
}

export function collectPackageJsonDeps(root) {
  const p = path.join(root, "package.json");
  if (!fs.existsSync(p)) return [];
  const pkg = JSON.parse(fs.readFileSync(p, "utf8"));
  const out = new Set();
  for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const map = pkg[section];
    if (!map || typeof map !== "object") continue;
    for (const [name, spec] of Object.entries(map)) {
      if (typeof spec === "string" && LOCAL_SPEC_RE.test(spec)) continue;
      if (isValidNpmName(name)) out.add(name);
    }
  }
  return [...out];
}

const NETWORK_ERROR_CODES = new Set([
  "ENOTFOUND",
  "ECONNREFUSED",
  "ECONNRESET",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ETIMEDOUT",
]);

function isNetworkError(err) {
  if (!err || typeof err !== "object") return false;
  if (err.name === "TimeoutError" || err.name === "AbortError") return true;
  if (typeof err.code === "string" && NETWORK_ERROR_CODES.has(err.code)) return true;
  const causeCode = err.cause?.code;
  if (typeof causeCode === "string" && NETWORK_ERROR_CODES.has(causeCode)) return true;
  return false;
}

export async function verifyNpmPackages(
  names,
  { fetchImpl = globalThis.fetch, nowMs = Date.now(), registry = DEFAULT_REGISTRY, registries = null, offline = false } = {},
) {
  const unique = [...new Set(names.filter(Boolean))];
  if (offline) {
    return unique.map((name) => ({
      name,
      status: "WARN",
      offline: true,
      reason: `Skipped npm registry check (--offline mode).`,
    }));
  }
  const results = [];
  const concurrency = 6;
  const effectiveRegistries = registries ?? { defaultRegistry: registry, scoped: {} };

  for (let i = 0; i < unique.length; i += concurrency) {
    const batch = unique.slice(i, i + concurrency);
    const settled = await Promise.all(
      batch.map(async (name) => {
        if (!isValidNpmName(name)) {
          return {
            name,
            status: "FAIL",
            reason: `Invalid npm package name '${name}'.`,
          };
        }
        const pkgRegistry = resolveRegistryForPackage(name, effectiveRegistries);
        const encoded = name.startsWith("@") ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name);
        const url = `${pkgRegistry.replace(/\/+$/, "")}/${encoded}`;
        try {
          const res = await fetchImpl(url, {
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(8000),
          });
          if (res.status === 404) {
            return {
              name,
              status: "FAIL",
              reason: `404 Not Found on npm — possible AI hallucination / slopsquatting risk.`,
            };
          }
          if (!res.ok) {
            return {
              name,
              status: "WARN",
              reason: `Registry returned HTTP ${res.status} for '${name}'.`,
            };
          }
          const data = await res.json();
          const latest = data?.["dist-tags"]?.latest;
          const latestMeta = latest ? data?.versions?.[latest] : null;
          if (latestMeta?.deprecated) {
            return {
              name,
              status: "WARN",
              latest,
              reason: `Deprecated (${latest}): ${latestMeta.deprecated}`,
            };
          }
          const createdIso = data?.time?.created;
          if (createdIso) {
            const ageMs = nowMs - Date.parse(createdIso);
            if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < NEW_PKG_THRESHOLD_MS) {
              return {
                name,
                status: "WARN",
                latest,
                reason: `Newly created package (${createdIso.slice(0, 10)}, <7 days old) — verify publisher.`,
              };
            }
          }
          return {
            name,
            status: "PASS",
            latest: latest ?? "ok",
            reason: `verified (${latest ?? "exists"})`,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const offlineHit = isNetworkError(err);
          return {
            name,
            status: "WARN",
            ...(offlineHit ? { offline: true } : {}),
            reason: offlineHit
              ? `Registry unreachable (offline/network error): ${msg} — re-run online or pass --offline to skip.`
              : `Network error checking '${name}': ${msg}`,
          };
        }
      }),
    );
    results.push(...settled);
  }

  return results;
}

export async function runVerifyDeps(
  root,
  { packages = [], all = false, base = null, fetchImpl = globalThis.fetch, registries = undefined, offline = false } = {},
) {
  const start = Date.now();
  let targets = [...packages];
  let sourceLabel = "explicit args";

  if (!targets.length && !all) {
    let baseRef = "HEAD";
    if (base) {
      const mb = spawnSync("git", ["merge-base", base, "HEAD"], { cwd: root, encoding: "utf8" });
      baseRef = mb.status === 0 && mb.stdout.trim() ? mb.stdout.trim() : base;
      sourceLabel = mb.status === 0 && mb.stdout.trim() ? `git diff ${base}...HEAD package.json` : `git diff ${base} package.json`;
    }
    const basePkgRes = spawnSync("git", ["show", `${baseRef}:package.json`], { cwd: root, encoding: "utf8" });
    if (basePkgRes.status === 0 && basePkgRes.stdout) {
      try {
        const basePkg = JSON.parse(basePkgRes.stdout);
        const baseDeps = new Set();
        for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
          const map = basePkg[section];
          if (!map || typeof map !== "object") continue;
          for (const name of Object.keys(map)) baseDeps.add(name);
        }
        targets = collectPackageJsonDeps(root).filter((n) => !baseDeps.has(n));
        if (targets.length && sourceLabel === "explicit args") sourceLabel = "git diff package.json";
      } catch {
        // Fall back to line diff if base package.json is not valid JSON
      }
    }
    if (!targets.length && basePkgRes.status !== 0) {
      const diff = spawnSync("git", ["diff", baseRef, "--unified=0", "--no-color", "--", "package.json"], {
        cwd: root,
        encoding: "utf8",
      });
      if (diff.status === 0 && diff.stdout) {
        const known = new Set(collectPackageJsonDeps(root));
        targets = extractAddedDepsFromDiff(diff.stdout).filter((n) => known.size === 0 || known.has(n));
        if (targets.length && sourceLabel === "explicit args") sourceLabel = "git diff package.json";
      }
    }
  }

  if (!targets.length) {
    targets = collectPackageJsonDeps(root);
    sourceLabel = "package.json";
  }

  if (!targets.length) {
    return {
      results: [],
      fail: 0,
      warn: 0,
      exitCode: 0,
      text: `PASS  verify-deps (${Date.now() - start}ms) — no npm dependencies to check`,
    };
  }

  const resolvedRegistries = registries ?? readNpmrcRegistries(root);
  const results = await verifyNpmPackages(targets, { fetchImpl, registries: resolvedRegistries, offline });
  const fail = results.filter((r) => r.status === "FAIL").length;
  const warn = results.filter((r) => r.status === "WARN").length;
  const allOffline = results.length > 0 && results.every((r) => "offline" in r && Boolean(r.offline));
  const offlineSuffix = offline
    ? " (offline — skipped registry)"
    : allOffline
      ? " (offline/unreachable — pass --offline to skip waits)"
      : "";
  const lines = results.map((r) => `${r.status.padEnd(4)}  ${r.name} — ${r.reason}`);
  lines.push(
    `verify-deps (${sourceLabel}, ${results.length} pkg): ${fail ? "FAIL" : warn ? "WARN" : "PASS"}${offlineSuffix} (${
      Date.now() - start
    }ms)`,
  );

  return {
    results,
    fail,
    warn,
    ...(allOffline ? { offline: true } : {}),
    exitCode: fail ? 1 : 0,
    text: lines.join("\n"),
  };
}
