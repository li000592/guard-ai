import path from "node:path";
import * as p from "@clack/prompts";
import { detect, detectGitRemoteHost, detectMultiProduct } from "./detect.mjs";
import { readConfigSync } from "./config.mjs";
import { buildPlan, detectExistingTools, parseTools } from "./init.mjs";

const UI_PRESETS = new Set(["react", "electron", "tauri", "web"]);
const CPP_PRESETS = new Set(["cpp", "drogon", "openwrt"]);

export function inferPresetsFromDetection(info) {
  const presets = [];
  if (info.capabilities?.js) {
    if (info.stack.kind === "electron") presets.push("electron");
    else if (info.stack.kind === "tauri") presets.push("tauri");
    else presets.push("web");
    if (info.stack.react && !presets.includes("react")) presets.push("react");
  }
  if (info.capabilities?.cpp) {
    if (info.stack.drogon || info.stack.kind === "drogon") presets.push("drogon");
    else presets.push("cpp");
  }
  if (!presets.length) {
    presets.push(info.stack.kind || "web");
  }
  return presets;
}

function normalizePresetSelection(value) {
  if (!value) return [];
  const raw = Array.isArray(value) ? value : String(value).split(",");
  return [...new Set(raw.map((v) => String(v).trim().toLowerCase()).filter(Boolean))];
}

function derivePrimaryStack(presets, fallback) {
  if (presets.includes("electron")) return "electron";
  if (presets.includes("tauri")) return "tauri";
  if (presets.includes("web")) return "web";
  if (presets.includes("react")) return "web";
  if (presets.includes("drogon")) return "drogon";
  if (presets.includes("cpp") || presets.includes("openwrt")) return "drogon";
  return fallback;
}

export function describeDetections(root, info, detectedTools) {
  const facts = [];
  const stackLabel =
    info.stack.kind === "electron"
      ? "Electron"
      : info.stack.kind === "tauri"
        ? "Tauri v2"
        : info.stack.kind === "drogon"
          ? "Drogon C++"
          : "Web UI";
  const presets = inferPresetsFromDetection(info);
  const presetSuffix = presets.length > 1 ? ` [${presets.join(", ")}]` : "";
  facts.push({
    label: "Stack",
    value: `${stackLabel}${presetSuffix}`,
    source: info.capabilities.js ? "package.json" : "CMakeLists.txt",
  });
  if (info.stack.kind === "electron" && info.dirs) {
    facts.push({
      label: "Layout",
      value: `main=${(info.dirs.main ?? []).join(",")} renderer=${(info.dirs.renderer ?? []).join(",")}`,
      source: "folder / vite.config",
    });
  }
  if (info.linter?.kind && info.linter.kind !== "none") {
    facts.push({
      label: "Linter",
      value: info.linter.kind,
      source: info.linter.file ?? "package.json",
    });
  }
  const remoteHost = detectGitRemoteHost(root);
  if (remoteHost) {
    facts.push({
      label: "CI / Git",
      value: remoteHost === "github" ? "GitHub" : remoteHost,
      source: "git remote",
    });
  }
  facts.push({
    label: "AI tools",
    value: detectedTools.length ? detectedTools.join(", ") : "antigravity (default)",
    source: detectedTools.length ? "repo folders" : "default",
  });
  return facts;
}

export function buildWizardDefaults(root, prefill = {}) {
  const prefillPresets = normalizePresetSelection(prefill.presets ?? prefill.stack);
  const stackOverride = prefillPresets.length ? derivePrimaryStack(prefillPresets, null) : null;
  const info = detect(root, stackOverride);
  const presets = prefillPresets.length ? prefillPresets : inferPresetsFromDetection(info);
  const stack = derivePrimaryStack(presets, info.stack.kind);
  const detectedTools = detectExistingTools(root);
  const tools = prefill.tools
    ? parseTools(prefill.tools)
    : (detectedTools.length ? detectedTools : ["antigravity"]);
  const hasJs = presets.some((preset) => UI_PRESETS.has(preset));
  const hasCpp = presets.some((preset) => CPP_PRESETS.has(preset));
  const isPureCpp = hasCpp && !hasJs;
  const existingLevel = readConfigSync(root).config.lint?.level;
  const level =
    prefill.level === "essential" || prefill.level === "recommended" || prefill.level === "strict"
      ? prefill.level
      : existingLevel === "essential" || existingLevel === "recommended" || existingLevel === "strict"
        ? existingLevel
        : prefill.strictReact
          ? "strict"
          : "recommended";
  const strictReact = prefill.strictReact !== undefined ? Boolean(prefill.strictReact) : level === "strict";
  const multiProduct =
    prefill.multiProduct !== undefined ? Boolean(prefill.multiProduct) : detectMultiProduct(root);
  const burnIn = prefill.burnIn !== undefined ? Boolean(prefill.burnIn) : true;
  const existingLocal = readConfigSync(root).config.local;
  const local = prefill.local !== undefined ? Boolean(prefill.local) : Boolean(existingLocal);
  const compactAgents = prefill.compactAgents;
  const force = Boolean(prefill.force);
  const detections = describeDetections(root, info, detectedTools);
  return {
    info,
    stack,
    presets,
    tools,
    isPureCpp,
    level,
    strictReact,
    multiProduct,
    burnIn,
    local,
    compactAgents,
    force,
    detections,
  };
}

