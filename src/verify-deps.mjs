import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const LOCAL_SPEC_RE = /^(?:workspace:|file:|link:|portal:|patch:|git\+|github:|https?:\/\/)/i;
const NEW_PKG_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000;

function isValidNpmName(name) {
  return /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/.test(name);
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

export async function verifyNpmPackages(
  names,
  { fetchImpl = globalThis.fetch, nowMs = Date.now(), registry = "https://registry.npmjs.org" } = {},
) {
  const unique = [...new Set(names.filter(Boolean))];
  const results = [];
  const concurrency = 6;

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
        const encoded = name.startsWith("@") ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name);
        const url = `${registry.replace(/\/+$/, "")}/${encoded}`;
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
          return {
            name,
            status: "WARN",
            reason: `Network error checking '${name}': ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }),
    );
    results.push(...settled);
  }

  return results;
}

export async function runVerifyDeps(root, { packages = [], all = false, fetchImpl = globalThis.fetch } = {}) {
  const start = Date.now();
  let targets = [...packages];
  let sourceLabel = "explicit args";

  if (!targets.length && !all) {
    const diff = spawnSync("git", ["diff", "HEAD", "--unified=0", "--no-color", "--", "package.json"], {
      cwd: root,
      encoding: "utf8",
    });
    if (diff.status === 0 && diff.stdout) {
      const known = new Set(collectPackageJsonDeps(root));
      targets = extractAddedDepsFromDiff(diff.stdout).filter((n) => known.size === 0 || known.has(n));
      if (targets.length) sourceLabel = "git diff package.json";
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

  const results = await verifyNpmPackages(targets, { fetchImpl });
  const fail = results.filter((r) => r.status === "FAIL").length;
  const warn = results.filter((r) => r.status === "WARN").length;
  const lines = results.map((r) => `${r.status.padEnd(4)}  ${r.name} — ${r.reason}`);
  lines.push(
    `verify-deps (${sourceLabel}, ${results.length} pkg): ${fail ? "FAIL" : warn ? "WARN" : "PASS"} (${
      Date.now() - start
    }ms)`,
  );

  return {
    results,
    fail,
    warn,
    exitCode: fail ? 1 : 0,
    text: lines.join("\n"),
  };
}
