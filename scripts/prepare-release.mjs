import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkReleaseState, compareSemver, nextVersion, promoteUnreleased } from "./release-check.mjs";
import { syncPluginFiles } from "./sync-plugin.mjs";

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

function parseArgs(argv) {
  const opts = { root: process.cwd(), bump: null, date: todayUtc(), dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root") opts.root = argv[++i];
    else if (arg === "--date") opts.date = argv[++i];
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (!opts.bump) opts.bump = arg;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!opts.bump) throw new Error("usage: node scripts/prepare-release.mjs <patch|minor|major|x.y.z> [--dry-run]");
  return opts;
}

/**
 * @param {{ root?: string, bump?: string, date?: string, dryRun?: boolean }} [options]
 */
export function prepareRelease({ root, bump, date = todayUtc(), dryRun = false } = {}) {
  const pkgPath = path.join(root, "package.json");
  const changelogPath = path.join(root, "CHANGELOG.md");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const changelog = fs.readFileSync(changelogPath, "utf8");
  const version = nextVersion(pkg.version, bump);
  if (compareSemver(version, pkg.version) <= 0) {
    throw new Error(`next version ${version} must be greater than current ${pkg.version}`);
  }

  const pre = checkReleaseState({
    pkgVersion: pkg.version,
    lockVersion: JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8")).version,
    changelog,
    requireNotes: true,
  });
  if (!pre.ok) throw new Error(pre.errors.join("\n"));

  const nextChangelog = promoteUnreleased(changelog, version, date);
  if (dryRun) {
    return { version, changelog: nextChangelog, dryRun: true };
  }

  const bumped = spawnSync("npm", ["version", version, "--no-git-tag-version"], {
    cwd: root,
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  if (bumped.status !== 0) {
    throw new Error((bumped.stderr || bumped.stdout || "npm version failed").trim());
  }
  fs.writeFileSync(changelogPath, nextChangelog);
  if (
    fs.existsSync(path.join(root, ".cursor-plugin", "plugin.json")) ||
    fs.existsSync(path.join(root, ".claude-plugin", "plugin.json"))
  ) {
    syncPluginFiles({ root });
  }

  const post = checkReleaseState({
    pkgVersion: version,
    lockVersion: JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8")).version,
    changelog: nextChangelog,
  });
  if (!post.ok) throw new Error(post.errors.join("\n"));
  return { version, changelog: nextChangelog, dryRun: false };
}

const thisFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === thisFile) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const result = prepareRelease(opts);
    process.stdout.write(
      [
        result.dryRun ? `dry-run release ${result.version}` : `prepared release ${result.version}`,
        "Next:",
        "  npm test",
        `  git add package.json package-lock.json CHANGELOG.md`,
        `  git commit -m "release: v${result.version}"`,
        `  git tag -a v${result.version} -m "v${result.version}"`,
        "  git push origin HEAD",
        `  git push origin v${result.version}`,
        "",
      ].join("\n"),
    );
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}