export async function runInitWizard(initialDir = ".", version = "0.1.0", prefill = {}) {
  const root = path.resolve(initialDir);
  p.intro(`🛡️  gai v${version} · guard-ai`);

  const defaults = buildWizardDefaults(root, prefill);
  const factLines = defaults.detections
    .map((f) => `  ${f.label.padEnd(10)} ${f.value}  (${f.source})`)
    .join("\n");
  p.note(factLines, `Detected in ${root}`);

  const detectedSet = new Set(inferPresetsFromDetection(defaults.info));
  const selectedPresets = await p.multiselect({
    message: "Composable stacks / presets (space to toggle, enter to confirm)",
    initialValues: defaults.presets,
    required: true,
    options: [
      { value: "react", label: "React", hint: detectedSet.has("react") ? "detected · UI hooks & effect rules" : "UI hooks & effect rules" },
      { value: "web", label: "Web (Vite / SPA)", hint: detectedSet.has("web") ? "detected" : "UI layer boundaries" },
      { value: "tauri", label: "Tauri v2", hint: detectedSet.has("tauri") ? "detected" : "desktop shell + Web UI" },
      { value: "electron", label: "Electron", hint: detectedSet.has("electron") ? "detected" : "main / preload / renderer boundaries" },
      { value: "cpp", label: "C++20/23", hint: detectedSet.has("cpp") ? "detected" : "base C++ rules & clang-tidy" },
      { value: "drogon", label: "Drogon C++", hint: detectedSet.has("drogon") ? "detected" : "C++ web server checks" },
      { value: "openwrt", label: "OpenWrt", hint: detectedSet.has("openwrt") ? "detected" : "OpenWrt C/C++ safety checks" },
    ],
  });
  if (p.isCancel(selectedPresets)) {
    p.cancel("Setup cancelled.");
    return { cancelled: true };
  }

  const stack = derivePrimaryStack(selectedPresets, defaults.stack);
  const hasJs = selectedPresets.some((preset) => UI_PRESETS.has(preset));
  const hasCpp = selectedPresets.some((preset) => CPP_PRESETS.has(preset));
  const isPureCpp = hasCpp && !hasJs;
  let level = defaults.level;
  let strictReact = defaults.strictReact;
  let multiProduct = prefill.multiProduct;

  if (hasCpp && isPureCpp) {
    const mp = await p.confirm({
      message: "Enable C++ multi-product hardware isolation rules?",
      initialValue: defaults.multiProduct,
    });
    if (p.isCancel(mp)) {
      p.cancel("Setup cancelled.");
      return { cancelled: true };
    }
    multiProduct = mp;
  } else {
    const lvl = await p.select({
      message: "Strictness level",
      initialValue: defaults.level,
      options: [
        { value: "recommended", label: "Recommended", hint: "boundaries, no-empty, no-exec, no-eval (default)" },
        { value: "essential", label: "Essential", hint: "minimal: eval, implied-eval, no bare suppressions" },
        { value: "strict", label: "Strict", hint: "full banlist + comments + ban useEffect" },
      ],
    });
    if (p.isCancel(lvl)) {
      p.cancel("Setup cancelled.");
      return { cancelled: true };
    }
    level = lvl;
    strictReact = prefill.strictReact !== undefined ? Boolean(prefill.strictReact) : level === "strict";
  }

  const toolsSelected = await p.multiselect({
    message: "Which AI tools do you use? (space to toggle, enter to confirm)",
    initialValues: defaults.tools,
    required: true,
    options: [
      { value: "antigravity", label: "Antigravity", hint: "AGENTS.md + .agents/skills" },
      { value: "cursor", label: "Cursor", hint: ".cursor/rules + skills" },
      { value: "claude", label: "Claude Code", hint: "CLAUDE.md + commands" },
      { value: "copilot", label: "GitHub Copilot", hint: ".github/skills or .agents/skills" },
    ],
  });
  if (p.isCancel(toolsSelected)) {
    p.cancel("Setup cancelled.");
    return { cancelled: true };
  }

  const localChoice = await p.confirm({
    message: "Keep guard-ai local only? (Exclude generated files via .git/info/exclude; leave package.json, .gitignore, CI & tracked files untouched)",
    initialValue: defaults.local,
  });
  if (p.isCancel(localChoice)) {
    p.cancel("Setup cancelled.");
    return { cancelled: true };
  }
  const local = localChoice;

  const burnIn = defaults.burnIn;
  const preview = buildPlan(root, {
    stack,
    presets: selectedPresets,
    tools: toolsSelected,
    strictReact,
    multiProduct,
    compactAgents: defaults.compactAgents,
    burnIn,
    local,
    force: defaults.force,
    ci: prefill.ci,
    agent: prefill.agent,
    verify: prefill.verify,
    level,
  });
  const toCreate = preview.plans.filter((x) => x.action === "create").length;
  const toEdit = preview.plans.filter((x) => x.action === "merge" || x.action === "overwrite").length;

  const ok = await p.confirm({
    message: `Apply plan? Will create ${toCreate} file(s) and update ${toEdit} file(s) (local-only burn-in logging to .guardrails/log.jsonl ${burnIn ? "on" : "off"}; no remote upload; pass --no-burn-in to disable).`,
    initialValue: true,
  });
  if (p.isCancel(ok) || !ok) {
    p.cancel("Setup cancelled.");
    return { cancelled: true };
  }

  return {
    cancelled: false,
    root,
    stack,
    presets: selectedPresets,
    level,
    tools: toolsSelected.join(","),
    strictReact,
    multiProduct,
    compactAgents: defaults.compactAgents,
    force: defaults.force,
    burnIn,
    local,
  };
}
