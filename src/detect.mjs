import fs from "node:fs";
import path from "node:path";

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

function dirHasMatch(dir, fileRe, skipDir = () => false) {
  if (!exists(dir) || !fs.statSync(dir).isDirectory()) return false;
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      if (ent.name === "node_modules" || ent.name.startsWith(".")) continue;
      const p = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (!skipDir(ent.name)) stack.push(p);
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
    name === "vendor" ||
    name === "src-tauri" ||
    name.startsWith("cmake-build-")
  );
}

function hasCppSources(root) {
  return dirHasMatch(root, /\.(?:c|cc|cpp|cxx|h|hh|hpp|hxx)$/i, isSkippedScanDir);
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

const ELECTRON_CANDIDATES = {
  main: ["src/main", "electron/main", "app/main", "src/electron/main", "electron"],
  preload: ["src/preload", "electron/preload", "app/preload", "src/electron/preload"],
  renderer: ["src/renderer", "electron/renderer", "app/renderer", "src/electron/renderer"],
};

const ELECTRON_FILE_CANDIDATES = {
  main: ["electron/main.ts", "electron/main.js", "electron/main.mjs", "electron/index.ts", "electron/index.js"],
  preload: ["electron/preload.ts", "electron/preload.js", "electron/preload.mjs", "src/preload.ts", "src/preload.js"],
  renderer: ["src/renderer.ts", "src/renderer.tsx", "src/renderer.js"],
};

export function detectElectronDirs(root) {
  const found = { main: [], preload: [], renderer: [] };
  for (const role of Object.keys(ELECTRON_CANDIDATES)) {
    for (const rel of ELECTRON_CANDIDATES[role]) {
      if (rel === "electron" && role === "main") continue;
      if (dirHasCode(path.join(root, rel))) found[role].push(rel);
    }
    for (const rel of ELECTRON_FILE_CANDIDATES[role]) {
      if (exists(path.join(root, rel))) found[role].push(rel);
    }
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

export function detectUiDirs(root, stackKind) {
  if (stackKind === "electron") return detectElectronDirs(root);
  const srcDir = dirHasCode(path.join(root, "src")) ? ["src"] : dirHasCode(path.join(root, "app")) ? ["app"] : ["src"];
  return { main: [], preload: [], renderer: srcDir, assumed: [] };
}

const DROGON_MANIFEST_NAMES = ["CMakeLists.txt", "vcpkg.json", "conanfile.txt", "conanfile.py"];

function hasDrogonManifest(root) {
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
      queue.push({ dir: path.join(dir, ent.name), depth: depth + 1 });
    }
  }
  return false;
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
  let kind = "web";
  if (overrideStack) {
    if (!["tauri", "web", "electron", "drogon"].includes(overrideStack)) {
      throw new Error(`Invalid --stack '${overrideStack}'. Expected: tauri | web | electron | drogon.`);
    }
    kind = overrideStack;
  } else if (hasTauri) {
    kind = "tauri";
  } else if (hasElectron) {
    kind = "electron";
  } else if (hasDrogon) {
    kind = "drogon";
  }
  return {
    kind,
    tauri: hasTauri,
    electron: hasElectron,
    drogon: hasDrogon,
    react: Boolean(deps.react),
    typescript: Boolean(deps.typescript),
    vite: Boolean(deps.vite || deps["vite-plus"]),
  };
}

export function detect(root, overrideStack = null) {
  const pkg = readJson(path.join(root, "package.json")) ?? {};
  const stack = detectStack(root, pkg, overrideStack);
  return {
    root,
    packageManager: detectPackageManager(root, pkg),
    linter: detectLinter(root, pkg),
    dirs: detectUiDirs(root, stack.kind),
    stack,
    capabilities: detectCapabilities(root, pkg, stack),
    pkg,
  };
}
