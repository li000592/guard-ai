import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { layoutGlobs } from "./verify-harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

const DOMAINS = [
  {
    id: "electron-main",
    template: "templates/electron-main.instructions.md",
    role: "main",
    pathsKey: "MAIN_PATHS",
  },
  {
    id: "electron-preload-ipc",
    template: "templates/electron-preload-ipc.instructions.md",
    role: "preload",
    pathsKey: "PRELOAD_PATHS",
  },
  {
    id: "electron-renderer",
    template: "templates/electron-renderer.instructions.md",
    role: "renderer",
    pathsKey: "RENDERER_PATHS",
  },
];

function readTemplate(name) {
  return fs.readFileSync(path.join(here, name), "utf8");
}

function pathsLabel(entries) {
  const globs = layoutGlobs(entries);
  return globs.length ? globs.map((g) => `\`${g}\``).join(", ") : "`(unset)`";
}

export function renderElectronInstructionBody(domain, dirs = {}) {
  const spec = DOMAINS.find((d) => d.id === domain);
  if (!spec) throw new Error("Unknown Electron instruction domain: " + domain);
  return readTemplate(spec.template).replaceAll(`{{${spec.pathsKey}}}`, pathsLabel(dirs[spec.role]));
}

export function electronInstructionFiles(info, tools = []) {
  if (info?.stack?.kind !== "electron") return [];
  const dirs = info.dirs ?? {};
  const files = [];
  for (const spec of DOMAINS) {
    const body = renderElectronInstructionBody(spec.id, dirs).trimEnd() + "\n";
    const globs = layoutGlobs(dirs[spec.role]);
    const applyTo = globs.join(",") || "**";
    files.push({
      rel: `.guardrails/instructions/${spec.id}.md`,
      contents: body,
    });
    if (tools.includes("copilot")) {
      files.push({
        rel: `.github/instructions/${spec.id}.instructions.md`,
        contents: `---\napplyTo: "${applyTo}"\n---\n\n${body}`,
      });
    }
    if (tools.includes("cursor")) {
      files.push({
        rel: `.cursor/rules/${spec.id}.mdc`,
        contents: `---\ndescription: ${spec.id} path-scoped Electron contract\nglobs: ${applyTo}\nalwaysApply: false\n---\n\n${body}`,
      });
    }
    if (tools.includes("claude")) {
      const pathLines = (globs.length ? globs : ["**"]).map((g) => `  - "${g}"`).join("\n");
      files.push({
        rel: `.claude/rules/${spec.id}.md`,
        contents: `---\npaths:\n${pathLines}\n---\n\n${body}`,
      });
    }
  }
  return files;
}

export function electronInstructionRouteLines(info, tools = []) {
  if (info?.stack?.kind !== "electron") return [];
  const dirs = info.dirs ?? {};
  return DOMAINS.map((spec) => {
    const paths = pathsLabel(dirs[spec.role]);
    const adapters = [`.guardrails/instructions/${spec.id}.md`];
    if (tools.includes("copilot")) adapters.push(`.github/instructions/${spec.id}.instructions.md`);
    if (tools.includes("cursor")) adapters.push(`.cursor/rules/${spec.id}.mdc`);
    if (tools.includes("claude")) adapters.push(`.claude/rules/${spec.id}.md`);
    return `- ${spec.role}: ${paths} → ${adapters.map((p) => `\`${p}\``).join(", ")}`;
  });
}

export const ELECTRON_DOMAINS = ["electron-main", "electron-preload-ipc", "electron-renderer"];
export const ELECTRON_TOOL_ADAPTERS = {
  copilot: (id) => `.github/instructions/${id}.instructions.md`,
  cursor: (id) => `.cursor/rules/${id}.mdc`,
  claude: (id) => `.claude/rules/${id}.md`,
};

export function hasToolScopedElectronInstructions(root, tools = []) {
  const enabledAdapters = tools.filter((t) => Object.prototype.hasOwnProperty.call(ELECTRON_TOOL_ADAPTERS, t));
  if (!enabledAdapters.length) return { ok: false, adapters: [] };
  const ok = ELECTRON_DOMAINS.every((id) =>
    enabledAdapters.every((t) => fs.existsSync(path.join(root, ELECTRON_TOOL_ADAPTERS[t](id)))),
  );
  return { ok, adapters: enabledAdapters };
}
