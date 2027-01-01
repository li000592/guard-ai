import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkPluginFiles } from "./sync-plugin.mjs";

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const HEADING_RE = /^## \[([^\]]+)\](?: - (\d{4}-\d{2}-\d{2}))?(?: \[YANKED\])?\s*$/;

export function parseSemver(version) {
  const match = SEMVER_RE.exec(String(version ?? ""));
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), raw: match[0] };
}

export function compareSemver(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return null;
  return left.major - right.major || left.minor - right.minor || left.patch - right.patch;
}

export function nextVersion(current, bump) {
  const parsed = parseSemver(current);
  if (!parsed) throw new Error(`invalid version: ${current}`);
  if (bump === "major") return `${parsed.major + 1}.0.0`;
  if (bump === "minor") return `${parsed.major}.${parsed.minor + 1}.0`;
  if (bump === "patch") return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
  if (parseSemver(bump)) return bump;
  throw new Error(`invalid bump: ${bump}`);
}

export function parseChangelog(text) {
  const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  const sections = [];
  let current = null;
  for (const line of lines) {
    const heading = HEADING_RE.exec(line);
    if (heading) {
      current = { name: heading[1], date: heading[2] ?? null, body: [] };
      sections.push(current);
      continue;
    }
    if (current) current.body.push(line);
  }
  return sections.map((section) => ({
    name: section.name,
    date: section.date,
    body: section.body.join("\n").trim(),
  }));
}

export function extractReleaseNotes(changelog, version) {
  const section = parseChangelog(changelog).find((item) => item.name === version);
  if (!section) throw new Error(`CHANGELOG.md has no [${version}] section`);
  if (!section.body) throw new Error(`CHANGELOG.md [${version}] section is empty`);
  return section.body + "\n";
}

function sectionMap(changelog) {
  return new Map(parseChangelog(changelog).map((section) => [section.name, section]));
}

/**
 * @param {{ pkgVersion?: string, lockVersion?: string, changelog?: string, tag?: string | null, requireNotes?: boolean }} [options]
 */
export function checkReleaseState({
  pkgVersion,
  lockVersion,
  changelog,
  tag = null,
  requireNotes = false,
} = {}) {
  const errors = [];
  if (!parseSemver(pkgVersion)) errors.push(`package.json version is not semver: ${pkgVersion}`);
  if (lockVersion && lockVersion !== pkgVersion) {
    errors.push(`package-lock.json version ${lockVersion} does not match package.json ${pkgVersion}`);
  }
  if (!changelog || !String(changelog).includes("# Changelog")) {
    errors.push("CHANGELOG.md is missing or does not start with a changelog");
  }

  const sections = sectionMap(changelog ?? "");
  const unreleased = sections.get("Unreleased");
  if (!unreleased) errors.push("CHANGELOG.md must keep an ## [Unreleased] section");

  const current = sections.get(pkgVersion);
  if (!current) errors.push(`CHANGELOG.md has no [${pkgVersion}] section for the current package.json version`);
  else if (!current.date) errors.push(`CHANGELOG.md [${pkgVersion}] must include a YYYY-MM-DD date`);
  else if (!current.body) errors.push(`CHANGELOG.md [${pkgVersion}] section is empty`);

  if (tag) {
    const expected = `v${pkgVersion}`;
    if (tag !== expected) errors.push(`git tag ${tag} does not match package.json version ${pkgVersion} (expected ${expected})`);
  }

  if (requireNotes && unreleased && !unreleased.body) {
    errors.push("CHANGELOG.md [Unreleased] is empty; write the notable changes before releasing");
  }

  return { ok: errors.length === 0, errors };
}

function isIncludedInPackageFiles(relPath, pkgFiles) {
  const norm = relPath.replace(/^[.][\/]/, "").replace(/\\/g, "/");
  return (pkgFiles ?? []).some((entry) => {
    const clean = String(entry).replace(/^[.][\/]/, "").replace(/\/$/, "");
    return norm === clean || norm.startsWith(clean + "/");
  });
}

