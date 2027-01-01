import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderSkills } from "../src/prompts.mjs";

const PLUGIN_NAME = "guard-ai";
const PLUGIN_DISPLAY_NAME = "guard-ai";
const REPO_URL = "https://github.com/li000592/guard-ai";
const PLUGIN_DESCRIPTION =
  "Unified AI engineering guardrails: 9 workflow skills and a zero-LLM stop capture hook for continual learning.";

function skillMarkdown(skill) {
  return `---\nname: ${skill.id}\ndescription: ${JSON.stringify(String(skill.description ?? ""))}\n---\n\n${skill.body}`;
}

function buildExpectedPluginFiles(pkg) {
  const version = pkg.version;
  const authorName =
    typeof pkg.author === "string"
      ? pkg.author
      : typeof pkg.author?.name === "string"
        ? pkg.author.name
        : "guard-ai maintainers";
  const license = typeof pkg.license === "string" ? pkg.license : "MIT";
  const homepage = typeof pkg.homepage === "string" ? pkg.homepage : REPO_URL;

  const cursorManifest = {
    name: PLUGIN_NAME,
    displayName: PLUGIN_DISPLAY_NAME,
    version,
    description: PLUGIN_DESCRIPTION,
    author: { name: authorName },
    homepage,
    repository: REPO_URL,
    license,
    keywords: ["guardrails", "lint", "verification", "continual-learning", "agents"],
    skills: "./skills/",
    hooks: "./hooks/cursor-hooks.json",
  };

  const claudeManifest = {
    name: PLUGIN_NAME,
    version,
    description: PLUGIN_DESCRIPTION,
    author: { name: authorName },
    homepage,
    repository: REPO_URL,
    license,
    keywords: ["guardrails", "lint", "verification", "continual-learning", "agents"],
    skills: "./skills/",
    hooks: "./hooks/hooks.json",
  };

  const claudeHooks = {
    hooks: {
      Stop: [
        {
          hooks: [
            {
              type: "command",
              command: 'node "${CLAUDE_PLUGIN_ROOT}/bin/guard-ai.mjs" learn --capture --event stop',
            },
          ],
        },
      ],
      SessionEnd: [
        {
          hooks: [
            {
              type: "command",
              command: 'node "${CLAUDE_PLUGIN_ROOT}/bin/guard-ai.mjs" learn --capture --event session-end',
            },
          ],
        },
      ],
    },
  };

  const cursorHooks = {
    version: 1,
    hooks: {
      stop: [
        {
          command: 'node "${CURSOR_PLUGIN_ROOT}/bin/guard-ai.mjs" learn --capture --event stop',
        },
      ],
    },
  };

  /** @type {Map<string, string>} */
  const files = new Map();
  files.set(".cursor-plugin/plugin.json", JSON.stringify(cursorManifest, null, 2) + "\n");
  files.set(".claude-plugin/plugin.json", JSON.stringify(claudeManifest, null, 2) + "\n");
  files.set("hooks/hooks.json", JSON.stringify(claudeHooks, null, 2) + "\n");
  files.set("hooks/cursor-hooks.json", JSON.stringify(cursorHooks, null, 2) + "\n");

  for (const skill of renderSkills()) {
    files.set(`skills/${skill.id}/SKILL.md`, skillMarkdown(skill));
  }
  return files;
}

function listSkillDirs(root) {
  const skillsDir = path.join(root, "skills");
  if (!fs.existsSync(skillsDir)) return [];
  return fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((ent) => ent.isDirectory())
    .map((ent) => ent.name)
    .sort();
}

export function checkPluginFiles(root, pkgOverride = null) {
  const pkg =
    pkgOverride ?? JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const expected = buildExpectedPluginFiles(pkg);
  const errors = [];

  for (const [rel, content] of expected.entries()) {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) {
      errors.push(`plugin file missing: ${rel} (run npm run plugin:sync)`);
      continue;
    }
    const actual = fs.readFileSync(abs, "utf8").replace(/\r\n/g, "\n");
    if (actual !== content) {
      errors.push(`plugin file out of sync: ${rel} (run npm run plugin:sync)`);
    }
  }

  const expectedSkillIds = new Set(renderSkills().map((s) => s.id));
  for (const dirName of listSkillDirs(root)) {
    if (!expectedSkillIds.has(dirName)) {
      errors.push(`stale plugin skill directory: skills/${dirName}/ (remove or run npm run plugin:sync)`);
    }
  }

  return { ok: errors.length === 0, errors };
}

export function syncPluginFiles({ root = process.cwd(), pkgOverride = null } = {}) {
  const pkg =
    pkgOverride ?? JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const expected = buildExpectedPluginFiles(pkg);
  const written = [];
  const removed = [];

  for (const [rel, content] of expected.entries()) {
    const abs = path.join(root, rel);
    const current = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8").replace(/\r\n/g, "\n") : null;
    if (current === content) continue;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    written.push(rel);
  }

  const expectedSkillIds = new Set(renderSkills().map((s) => s.id));
  for (const dirName of listSkillDirs(root)) {
    if (!expectedSkillIds.has(dirName)) {
      fs.rmSync(path.join(root, "skills", dirName), { recursive: true, force: true });
      removed.push(`skills/${dirName}/`);
    }
  }

  return { written, removed, total: expected.size };
}

function parseCliArgs(argv) {
  const opts = { root: process.cwd(), check: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--check") opts.check = true;
    else if (arg === "--root") opts.root = argv[++i];
    else throw new Error(`unknown argument: ${arg}`);
  }
  return opts;
}

const thisFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === thisFile) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    if (opts.check) {
      const res = checkPluginFiles(opts.root);
      if (!res.ok) {
        for (const err of res.errors) process.stderr.write(`${err}\n`);
        process.exitCode = 1;
      } else {
        process.stdout.write("plugin files ok\n");
      }
    } else {
      const res = syncPluginFiles({ root: opts.root });
      process.stdout.write(
        `synced plugin files: ${res.total} total (${res.written.length} written, ${res.removed.length} removed)\n`,
      );
    }
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}
