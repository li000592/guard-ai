const URL_RE = /https?:\/\//;
const HTTPS_RE = /https:\/\//;

const SUPPRESSION_RES = [
  /\beslint-disable(?:-next-line|-line)?\b/,
  /@ts-ignore\b/,
  /@ts-expect-error\b/,
  /@ts-nocheck\b/,
  /\boxlint-disable(?:-next-line|-line)?\b/,
  /\bbiome-ignore\b/,
];

const DIRECTIVE_RES = [
  /^\s*eslint-enable\b/,
  /^\s*(?:global|globals|exported)\b/,
  /^\s*eslint-env\b/,
  /^\s*\/?\s*<reference\b/,
  /^\s*@ts-check\b/,
  /^\s*\*?\s*@type\b/,
  /^\s*@jsx(?:ImportSource|Runtime|Frag)?\b/,
  /^\s*@(?:license|preserve)\b/,
  /SPDX-License-Identifier:/,
  /^\s*#!\//,
  /^\s*webpack(?:ChunkName|Mode|Prefetch|Preload|Ignore)\s*:/,
  /^\s*(?:vite|@vite)-ignore\b/,
  /^\s*@(?:__PURE__|__NO_SIDE_EFFECTS__)__\s*$/,
  /^\s*#(?:__PURE__|__NO_SIDE_EFFECTS__)__\s*$/,
  /^\s*sourceMappingURL=/,
  /^\s*c8 ignore\b/,
  /^\s*istanbul ignore\b/,
  /^\s*v8 ignore\b/,
  /^\s*prettier-ignore\b/,
  /^\s*@vitest-environment\b/,
  /^\s*@jest-environment\b/,
];

function isSuppression(text) {
  return SUPPRESSION_RES.some((re) => re.test(text));
}

function isDirective(text) {
  return DIRECTIVE_RES.some((re) => re.test(text));
}

function normalizePath(p) {
  return String(p).split("\\").join("/");
}

function segmentsOf(p) {
  return normalizePath(p).split("/").filter(Boolean);
}

function dirMatches(filePath, dirs) {
  const norm = "/" + normalizePath(filePath).replace(/^\/+/, "");
  return dirs.some((d) => {
    const clean = normalizePath(d).replace(/^\/+|\/+$/g, "");
    if (!clean) return false;
    if (norm === "/" + clean || norm.endsWith("/" + clean)) return true;
    return norm.includes("/" + clean + "/");
  });
}

function roleOfFile(filename, layout) {
  const norm = normalizePath(filename);
  if (layout.preload?.length && dirMatches(norm, layout.preload)) return "preload";
  if (layout.renderer?.length && dirMatches(norm, layout.renderer)) return "renderer";
  if (layout.main?.length && dirMatches(norm, layout.main)) return "main";
  const segs = segmentsOf(norm);
  if (segs.includes("preload")) return "preload";
  if (segs.includes("renderer")) return "renderer";
  if (segs.includes("main")) return "main";
  return null;
}

function resolveSpecifier(fromFile, spec) {
  if (!spec.startsWith(".")) return null;
  const from = normalizePath(fromFile);
  const base = from.split("/").slice(0, -1);
  for (const part of spec.split("/")) {
    if (part === "." || part === "") continue;
    if (part === "..") base.pop();
    else base.push(part);
  }
  return base.join("/");
}

function targetRole(fromFile, spec, layout) {
  if (spec === "electron" || spec.startsWith("electron/")) return "electron";
  const resolved = resolveSpecifier(fromFile, spec);
  const probe = resolved ?? spec;
  if (layout.main?.length && dirMatches(probe, layout.main)) return "main";
  if (layout.renderer?.length && dirMatches(probe, layout.renderer)) return "renderer";
  if (layout.preload?.length && dirMatches(probe, layout.preload)) return "preload";
  return null;
}

