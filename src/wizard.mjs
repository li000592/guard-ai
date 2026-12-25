import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import path from "node:path";
import { detect } from "./detect.mjs";

export async function runInitWizard(initialDir = ".") {
  const rl = readline.createInterface({ input, output });
  try {
    console.log("\n  ai-ui-guardrails — interactive setup\n");

    const dirAns = (await rl.question(`  Target directory (${initialDir}): `)).trim();
    const root = path.resolve(dirAns || initialDir);
    const info = detect(root);

    const stacks = ["tauri", "web", "electron"];
    const defaultStackIdx = stacks.indexOf(info.stack.kind) + 1;
    console.log("\n  Select UI stack:");
    stacks.forEach((s, i) => {
      const mark = s === info.stack.kind ? " (detected)" : "";
      console.log(`    ${i + 1}) ${s}${mark}`);
    });
    const stackAns = (await rl.question(`  Stack [${defaultStackIdx}]: `)).trim();
    const stack =
      stacks[Number(stackAns) - 1] ??
      (stacks.includes(stackAns) ? stackAns : info.stack.kind);

    console.log("\n  AI tool adapters (comma-separated: cursor, claude, copilot):");
    const toolsAns = (await rl.question("  Tools [cursor,claude,copilot]: ")).trim();
    const tools = toolsAns || "cursor,claude,copilot";

    const strictAns = (await rl.question("\n  Ban useEffect in UI product code? (--strict-react) [y/N]: ")).trim().toLowerCase();
    const strictReact = strictAns === "y" || strictAns === "yes";

    console.log("\n  Summary:");
    console.log(`    dir:          ${root}`);
    console.log(`    stack:        ${stack}`);
    console.log(`    tools:        ${tools}`);
    console.log(`    strict-react: ${strictReact}`);
    const confirm = (await rl.question("\n  Proceed? [Y/n]: ")).trim().toLowerCase();
    if (confirm === "n" || confirm === "no") {
      return { cancelled: true };
    }
    return { cancelled: false, root, stack, tools, strictReact };
  } finally {
    rl.close();
  }
}
