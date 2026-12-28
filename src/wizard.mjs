import path from "node:path";
import * as p from "@clack/prompts";
import { detect, detectMultiProduct } from "./detect.mjs";
import { detectExistingTools } from "./init.mjs";

export async function runInitWizard(initialDir = ".", version = "0.1.0") {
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
  const info = detect(root);

  const stack = await p.select({
    message: "Select project stack",
    initialValue: info.stack.kind,
    options: [
      { value: "tauri", label: "Tauri v2 / Web UI", hint: info.stack.kind === "tauri" ? "detected" : undefined },
      { value: "web", label: "Web UI (React / Vite)", hint: info.stack.kind === "web" ? "detected" : undefined },
      { value: "electron", label: "Electron UI", hint: info.stack.kind === "electron" ? "detected" : undefined },
      { value: "drogon", label: "Drogon C++20/23 Web Server", hint: info.stack.kind === "drogon" ? "detected" : undefined },
    ],
  });
  if (p.isCancel(stack)) {
    p.cancel("Setup cancelled.");
    return { cancelled: true };
  }

  const detectedTools = detectExistingTools(root);
  const toolsSelected = await p.multiselect({
    message: "Select AI tool adapters to generate (space to toggle, enter to confirm)",
    initialValues: detectedTools.length ? detectedTools : ["antigravity"],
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

  const isPureCpp = stack === "drogon" && !info.capabilities.js;
  let strictReact = false;
  let multiProduct = undefined;
  if (isPureCpp) {
    const mp = await p.confirm({
      message: "Enable Drogon multi-product hardware isolation rules? (--multi-product)",
      initialValue: detectMultiProduct(root),
    });
    if (p.isCancel(mp)) {
      p.cancel("Setup cancelled.");
      return { cancelled: true };
    }
    multiProduct = mp;
  } else {
    const sr = await p.confirm({
      message: "Ban useEffect in UI product code? (--strict-react)",
      initialValue: false,
    });
    if (p.isCancel(sr)) {
      p.cancel("Setup cancelled.");
      return { cancelled: true };
    }
    strictReact = sr;
  }

  const burnIn = await p.confirm({
    message: "Enable burn-in mode to log what guardrails do? (recommended)",
    initialValue: true,
  });
  if (p.isCancel(burnIn)) {
    p.cancel("Setup cancelled.");
    return { cancelled: true };
  }

  const flagSummary = isPureCpp ? `multi-product=${multiProduct}` : `strict-react=${strictReact}`;
  const ok = await p.confirm({
    message: `Install into ${root} (${stack}, ${toolsSelected.join(", ")}, ${flagSummary}, burn-in=${burnIn})?`,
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
    burnIn,
  };
}
