import path from "node:path";
import * as p from "@clack/prompts";
import { detect, detectMultiProduct } from "./detect.mjs";
import { detectExistingTools, parseTools } from "./init.mjs";

export function buildWizardDefaults(root, prefill = {}) {
  const info = detect(root, prefill.stack ?? null);
  const stack = prefill.stack ?? info.stack.kind;
  const detectedTools = detectExistingTools(root);
  const tools = prefill.tools
    ? parseTools(prefill.tools)
    : (detectedTools.length ? detectedTools : ["antigravity"]);
  const isPureCpp = stack === "drogon" && !info.capabilities.js;
  const strictReact = prefill.strictReact !== undefined ? Boolean(prefill.strictReact) : false;
  const multiProduct =
    prefill.multiProduct !== undefined ? Boolean(prefill.multiProduct) : detectMultiProduct(root);
  const burnIn = prefill.burnIn !== undefined ? Boolean(prefill.burnIn) : true;
  const compactAgents = prefill.compactAgents;
  const force = Boolean(prefill.force);
  return { info, stack, tools, isPureCpp, strictReact, multiProduct, burnIn, compactAgents, force };
}

export async function runInitWizard(initialDir = ".", version = "0.1.0", prefill = {}) {
  const defaultRoot = path.resolve(initialDir);
  p.intro(`🛡️  gai v${version} · guard-ai`);

  const dirAns = await p.text({
    message: "Target directory (press Enter to use this folder)",
    initialValue: defaultRoot,
    placeholder: defaultRoot,
  });
  if (p.isCancel(dirAns)) {
    p.cancel("Setup cancelled.");
    return { cancelled: true };
  }

  const root = path.resolve((dirAns || defaultRoot).trim());
  const defaults = buildWizardDefaults(root, prefill);

  const stack = await p.select({
    message: "Select project stack",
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

  const toolsSelected = await p.multiselect({
    message: "Select AI tool adapters to generate (space to toggle, enter to confirm)",
    initialValues: defaults.tools,
    required: true,
    options: [
      { value: "antigravity", label: "Antigravity", hint: "AGENTS.md + .agents/skills" },
      { value: "cursor", label: "Cursor", hint: ".cursor/rules + skills" },
      { value: "claude", label: "Claude Code", hint: "CLAUDE.md + commands" },
      { value: "copilot", label: "GitHub Copilot", hint: ".github/prompts" },
    ],
  });
  if (p.isCancel(toolsSelected)) {
    p.cancel("Setup cancelled.");
    return { cancelled: true };
  }

  const isPureCpp = stack === "drogon" && !defaults.info.capabilities.js;
  let strictReact = defaults.strictReact;
  let multiProduct = prefill.multiProduct;
  if (isPureCpp) {
    const mp = await p.confirm({
      message: "Enable Drogon multi-product hardware isolation rules? (--multi-product)",
      initialValue: defaults.multiProduct,
    });
    if (p.isCancel(mp)) {
      p.cancel("Setup cancelled.");
      return { cancelled: true };
    }
    multiProduct = mp;
  } else {
    const sr = await p.confirm({
      message: "Ban useEffect in UI product code? (--strict-react)",
      initialValue: defaults.strictReact,
    });
    if (p.isCancel(sr)) {
      p.cancel("Setup cancelled.");
      return { cancelled: true };
    }
    strictReact = sr;
  }

  const burnIn = await p.confirm({
    message: "Enable burn-in mode to log what guardrails do? (recommended)",
    initialValue: defaults.burnIn,
  });
  if (p.isCancel(burnIn)) {
    p.cancel("Setup cancelled.");
    return { cancelled: true };
  }

  const summaryParts = [
    stack,
    toolsSelected.join(", "),
    isPureCpp ? `multi-product=${multiProduct}` : `strict-react=${strictReact}`,
    `burn-in=${burnIn}`,
  ];
  if (defaults.compactAgents !== undefined) summaryParts.push(`compact=${defaults.compactAgents}`);
  if (defaults.force) summaryParts.push("force=true");

  const ok = await p.confirm({
    message: `Install into ${root} (${summaryParts.join(", ")})?`,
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
    tools: toolsSelected.join(","),
    strictReact,
    multiProduct,
    compactAgents: defaults.compactAgents,
    force: defaults.force,
    burnIn,
  };
}
