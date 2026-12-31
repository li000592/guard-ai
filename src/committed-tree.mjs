import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { exists, findGitRoot, realPath } from "./detect.mjs";

function linkNodeModulesIfPresent(sourceDir, targetDir) {
  const src = path.join(sourceDir, "node_modules");
  const dst = path.join(targetDir, "node_modules");
  if (!exists(src) || exists(dst)) return;
  try {
    fs.symlinkSync(src, dst, process.platform === "win32" ? "junction" : "dir");
  } catch {
    // Best-effort: symlink may fail on restricted filesystems
  }
}

/**
 * Extract HEAD into a temporary directory via `git archive` so checks run
 * against the committed tree rather than uncommitted working-tree files.
 */
export async function withCommittedTree(root, callback, { ref = "HEAD" } = {}) {
  const gitRoot = findGitRoot(root);
  if (!gitRoot) {
    throw new Error("--committed requires a git repository.");
  }
  const canonRoot = realPath(root);
  const canonGitRoot = realPath(gitRoot);
  const relSub = path.relative(canonGitRoot, canonRoot);
  if (relSub.startsWith("..") || path.isAbsolute(relSub)) {
    throw new Error("--committed path must reside inside the git repository.");
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gai-committed-"));
  try {
    const archiveArgs = ["archive", "--format=tar", ref];
    if (relSub && relSub !== ".") {
      archiveArgs.push("--", relSub.split(path.sep).join("/"));
    }
    const arch = spawnSync("git", archiveArgs, {
      cwd: canonGitRoot,
      maxBuffer: 256 * 1024 * 1024,
    });
    if (arch.status !== 0) {
      const msg = (arch.stderr ? arch.stderr.toString("utf8") : "").trim() || `git archive exited ${arch.status}`;
      throw new Error(`--committed failed to archive ${ref}: ${msg}`);
    }
    const tar = spawnSync("tar", ["-xf", "-", "-C", tmpDir], {
      input: arch.stdout,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (tar.error || tar.status !== 0) {
      const msg =
        tar.error?.message ||
        (tar.stderr ? tar.stderr.toString("utf8") : "").trim() ||
        `tar exited ${tar.status}`;
      throw new Error(`--committed failed to extract archive (requires tar on PATH): ${msg}`);
    }

    const workRoot = relSub && relSub !== "." ? path.join(tmpDir, relSub) : tmpDir;
    if (!exists(workRoot)) {
      throw new Error(`--committed path '${relSub}' does not exist in ${ref}.`);
    }
    linkNodeModulesIfPresent(canonGitRoot, tmpDir);
    if (workRoot !== tmpDir) {
      linkNodeModulesIfPresent(canonRoot, workRoot);
    }
    return await callback({ workRoot, gitRoot: canonGitRoot, tmpDir });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
