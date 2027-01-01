import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { exists, findGitRoot } from "./detect.mjs";
import { getSubprojectPrefix } from "./init.mjs";

function hookMarkers(subPrefix) {
  if (subPrefix) {
    return {
      start: `# guard-ai:start:${subPrefix}`,
      end: `# guard-ai:end:${subPrefix}`,
    };
  }
  return {
    start: "# guard-ai:start",
    end: "# guard-ai:end",
  };
}

function getCustomHooksPath(gitRoot) {
  const res = spawnSync("git", ["config", "--get", "core.hooksPath"], {
    cwd: gitRoot,
    encoding: "utf8",
  });
  if (res.status !== 0) return null;
  const val = (res.stdout ?? "").trim();
  return val || null;
}

function expandLeadingTilde(filePath) {
  if (filePath === "~") return os.homedir();
  if (filePath.startsWith("~/") || filePath.startsWith("~\\")) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

function resolvePrePushTarget(gitRoot) {
  const customHooksPath = getCustomHooksPath(gitRoot);
  if (customHooksPath) {
    const expanded = expandLeadingTilde(customHooksPath);
    const absHooksPath = path.isAbsolute(expanded)
      ? expanded
      : path.resolve(gitRoot, expanded);
    const norm = customHooksPath.replace(/\\/g, "/").replace(/\/+$/, "");
    // Vite+ sets core.hooksPath to `<hooks-dir>/_` (default `.vite-hooks/_`) and runs `<hooks-dir>/<hook>`.
    if (norm === ".vite-hooks/_" || norm.endsWith("/.vite-hooks/_")) {
      const hooksDir = path.dirname(absHooksPath);
      return {
        hookPath: path.join(hooksDir, "pre-push"),
        customHooksPath,
        isVitePlus: true,
        isExternal: false,
      };
    }
    return {
      hookPath: path.join(absHooksPath, "pre-push"),
      customHooksPath,
      isVitePlus: false,
      isExternal: true,
    };
  }
  const res = spawnSync("git", ["rev-parse", "--git-path", "hooks/pre-push"], {
    cwd: gitRoot,
    encoding: "utf8",
  });
  const raw = res.status === 0 ? (res.stdout ?? "").trim() : "";
  const hookPath = raw
    ? (path.isAbsolute(raw) ? raw : path.resolve(gitRoot, raw))
    : path.join(gitRoot, ".git", "hooks", "pre-push");
  return {
    hookPath,
    customHooksPath: null,
    isVitePlus: false,
    isExternal: false,
  };
}

function shQuote(str) {
  return `'${String(str).replace(/'/g, "'\\''")}'`;
}

function existingHookReadsStdin(text) {
  return /(^|[;&|\s])read(\s|$)/m.test(String(text ?? ""));
}

export function renderPrePushBlock({
  subPrefix = "",
  typecheck = false,
  skip = ["evidence"],
  base = "",
  ignoreEmptyStdin = false,
} = {}) {
  const { start, end } = hookMarkers(subPrefix);
  const skipList = Array.isArray(skip)
    ? skip.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
    : [];
  const checkFlags = ["--committed"];
  if (typecheck) checkFlags.push("--typecheck");
  if (skipList.length) checkFlags.push("--skip", skipList.join(","));

  const lines = [
    start,
    "( # guard-ai pre-push gate (bypass once with: git push --no-verify)",
    '  ZERO40="0000000000000000000000000000000000000000"',
    '  ZERO64="0000000000000000000000000000000000000000000000000000000000000000"',
    '  GAI_HAS_PUSH=0',
    '  GAI_BASE=""',
  ];

  if (ignoreEmptyStdin) {
    lines.push("  # Preceding hook may already have consumed stdin; always run committed check.");
  } else {
    lines.push(
      '  while read -r _local_ref local_sha _remote_ref remote_sha; do',
      '    [ -z "$local_sha" ] && continue',
      '    case "$local_sha" in',
      '      "$ZERO40"|"$ZERO64") continue ;;',
      '    esac',
      '    GAI_HAS_PUSH=1',
      '    case "$remote_sha" in',
      '      ""|"$ZERO40"|"$ZERO64") ;;',
      '      *)',
      '        if git cat-file -e "$remote_sha^{commit}" 2>/dev/null; then',
      '          GAI_BASE="$remote_sha"',
      '        fi',
      '        ;;',
      '    esac',
      '  done',
      '  if [ "$GAI_HAS_PUSH" -eq 0 ] && [ ! -t 0 ]; then',
      '    exit 0',
      '  fi',
    );
  }

  if (base) {
    lines.push(`  [ -z "$GAI_BASE" ] && GAI_BASE=${shQuote(base)}`);
  } else {
    lines.push('  if [ -z "$GAI_BASE" ]; then');
    lines.push('    if git rev-parse --verify --quiet origin/main >/dev/null 2>&1; then');
    lines.push('      GAI_BASE="origin/main"');
    lines.push('    elif git rev-parse --verify --quiet origin/master >/dev/null 2>&1; then');
    lines.push('      GAI_BASE="origin/master"');
    lines.push('    fi');
    lines.push('  fi');
  }

  lines.push('  GAI_REPO_ROOT="$(git rev-parse --show-toplevel)"');
  if (subPrefix) {
    lines.push(`  cd "$GAI_REPO_ROOT/${subPrefix}" || exit 1`);
  } else {
    lines.push('  cd "$GAI_REPO_ROOT" || exit 1');
  }
  lines.push('  if [ -x "./node_modules/.bin/gai" ]; then');
  lines.push('    GAI_BIN="./node_modules/.bin/gai"');
  lines.push('  elif [ -x "$GAI_REPO_ROOT/node_modules/.bin/gai" ]; then');
  lines.push('    GAI_BIN="$GAI_REPO_ROOT/node_modules/.bin/gai"');
  lines.push('  elif command -v gai >/dev/null 2>&1; then');
  lines.push('    GAI_BIN="gai"');
  lines.push('  else');
  lines.push('    echo "guard-ai: local ./node_modules/.bin/gai or global gai not found (bypass once with git push --no-verify)." >&2');
  lines.push('    exit 1');
  lines.push('  fi');
  const flagStr = checkFlags.join(" ");
  lines.push('  if [ -n "$GAI_BASE" ]; then');
  lines.push(`    "$GAI_BIN" check ${flagStr} --base "$GAI_BASE"`);
  lines.push('  else');
  lines.push(`    "$GAI_BIN" check ${flagStr}`);
  lines.push('  fi');
  lines.push(")");
  lines.push(end);
  return lines.join("\n");
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function managedBlockRegex(markers, flags = "m") {
  return new RegExp(
    `^${escapeRegExp(markers.start)}\\r?\\n[\\s\\S]*?^${escapeRegExp(markers.end)}(?=\\r?\\n|$)`,
    flags,
  );
}

function hasManagedBlock(text, markers) {
  return managedBlockRegex(markers, "m").test(text);
}

function replaceManagedBlock(text, markers, block) {
  return text.replace(managedBlockRegex(markers, "m"), () => block);
}

function removeManagedBlock(text, markers) {
  const re = new RegExp(
    `\\r?\\n?^${escapeRegExp(markers.start)}\\r?\\n[\\s\\S]*?^${escapeRegExp(markers.end)}\\r?\\n?`,
    "gm",
  );
  return text.replace(re, "\n");
}

function chmodBestEffort(hookPath) {
  try {
    fs.chmodSync(hookPath, 0o755);
  } catch {
    // Best-effort on Windows
  }
}

export function getPrePushHookStatus(root) {
  const gitRoot = findGitRoot(root);
  if (!gitRoot) {
    return {
      ok: false,
      installed: false,
      status: "not-git-repo",
      hookPath: null,
      customHooksPath: null,
      isVitePlus: false,
      subPrefix: "",
    };
  }
  const subPrefix = getSubprojectPrefix(root);
  const { hookPath, customHooksPath, isVitePlus, isExternal } = resolvePrePushTarget(gitRoot);
  const markers = hookMarkers(subPrefix);
  const installed = exists(hookPath) && hasManagedBlock(fs.readFileSync(hookPath, "utf8"), markers);
  return {
    ok: true,
    installed,
    status: installed ? "installed" : isExternal ? "custom-hooks-path" : "not-installed",
    hookPath,
    customHooksPath,
    isVitePlus,
    subPrefix,
  };
}

export function installPrePushHook(root, options = {}) {
  const gitRoot = findGitRoot(root);
  if (!gitRoot) {
    return {
      ok: false,
      status: "not-git-repo",
      hookPath: null,
      text: "FAIL  hook install — not a git repository",
    };
  }
  const subPrefix = getSubprojectPrefix(root);
  const { hookPath, customHooksPath, isVitePlus, isExternal } = resolvePrePushTarget(gitRoot);
  const markers = hookMarkers(subPrefix);
  const baseBlock = renderPrePushBlock({
    subPrefix,
    typecheck: Boolean(options?.typecheck),
    skip: options?.skip ?? ["evidence"],
    base: options?.base ?? "",
  });

  if (isExternal && !options?.force) {
    return {
      ok: true,
      status: "skipped-custom-hooks-path",
      hookPath,
      customHooksPath,
      isVitePlus: false,
      snippet: baseBlock,
      text: [
        `WARN  hook install — core.hooksPath is set to '${customHooksPath}' (external hook manager detected).`,
        "      Skipped writing automatically. Add this block to your pre-push hook (or re-run with --force):",
        baseBlock,
      ].join("\n"),
    };
  }

  const label = isVitePlus ? "hook pre-push (vite+)" : "hook pre-push";
  fs.mkdirSync(path.dirname(hookPath), { recursive: true });
  if (exists(hookPath)) {
    const current = fs.readFileSync(hookPath, "utf8");
    const outsideText = hasManagedBlock(current, markers) ? removeManagedBlock(current, markers) : current;
    const readsStdin = existingHookReadsStdin(outsideText);
    const block = readsStdin
      ? renderPrePushBlock({
          subPrefix,
          typecheck: Boolean(options?.typecheck),
          skip: options?.skip ?? ["evidence"],
          base: options?.base ?? "",
          ignoreEmptyStdin: true,
        })
      : baseBlock;
    if (hasManagedBlock(current, markers)) {
      const next = replaceManagedBlock(current, markers, block);
      if (next === current) {
        return {
          ok: true,
          status: "unchanged",
          hookPath,
          isVitePlus,
          text: `PASS  ${label} — already installed (${hookPath})`,
        };
      }
      fs.writeFileSync(hookPath, next);
      chmodBestEffort(hookPath);
      return {
        ok: true,
        status: "updated",
        hookPath,
        isVitePlus,
        text: `PASS  ${label} — updated (${hookPath})`,
      };
    }
    const sep = current.endsWith("\n") ? "\n" : "\n\n";
    fs.writeFileSync(hookPath, current + sep + block + "\n");
    chmodBestEffort(hookPath);
    const stdinNote = readsStdin
      ? "\nWARN  existing pre-push hook appears to read stdin; guard-ai block will always run committed checks instead of skipping on EOF."
      : "";
    return {
      ok: true,
      status: "appended",
      hookPath,
      isVitePlus,
      text: `PASS  ${label} — appended guard-ai block to existing hook (${hookPath})${stdinNote}`,
    };
  }

  const content = `#!/bin/sh\nset -e\n\n${baseBlock}\n`;
  fs.writeFileSync(hookPath, content, { mode: 0o755 });
  chmodBestEffort(hookPath);
  return {
    ok: true,
    status: "created",
    hookPath,
    isVitePlus,
    text: `PASS  ${label} — installed (${hookPath})`,
  };
}

export function uninstallPrePushHook(root) {
  const gitRoot = findGitRoot(root);
  if (!gitRoot) {
    return {
      ok: false,
      status: "not-git-repo",
      hookPath: null,
      text: "FAIL  hook uninstall — not a git repository",
    };
  }
  const subPrefix = getSubprojectPrefix(root);
  const { hookPath, isVitePlus } = resolvePrePushTarget(gitRoot);
  const label = isVitePlus ? "hook pre-push (vite+)" : "hook pre-push";
  const markers = hookMarkers(subPrefix);
  if (!exists(hookPath)) {
    return {
      ok: true,
      status: "absent",
      hookPath,
      isVitePlus,
      text: `PASS  ${label} — not installed`,
    };
  }
  const current = fs.readFileSync(hookPath, "utf8");
  if (!hasManagedBlock(current, markers)) {
    return {
      ok: true,
      status: "absent",
      hookPath,
      isVitePlus,
      text: `PASS  ${label} — no guard-ai block found in ${hookPath}`,
    };
  }
  const remaining = removeManagedBlock(current, markers);
  const stripped = remaining
    .replace(/^#![^\r\n]*\r?\n?/, "")
    .replace(/^\s*set\s+-[a-z]+\s*$/gm, "")
    .trim();
  if (!stripped) {
    fs.rmSync(hookPath, { force: true });
    return {
      ok: true,
      status: "removed",
      hookPath,
      isVitePlus,
      text: `PASS  ${label} — removed (${hookPath})`,
    };
  }
  fs.writeFileSync(hookPath, remaining.replace(/\n{3,}/g, "\n\n").trimEnd() + "\n");
  return {
    ok: true,
    status: "stripped",
    hookPath,
    isVitePlus,
    text: `PASS  ${label} — removed guard-ai block, kept existing hook (${hookPath})`,
  };
}
