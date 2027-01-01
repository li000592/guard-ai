import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadGitignoreDirNames } from "./rules-preset.mjs";

export function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

export function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

function firstExisting(root, names) {
  return names.find((n) => exists(path.join(root, n))) ?? null;
}

export function detectPackageManager(root, pkg) {
  const field = typeof pkg?.packageManager === "string" ? pkg.packageManager.split("@")[0] : null;
  if (field && ["pnpm", "yarn", "bun", "npm"].includes(field)) return field;
  if (exists(path.join(root, "pnpm-lock.yaml"))) return "pnpm";
  if (exists(path.join(root, "yarn.lock"))) return "yarn";
  if (exists(path.join(root, "bun.lock")) || exists(path.join(root, "bun.lockb"))) return "bun";
  if (exists(path.join(root, "package-lock.json"))) return "npm";
  return "npm";
}

export function detectLinter(root, pkg) {
  const flat = firstExisting(root, [
    "eslint.config.js",
    "eslint.config.mjs",
    "eslint.config.cjs",
    "eslint.config.ts",
    "eslint.config.mts",
    "eslint.config.cts",
  ]);
  const legacy = firstExisting(root, [
    ".eslintrc",
    ".eslintrc.js",
    ".eslintrc.cjs",
    ".eslintrc.json",
    ".eslintrc.yml",
    ".eslintrc.yaml",
  ]);
  const ox = firstExisting(root, [".oxlintrc.json", "oxlint.json", ".oxlintrc.jsonc"]);
  const biome = firstExisting(root, ["biome.json", "biome.jsonc"]);
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  const kinds = [];
  if (flat) kinds.push("eslint-flat");
  if (legacy) kinds.push("eslint-legacy");
  if (ox || deps.oxlint || deps["vite-plus"]) kinds.push("oxlint");
  if (biome || deps["@biomejs/biome"]) kinds.push("biome");
  if (!kinds.length && deps.eslint) kinds.push("eslint-flat");
  return { kinds, flat, legacy, oxlint: ox, biome, eslintInstalled: Boolean(deps.eslint) };
}

/**
 * @param {string} dir
 * @param {RegExp} fileRe
 * @param {(name: string, rel: string) => boolean} [skipDir]
 * @param {string} [root]
 */
function dirHasMatch(dir, fileRe, skipDir = () => false, root = dir) {
  if (!exists(dir) || !fs.statSync(dir).isDirectory()) return false;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.name === "node_modules" || ent.name.startsWith(".")) continue;
      const p = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        const rel = path.relative(root, p).split(path.sep).join("/");
        if (!skipDir(ent.name, rel)) stack.push(p);
        continue;
      }
      if (fileRe.test(ent.name)) return true;
    }
  }
  return false;
}

function dirHasCode(dir) {
  return dirHasMatch(dir, /\.[cm]?[jt]sx?$/);
}

function hasJsSources(root) {
  return ["src", "app", "frontend", "web", "ui", "client"].some((rel) => dirHasCode(path.join(root, rel)));
}

function isSkippedScanDir(name) {
  return (
    name === "build" ||
    name === "models" ||
    name === "views" ||
    name === "third_party" ||
    name === "node_modules" ||
    name === "target" ||
    name === "dist" ||
    name.startsWith("dist-") ||
    name === "vendor" ||
    name === "src-tauri" ||
    name === ".worktrees" ||
    name.startsWith("cmake-build-")
  );
}

function hasCppSources(root) {
  const { exactPaths, anyNames } = loadGitignoreDirNames(root);
  return dirHasMatch(
    root,
    /\.(?:c|cc|cpp|cxx|h|hh|hpp|hxx)$/i,
    (name, rel) => isSkippedScanDir(name) || anyNames.has(name) || exactPaths.has(rel),
    root,
  );
}

function childDirCount(dir) {
  if (!exists(dir) || !fs.statSync(dir).isDirectory()) return 0;
  return fs.readdirSync(dir, { withFileTypes: true }).filter((ent) => ent.isDirectory() && !ent.name.startsWith(".")).length;
}