function collectModuleSpecs(node, out) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const n of node) collectModuleSpecs(n, out);
    return;
  }
  if (node.type === "ImportDeclaration" && node.source) out.push({ spec: node.source.value, node: node.source });
  if ((node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") && node.source) {
    out.push({ spec: node.source.value, node: node.source });
  }
  if (node.type === "ImportExpression" && node.source?.type === "Literal") {
    out.push({ spec: node.source.value, node: node.source });
  }
  if (node.type === "CallExpression" && node.callee?.type === "Identifier" && node.callee.name === "require") {
    const arg = node.arguments?.[0];
    if (arg?.type === "Literal" && typeof arg.value === "string") out.push({ spec: arg.value, node: arg });
  }
  for (const key of Object.keys(node)) {
    if (key === "parent" || key === "loc" || key === "range" || key === "tokens" || key === "comments") continue;
    const v = node[key];
    if (v && typeof v === "object") collectModuleSpecs(v, out);
  }
}

const layoutSchema = {
  type: "object",
  properties: {
    main: { type: "array", items: { type: "string" } },
    preload: { type: "array", items: { type: "string" } },
    renderer: { type: "array", items: { type: "string" } },
  },
  additionalProperties: false,
};

const noExplanatoryComments = {
  meta: {
    type: "suggestion",
    docs: { description: "Disallow comments that do not link an external URL" },
    schema: [],
    messages: {
      explanatory:
        "Comment has no external URL. Comments drift, get ignored, and give the next agent an excuse to keep a workaround. Encode intent in a name, type, or test, or cite an upstream issue/spec with http:// or https://.",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode;
    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          const text = comment.value;
          if (comment.type === "Shebang") continue;
          if (URL_RE.test(text)) continue;
          if (isSuppression(text)) continue;
          if (isDirective(text)) continue;
          context.report({ loc: comment.loc, messageId: "explanatory" });
        }
      },
    };
  },
};

const noSuppressionComments = {
  meta: {
    type: "problem",
    docs: { description: "Disallow lint/type suppression comments without an external https URL" },
    schema: [],
    messages: {
      suppression:
        "Suppression '{{directive}}' hides a checker instead of fixing the root cause. Fix the type or lint error directly, or cite an upstream bug with an https:// URL in the same comment.",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode;
    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          const text = comment.value;
          if (!isSuppression(text)) continue;
          if (HTTPS_RE.test(text)) continue;
          const m = text.match(
            /eslint-disable(?:-next-line|-line)?|@ts-ignore|@ts-expect-error|@ts-nocheck|oxlint-disable(?:-next-line|-line)?|biome-ignore/,
          );
          context.report({ loc: comment.loc, messageId: "suppression", data: { directive: m ? m[0] : "suppression" } });
        }
      },
    };
  },
};

const electronBoundary = {
  meta: {
    type: "problem",
    docs: { description: "Keep Electron main, preload, and renderer isolated" },
    schema: [layoutSchema],
    messages: {
      rendererImportsElectron:
        "Renderer imports '{{spec}}' directly. Expose a typed function from preload via contextBridge.exposeInMainWorld and call window.api.",
      rendererImportsMain:
        "Renderer imports '{{spec}}' from main. Move shared types into preload or a shared module and call via window.api.",
      mainImportsRenderer:
        "Main imports '{{spec}}' from renderer. Move shared types into preload or a shared module.",
      preloadImportsRenderer:
        "Preload imports '{{spec}}' from renderer. Move shared types into preload or a shared module.",
    },
  },
  create(context) {
    const layout = {
      main: context.options[0]?.main ?? ["src/main"],
      preload: context.options[0]?.preload ?? ["src/preload"],
      renderer: context.options[0]?.renderer ?? ["src/renderer"],
    };
    const filename = context.filename ?? context.getFilename();
    const role = roleOfFile(filename, layout);
    return {
      Program(program) {
        if (!role) return;
        const specs = [];
        collectModuleSpecs(program, specs);
        for (const { spec, node } of specs) {
          if (typeof spec !== "string") continue;
          const target = targetRole(filename, spec, layout);
          if (role === "renderer" && target === "electron") {
            context.report({ node, messageId: "rendererImportsElectron", data: { spec } });
          } else if (role === "renderer" && target === "main") {
            context.report({ node, messageId: "rendererImportsMain", data: { spec } });
          } else if (role === "main" && target === "renderer") {
            context.report({ node, messageId: "mainImportsRenderer", data: { spec } });
          } else if (role === "preload" && target === "renderer") {
            context.report({ node, messageId: "preloadImportsRenderer", data: { spec } });
          }
        }
      },
    };
  },
};