export function checkReadmeLinks(root, pkgFiles = []) {
  const errors = [];
  const readmePath = path.join(root, "README.md");
  if (!fs.existsSync(readmePath)) return { ok: true, errors };
  const text = fs.readFileSync(readmePath, "utf8");
  for (const match of text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
    const rawTarget = match[1].trim();
    if (!rawTarget || /^(?:https?:|mailto:|#)/.test(rawTarget)) continue;
    const cleanRel = rawTarget.split("#")[0].split("?")[0];
    if (!cleanRel) continue;
    const absTarget = path.resolve(root, cleanRel);
    if (!fs.existsSync(absTarget)) {
      errors.push(`README.md link target does not exist: ${cleanRel}`);
    } else if (!isIncludedInPackageFiles(cleanRel, pkgFiles)) {
      errors.push(`README.md link target is not included in package.json files: ${cleanRel}`);
    }
  }
  return { ok: errors.length === 0, errors };
}

export function promoteUnreleased(changelog, version, date) {
  if (!parseSemver(version)) throw new Error(`invalid version: ${version}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`invalid date: ${date}`);
  const sections = parseChangelog(changelog);
  const unreleased = sections.find((section) => section.name === "Unreleased");
  if (!unreleased?.body) throw new Error("CHANGELOG.md [Unreleased] is empty");
  if (sections.some((section) => section.name === version)) {
    throw new Error(`CHANGELOG.md already has a [${version}] section`);
  }

  const lines = String(changelog).replace(/\r\n/g, "\n").split("\n");
  const unreleasedIndex = lines.findIndex((line) => HEADING_RE.exec(line)?.[1] === "Unreleased");
  if (unreleasedIndex < 0) throw new Error("CHANGELOG.md must keep an ## [Unreleased] section");
  let nextIndex = lines.length;
  for (let i = unreleasedIndex + 1; i < lines.length; i += 1) {
    if (HEADING_RE.test(lines[i])) {
      nextIndex = i;
      break;
    }
  }
  const promoted = [
    ...lines.slice(0, unreleasedIndex + 1),
    "",
    `## [${version}] - ${date}`,
    "",
    unreleased.body,
    "",
    ...lines.slice(nextIndex),
  ];
  return promoted.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\s*$/, "\n");
}

function readRepo(root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
  const changelog = fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8");
  return { pkg, lock, changelog };
}

function parseArgs(argv) {
  const opts = { root: process.cwd(), tag: null, notes: null, requireNotes: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root") opts.root = argv[++i];
    else if (arg === "--tag") opts.tag = argv[++i];
    else if (arg === "--notes") opts.notes = argv[++i];
    else if (arg === "--require-notes") opts.requireNotes = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return opts;
}

export function runReleaseCheck(argv = process.argv.slice(2), io = process) {
  const opts = parseArgs(argv);
  const { pkg, lock, changelog } = readRepo(opts.root);
  if (opts.notes) {
    io.stdout.write(extractReleaseNotes(changelog, opts.notes.replace(/^v/, "")));
    return 0;
  }
  const result = checkReleaseState({
    pkgVersion: pkg.version,
    lockVersion: lock.version,
    changelog,
    tag: opts.tag,
    requireNotes: opts.requireNotes,
  });
  const readmeLinks = checkReadmeLinks(opts.root, pkg.files);
  const pluginCheck = fs.existsSync(path.join(opts.root, ".cursor-plugin", "plugin.json")) ||
    fs.existsSync(path.join(opts.root, ".claude-plugin", "plugin.json"))
    ? checkPluginFiles(opts.root, pkg)
    : { ok: true, errors: [] };
  const allErrors = [...result.errors, ...readmeLinks.errors, ...pluginCheck.errors];
  if (allErrors.length > 0) {
    for (const error of allErrors) io.stderr.write(`${error}\n`);
    return 1;
  }
  io.stdout.write(`release metadata ok: ${pkg.name}@${pkg.version}\n`);
  return 0;
}

const thisFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === thisFile) {
  try {
    process.exitCode = runReleaseCheck();
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}