export function detectMultiProduct(root, dirs = {}) {
  const candidates = [
    ...(Array.isArray(dirs.platforms) ? dirs.platforms : []),
    "platforms",
    "src/platforms",
  ];
  return [...new Set(candidates)].some((rel) => childDirCount(path.join(root, rel)) >= 2);
}

export function detectCapabilities(root, pkg, stack) {
  const js =
    stack.kind !== "drogon" ||
    Boolean(stack.react || stack.vite || stack.typescript) ||
    hasJsSources(root) ||
    exists(path.join(root, "eslint.config.guardrails.mjs"));
  const cpp = Boolean(stack.drogon || stack.kind === "drogon" || hasCppSources(root));
  return { js, cpp };
}

export function resolveCapabilities(info, cfg = {}) {
  if (cfg?.kind === "ui") return { js: true, cpp: false };
  if (cfg?.kind === "cpp") return { js: false, cpp: true };
  if (cfg?.kind === "fullstack") return { js: true, cpp: true };
  return info.capabilities ?? { js: info.stack.kind !== "drogon", cpp: info.stack.kind === "drogon" };
}

export function resolveKind(caps, cfg = {}) {
  if (cfg?.kind === "ui" || cfg?.kind === "cpp" || cfg?.kind === "fullstack") {
    return cfg.kind;
  }
  if (caps?.js && caps?.cpp) return "fullstack";
  if (!caps?.js && caps?.cpp) return "cpp";
  return "ui";
}

/** @returns {any} */
export function mergeUiDirs(detectedDirs = {}, cfg = {}) {
  const merged = { ...detectedDirs };
  if (cfg?.dirs && typeof cfg.dirs === "object") {
    Object.assign(merged, cfg.dirs);
  }
  if (cfg?.electronLayout && typeof cfg.electronLayout === "object") {
    for (const key of ["main", "preload", "renderer"]) {
      if (Array.isArray(cfg.electronLayout[key]) && cfg.electronLayout[key].length) {
        merged[key] = cfg.electronLayout[key];
      }
    }
    if (typeof cfg.electronLayout.forbidTypeImports === "boolean") {
      /** @type {any} */ (merged).forbidTypeImports = cfg.electronLayout.forbidTypeImports;
    }
  }
  return merged;
}

const VITE_CONFIG_FILES = [
  "vite.config.ts",
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.cjs",
  "vite.config.mts",
];

const ELECTRON_VITE_CONFIG_FILES = [
  "electron.vite.config.ts",
  "electron.vite.config.js",
  "electron.vite.config.mjs",
  "electron.vite.config.cjs",
  "electron.vite.config.mts",
];

