import path from "node:path";
import * as p from "@clack/prompts";
import { detect, detectGitRemoteHost, detectMultiProduct } from "./detect.mjs";
import { readConfigSync } from "./config.mjs";
import { buildPlan, detectExistingTools, parseTools } from "./init.mjs";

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
  const kindSuffix = info.capabilities.js && info.capabilities.cpp ? " (fullstack)" : "";
  facts.push({
    label: "Stack",
    value: `${stackLabel}${kindSuffix}`,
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
  const info = detect(root, prefill.stack ?? null);
  const stack = prefill.stack ?? info.stack.kind;
  const detectedTools = detectExistingTools(root);
  const tools = prefill.tools
    ? parseTools(prefill.tools)
    : (detectedTools.length ? detectedTools : ["antigravity"]);
  const isPureCpp = stack === "drogon" && !info.capabilities.js;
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
  const compactAgents = prefill.compactAgents;
  const force = Boolean(prefill.force);
  const detections = describeDetections(root, info, detectedTools);
  return { info, stack, tools, isPureCpp, level, strictReact, multiProduct, burnIn, compactAgents, force, detections };
}

export async function runInitWizard(initialDir = ".", version = "0.1.0", prefill = {}) {
  const root = path.resolve(initialDir);
  p.intro(`🛡️  gai v${version} · guard-ai`);

  const defaults = buildWizardDefaults(root, prefill);
  const factLines = defaults.detections
    .map((f) => `  ${f.label.padEnd(10)} ${f.value}  (${f.source})`)
    .join("\n");
  p.note(factLines, `Detected in ${root}`);

  const stack = await p.select({
    message: "Project stack",
    initialValue: defaults.stack,
    options: [
      { value: "tauri", label: "Tauri v2 / Web UI", hint: defaults.info.stack.kind === "tauri" ? "detected" : undefined },
      { value: "web", label: "Web UI (React / Vite)", hint: defaults.info.stack.kind === "web" ? "detected" : undefined },
      { value: "electron", label: "Electron UI", hint: defaults.info.stack.kind === "electron" ? "detected" : undefined },
      { value: "drogon", label: "Drogon C++20/23 Web Server", hint: defaults.info.stack.kind === "drogon" ? "detected" : undefined },
    ],
  });
  if (p.isCancel(stack)) {
    p.cancel("Setup cancelled.");
    return { cancelled: true };
  }

  const isPureCpp = stack === "drogon" && !defaults.info.capabilities.js;
  let level = defaults.level;
  let strictReact = defaults.strictReact;
  let multiProduct = prefill.multiProduct;

  if (isPureCpp) {
    const mp = await p.confirm({
      message: "Enable Drogon multi-product hardware isolation rules?",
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
      { value: "copilot", label: "GitHub Copilot", hint: ".github/skills or shared .agents/skills" },
    ],
  });
  if (p.isCancel(toolsSelected)) {
    p.cancel("Setup cancelled.");
    return { cancelled: true };
  }

  const burnIn = defaults.burnIn;
  const preview = buildPlan(root, {
    stack,
    tools: toolsSelected,
    strictReact,
    multiProduct,
    compactAgents: defaults.compactAgents,
    burnIn,
    force: defaults.force,
    ci: prefill.ci,
    agent: prefill.agent,
    verify: prefill.verify,
    level,
  });
  const toCreate = preview.plans.filter((x) => x.action === "create").length;
  const toEdit = preview.plans.filter((x) => x.action === "merge" || x.action === "overwrite").length;

  const ok = await p.confirm({
    message: `Apply plan? Will create ${toCreate} file(s) and update ${toEdit} file(s) (burn-in telemetry ${burnIn ? "on" : "off"}).`,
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
    level,
    tools: toolsSelected.join(","),
    strictReact,
    multiProduct,
    compactAgents: defaults.compactAgents,
    force: defaults.force,
    burnIn,
  };
}