function isTestFile(filename) {
  const norm = normalizePath(filename);
  return /\.(test|spec)\.[cm]?[jt]sx?$/.test(norm) || /\/(?:__tests__|tests?)\//.test(norm);
}

function isHookFile(filename) {
  const norm = normalizePath(filename);
  const base = norm.split("/").pop() ?? "";
  return /\/hooks\//.test(norm) && /^use[A-Z0-9]/.test(base);
}

function matchesAllow(filename, allow) {
  const norm = normalizePath(filename);
  return allow.some((pattern) => {
    if (pattern.includes("*")) {
      const re = new RegExp(
        "^" + pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$",
      );
      return re.test(norm) || re.test(norm.split("/").pop() ?? "");
    }
    return norm.includes(pattern);
  });
}

const noProductUseEffect = {
  meta: {
    type: "suggestion",
    docs: { description: "Disallow useEffect in UI product code" },
    schema: [
      {
        type: "object",
        properties: {
          allow: { type: "array", items: { type: "string" } },
          main: { type: "array", items: { type: "string" } },
          preload: { type: "array", items: { type: "string" } },
          renderer: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      useEffect:
        "useEffect in UI product code. Derive values during render, run work in the event handler that caused it, or isolate external subscriptions inside a dedicated hook file (hooks/use*.ts).",
    },
  },
  create(context) {
    const opt = context.options[0] ?? {};
    const layout = {
      main: opt.main ?? [],
      preload: opt.preload ?? [],
      renderer: opt.renderer ?? ["src"],
    };
    const filename = context.filename ?? context.getFilename();
    const role = roleOfFile(filename, layout);
    const inTarget = layout.renderer.length ? role === "renderer" : true;
    const skip = !inTarget || isTestFile(filename) || isHookFile(filename) || matchesAllow(filename, opt.allow ?? []);
    function report(node) {
      if (!skip) context.report({ node, messageId: "useEffect" });
    }
    return {
      CallExpression(node) {
        const c = node.callee;
        if (c.type === "Identifier" && c.name === "useEffect") report(node);
        if (
          c.type === "MemberExpression" &&
          !c.computed &&
          c.property.type === "Identifier" &&
          c.property.name === "useEffect"
        ) {
          report(node);
        }
      },
    };
  },
};

const uiLayerBoundary = {
  meta: {
    type: "problem",
    docs: { description: "Keep UI primitives pure by blocking store/page imports from components/ui" },
    schema: [],
    messages: {
      forbiddenImport:
        "UI primitive imports '{{spec}}' from a state or page layer. Keep components/ui/ pure — pass data and callbacks via props, or move this component into features/ or pages/.",
    },
  },
  create(context) {
    const filename = normalizePath(context.filename ?? context.getFilename());
    const inUiDir = filename.includes("/components/ui/") || filename.startsWith("components/ui/");
    return {
      Program(program) {
        if (!inUiDir) return;
        const specs = [];
        collectModuleSpecs(program, specs);
        for (const { spec, node } of specs) {
          if (typeof spec !== "string") continue;
          const resolved = resolveSpecifier(filename, spec) ?? spec;
          const norm = normalizePath(resolved);
          if (
            /(?:^|\/)(?:stores?|pages)(?:\/|$)/.test(norm)
          ) {
            context.report({ node, messageId: "forbiddenImport", data: { spec } });
          }
        }
      },
    };
  },
};

const plugin = {
  meta: { name: "ui-guardrails", version: "0.1.0" },
  rules: {
    "no-explanatory-comments": noExplanatoryComments,
    "no-suppression-comments": noSuppressionComments,
    "electron-boundary": electronBoundary,
    "ui-layer-boundary": uiLayerBoundary,
    "no-product-use-effect": noProductUseEffect,
  },
};

export default plugin;