export function detectViteDevPort(root) {
  for (const rel of VITE_CONFIG_FILES) {
    const abs = path.join(root, rel);
    if (!exists(abs)) continue;
    let text = "";
    try {
      text = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const serverIdx = text.search(/\bserver\s*:\s*\{/);
    if (serverIdx < 0) continue;
    const slice = text.slice(serverIdx, serverIdx + 600);
    const portFallback = slice.match(/\bport\s*:\s*(?:Number\s*\([^)]*\)\s*\|\|\s*|process\.env\.[A-Z0-9_]+\s*\|\|\s*)?(\d{2,5})\b/);
    if (portFallback) {
      const port = Number(portFallback[1]);
      if (port >= 1 && port <= 65535) return port;
    }
  }
  return null;
}

export function detectViteDevUrl(root) {
  const port = detectViteDevPort(root);
  return port ? `http://127.0.0.1:${port}` : null;
}

const ELECTRON_CANDIDATES = {
  main: ["src/main", "electron/main", "app/main", "src/electron/main", "src/electron", "electron"],
  preload: ["src/preload", "electron/preload", "app/preload", "src/electron/preload"],
  renderer: ["src/renderer", "electron/renderer", "app/renderer", "src/electron/renderer"],
};

const ELECTRON_FILE_CANDIDATES = {
  main: ["electron/main.ts", "electron/main.js", "electron/main.mjs", "electron/index.ts", "electron/index.js"],
  preload: [
    "electron/preload.ts",
    "electron/preload.js",
    "electron/preload.mjs",
    "src/electron/preload.ts",
    "src/electron/preload.js",
    "src/electron/preload.mjs",
    "src/electron/preload.cjs",
    "src/preload.ts",
    "src/preload.js",
  ],
  renderer: ["src/renderer.ts", "src/renderer.tsx", "src/renderer.js"],
};

function addUnique(list, item) {
  const norm = String(item ?? "").replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (norm && !list.includes(norm)) list.push(norm);
}

function parseElectronEntriesFromConfigs(root, pkg, found) {
  for (const rel of [...VITE_CONFIG_FILES, ...ELECTRON_VITE_CONFIG_FILES]) {
    const abs = path.join(root, rel);
    if (!exists(abs)) continue;
    let text = "";
    try {
      text = fs.readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    for (const m of text.matchAll(/\bentry\s*:\s*["']([^"']+\.[cm]?[jt]s)["']/g)) {
      const entry = m[1].replace(/^\.\//, "");
      if (!exists(path.join(root, entry))) continue;
      if (/preload/i.test(path.basename(entry))) {
        addUnique(found.preload, entry);
      } else {
        const dir = path.posix.dirname(entry);
        if (dir && dir !== ".") addUnique(found.main, dir);
      }
    }
    for (const m of text.matchAll(/\binput\s*:\s*["']([^"']*preload[^"']*\.[cm]?[jt]s)["']/gi)) {
      const entry = m[1].replace(/^\.\//, "");
      if (exists(path.join(root, entry))) addUnique(found.preload, entry);
    }
  }

  if (typeof pkg?.main === "string" && /dist[-_]?electron/i.test(pkg.main)) {
    for (const candidate of ["src/electron/main.ts", "src/electron/main.js", "src/electron/main.mjs", "electron/main.ts", "electron/main.js"]) {
      if (exists(path.join(root, candidate))) {
        addUnique(found.main, path.posix.dirname(candidate));
        break;
      }
    }
  }
}

export function detectElectronDirs(root, pkg = null) {
  const found = { main: [], preload: [], renderer: [] };
  const resolvedPkg = pkg ?? readJson(path.join(root, "package.json")) ?? {};
  parseElectronEntriesFromConfigs(root, resolvedPkg, found);

  for (const role of Object.keys(ELECTRON_CANDIDATES)) {
    for (const rel of ELECTRON_CANDIDATES[role]) {
      if (rel === "electron" && role === "main") continue;
      if (dirHasCode(path.join(root, rel))) addUnique(found[role], rel);
    }
    for (const rel of ELECTRON_FILE_CANDIDATES[role]) {
      if (exists(path.join(root, rel))) addUnique(found[role], rel);
    }
  }

  if (!found.renderer.length && found.main.includes("src/electron") && dirHasCode(path.join(root, "src"))) {
    addUnique(found.renderer, "src");
  }

  const assumed = [];
  for (const role of ["main", "preload", "renderer"]) {
    if (!found[role].length) {
      found[role].push("src/" + role);
      assumed.push(role);
    }
  }
  return { ...found, assumed };
}

export function detectUiDirs(root, stackKind, pkg = null) {
  if (stackKind === "electron") return detectElectronDirs(root, pkg);
  const srcDir = dirHasCode(path.join(root, "src")) ? ["src"] : dirHasCode(path.join(root, "app")) ? ["app"] : ["src"];
  return { main: [], preload: [], renderer: srcDir, assumed: [] };
}

const DROGON_MANIFEST_NAMES = ["CMakeLists.txt", "vcpkg.json", "conanfile.txt", "conanfile.py"];

function hasDrogonManifest(root) {
  const { exactPaths, anyNames } = loadGitignoreDirNames(root);
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift();
    for (const rel of DROGON_MANIFEST_NAMES) {
      const abs = path.join(dir, rel);
      if (!exists(abs)) continue;
      try {
        const text = fs.readFileSync(abs, "utf8");
        if (/\bdrogon\b/i.test(text)) return true;
      } catch {
        continue;
      }
    }
    if (depth >= 2) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith(".") || isSkippedScanDir(ent.name)) continue;
      const rel = path.relative(root, path.join(dir, ent.name)).split(path.sep).join("/");
      if (anyNames.has(ent.name) || exactPaths.has(rel)) continue;
      queue.push({ dir: path.join(dir, ent.name), depth: depth + 1 });
    }
  }
  return false;
}

const VALID_STACK_PRESETS = new Set([
  "react",
  "electron",
  "tauri",
  "web",
  "cpp",
  "drogon",
  "openwrt",
  "ui",
  "fullstack",
]);

export function parseStackPresets(overrideStack) {
  if (!overrideStack) return [];
  const raw = Array.isArray(overrideStack) ? overrideStack : String(overrideStack).split(",");
  const tokens = [...new Set(raw.map((v) => String(v).trim().toLowerCase()).filter(Boolean))];
  for (const token of tokens) {
    if (!VALID_STACK_PRESETS.has(token)) {
      throw new Error(
        `Invalid --stack '${overrideStack}'. Expected preset(s): react | electron | tauri | web | cpp | drogon | openwrt (or legacy ui | fullstack).`,
      );
    }
  }
  return tokens;
}

function primaryStackFromPresets(presets) {
  if (presets.includes("electron")) return "electron";
  if (presets.includes("tauri")) return "tauri";
  if (presets.includes("web") || presets.includes("react") || presets.includes("ui") || presets.includes("fullstack")) {
    return "web";
  }
  if (presets.includes("drogon") || presets.includes("cpp") || presets.includes("openwrt")) {
    return "drogon";
  }
  return "web";
}

export function detectStack(root, pkg, overrideStack = null) {
  const deps = {
    ...(pkg?.dependencies ?? {}),
    ...(pkg?.devDependencies ?? {}),
    ...(pkg?.peerDependencies ?? {}),
  };
  const hasTauri = Boolean(
    exists(path.join(root, "src-tauri", "tauri.conf.json")) ||
      deps["@tauri-apps/api"] ||
      deps["@tauri-apps/cli"],
  );
  const hasElectron = Boolean(
    deps.electron || deps["electron-vite"] || deps["@electron-forge/cli"] || deps["electron-builder"],
  );
  const hasDrogon = hasDrogonManifest(root);
  const overridePresets = parseStackPresets(overrideStack);
  let kind = "web";
  if (overridePresets.length) {
    kind = primaryStackFromPresets(overridePresets);
  } else if (hasTauri) {
    kind = "tauri";
  } else if (hasElectron) {
    kind = "electron";
  } else if (hasDrogon) {
    kind = "drogon";
  }
  return {
    kind,
    tauri: hasTauri || overridePresets.includes("tauri"),
    electron: hasElectron || overridePresets.includes("electron"),
    drogon: hasDrogon || overridePresets.includes("drogon"),
    openwrt: overridePresets.includes("openwrt"),
    react: Boolean(deps.react || overridePresets.includes("react")),
    typescript: Boolean(deps.typescript),
    vite: Boolean(deps.vite || deps["vite-plus"]),
  };
}

export function realPath(p) {
  try {
    return typeof fs.realpathSync.native === "function"
      ? fs.realpathSync.native(p)
      : fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

export function findGitRoot(root) {
  const res = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: root,
    encoding: "utf8",
  });
  if (res.status !== 0) return null;
  const top = (res.stdout ?? "").trim();
  return top ? realPath(top) : null;
}

export function detectGitRemoteHost(root) {
  const res = spawnSync("git", ["config", "--get", "remote.origin.url"], {
    cwd: root,
    encoding: "utf8",
  });
  if (res.status !== 0) return null;
  const url = (res.stdout ?? "").trim().toLowerCase();
  if (!url) return null;
  if (url.includes("github.com")) return "github";
  if (url.includes("bitbucket")) return "bitbucket";
  if (url.includes("gitlab")) return "gitlab";
  return "other";
}

export function detectExistingTools(root) {
  const start = realPath(root);
  const gitRoot = findGitRoot(start);
  const found = [];
  const add = (tool) => {
    if (!found.includes(tool)) found.push(tool);
  };
  let cur = start;
  while (true) {
    const hasCopilotInstructions =
      exists(path.join(cur, ".github", "copilot-instructions.md")) ||
      exists(path.join(cur, ".github", "instructions"));
    const hasCopilot =
      exists(path.join(cur, ".github", "prompts")) ||
      exists(path.join(cur, ".github", "skills")) ||
      hasCopilotInstructions;
    if (exists(path.join(cur, ".agents")) && !hasCopilotInstructions) add("antigravity");
    if (exists(path.join(cur, ".cursor"))) add("cursor");
    if (exists(path.join(cur, ".claude")) || exists(path.join(cur, "CLAUDE.md"))) add("claude");
    if (hasCopilot) add("copilot");
    if (!gitRoot || cur === gitRoot) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return found;
}

export function findNestedPackageJson(root, maxDepth = 3) {
  const { exactPaths, anyNames } = loadGitignoreDirNames(root);
  const queue = [{ dir: root, depth: 0 }];
  while (queue.length) {
    const { dir, depth } = queue.shift();
    if (depth >= maxDepth) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith(".") || isSkippedScanDir(ent.name)) continue;
      const child = path.join(dir, ent.name);
      const rel = path.relative(root, child).split(path.sep).join("/");
      if (anyNames.has(ent.name) || exactPaths.has(rel)) continue;
      if (exists(path.join(child, "package.json"))) return rel;
      queue.push({ dir: child, depth: depth + 1 });
    }
  }
  return null;
}

function normalizeRelSubdir(value) {
  if (typeof value !== "string") return null;
  const norm = value.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  return norm || null;
}

export function detect(root, overrideStack = null, configDirs = {}) {
  const explicitUiDir = normalizeRelSubdir(configDirs?.uiDir);
  const explicitCppDir = normalizeRelSubdir(configDirs?.cppDir);
  const rootPkgExists = exists(path.join(root, "package.json"));
  const nestedUiDir = !explicitUiDir && !rootPkgExists ? findNestedPackageJson(root, 3) : null;
  const uiDir = explicitUiDir ?? nestedUiDir ?? ".";
  const uiRoot = uiDir === "." ? root : path.join(root, uiDir);
  const pkg = readJson(path.join(uiRoot, "package.json")) ?? readJson(path.join(root, "package.json")) ?? {};
  const stack = detectStack(root, pkg, overrideStack);
  const cppRoot = explicitCppDir ? path.join(root, explicitCppDir) : root;
  const hasCpp = Boolean(
    stack.drogon ||
      stack.kind === "drogon" ||
      hasCppSources(cppRoot) ||
      (explicitCppDir && hasDrogonManifest(cppRoot)),
  );
  const hasJs =
    stack.kind !== "drogon" ||
    Boolean(explicitUiDir || nestedUiDir) ||
    Boolean(stack.react || stack.vite || stack.typescript) ||
    hasJsSources(uiRoot) ||
    hasJsSources(root) ||
    exists(path.join(root, "eslint.config.guardrails.mjs"));
  const uiDirs = detectUiDirs(uiRoot, stack.kind, pkg);
  if (uiDir !== ".") {
    const prefix = (rel) => {
      const clean = String(rel ?? "").replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
      if (!clean || clean === ".") return uiDir;
      return `${uiDir}/${clean}`;
    };
    uiDirs.main = (uiDirs.main ?? []).map(prefix);
    uiDirs.preload = (uiDirs.preload ?? []).map(prefix);
    uiDirs.renderer = (uiDirs.renderer ?? []).map(prefix);
  }
  return {
    root,
    uiDir,
    cppDir: explicitCppDir,
    packageManager: detectPackageManager(uiRoot, pkg),
    linter: detectLinter(uiRoot, pkg),
    dirs: uiDirs,
    devUrl: detectViteDevUrl(uiRoot),
    stack,
    capabilities: { js: hasJs, cpp: hasCpp },
    pkg,
  };
}
