#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const ROOT = process.cwd();
const STATE_DIR = path.join(ROOT, ".guardrails");
const STATE_FILE = path.join(STATE_DIR, "verify-state.json");
const EVIDENCE_DIR = path.join(STATE_DIR, "evidence");
const LOG_FILE = path.join(STATE_DIR, "verify-launch.log");
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const args = process.argv.slice(2);
const cmd = args[0] ?? "--doctor";

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  } catch {
    return null;
  }
}

function pidAlive(pid) {
  if (!pid || typeof pid !== "number") return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function hasFile(rel) {
  return fs.existsSync(path.join(ROOT, rel));
}

function isValidPng(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 256) return false;
    const buf = Buffer.alloc(8);
    const fd = fs.openSync(filePath, "r");
    try {
      fs.readSync(fd, buf, 0, 8, 0);
    } finally {
      fs.closeSync(fd);
    }
    return buf.equals(PNG_MAGIC);
  } catch {
    return false;
  }
}

function resolvePlaywright() {
  const pkgPath = path.join(ROOT, "package.json");
  const req = createRequire(fs.existsSync(pkgPath) ? pkgPath : import.meta.url);
  for (const name of ["playwright", "@playwright/test", "playwright-core"]) {
    try {
      const mod = req(name);
      if (mod?.chromium?.launch) return { name, chromium: mod.chromium };
    } catch {
      continue;
    }
  }
  return null;
}

function isExecutable(p) {
  try {
    fs.accessSync(p, process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function findBrowserBinary() {
  if (process.env.CHROME_BIN) {
    return isExecutable(process.env.CHROME_BIN) ? process.env.CHROME_BIN : null;
  }
  const exts = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];
  const names = ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "msedge"];
  const pathDirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    for (const name of names) {
      for (const ext of exts) {
        const candidate = path.join(dir, name + ext);
        if (isExecutable(candidate)) return candidate;
      }
    }
  }
  if (process.platform === "darwin") {
    const macCandidates = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ];
    for (const candidate of macCandidates) {
      if (isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

function doctor() {
  const pkgPath = path.join(ROOT, "package.json");
  const pkg = hasFile("package.json") ? JSON.parse(fs.readFileSync(pkgPath, "utf8")) : {};
  const rows = [];
  if (hasFile("package.json")) {
    rows.push(["PASS", "package.json", pkg.name ?? "present"]);
  } else if (hasFile("CMakeLists.txt")) {
    rows.push(["PASS", "CMakeLists.txt", "C++ project manifest"]);
  } else {
    rows.push(["FAIL", "package.json", "missing"]);
  }
  if (!hasFile("docs/feature-map.md")) {
    rows.push(["WARN", "docs/feature-map.md", "missing"]);
  } else {
    const fm = fs.readFileSync(path.join(ROOT, "docs/feature-map.md"), "utf8");
    const isStub = /_\(fill in|_\(\.\.\.\)_/.test(fm);
    rows.push([isStub ? "WARN" : "PASS", "docs/feature-map.md", isStub ? "template placeholders remain" : "populated"]);
  }
  rows.push([hasFile(".guardrails/BACKGROUND.md") ? "PASS" : "WARN", ".guardrails/BACKGROUND.md", "background context"]);

  const pw = resolvePlaywright();
  const browserBin = pw ? null : findBrowserBinary();
  if (pw) {
    rows.push(["PASS", "screenshot engine", `${pw.name} (Playwright)`]);
  } else if (browserBin) {
    rows.push(["PASS", "screenshot engine", `headless browser (${path.basename(browserBin)})`]);
  } else {
    rows.push(["WARN", "screenshot engine", "neither Playwright nor Chrome/Chromium found (install playwright or set CHROME_BIN)"]);
  }

  const state = readState();
  if (state?.pid) {
    rows.push([pidAlive(state.pid) ? "PASS" : "WARN", "managed process", `pid=${state.pid} url=${state.url ?? "n/a"}`]);
  }
  const fail = rows.filter((r) => r[0] === "FAIL").length;
  for (const [s, k, v] of rows) console.log(`${s.padEnd(4)}  ${k} — ${v}`);
  process.exit(fail ? 1 : 0);
}

async function readVerifyConfig() {
  for (const name of ["guard.config.mjs", "guard.config.js", "guardrails.config.mjs", "guardrails.config.js"]) {
    const p = path.join(ROOT, name);
    if (!fs.existsSync(p)) continue;
    const stat = fs.statSync(p);
    const mod = await import(`${pathToFileURL(p).href}?t=${stat.mtimeMs}`);
    const cfg = mod.default ?? mod;
    return cfg?.verify && typeof cfg.verify === "object" ? cfg.verify : {};
  }
  return {};
}

async function launch() {
  const cfg = await readVerifyConfig();
  const url = process.env.VERIFY_URL || cfg.url || "http://127.0.0.1:5173";
  const devCmd = process.env.VERIFY_CMD || cfg.cmd || "pnpm dev";
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const logFd = fs.openSync(LOG_FILE, "a");
  const child = spawn(devCmd, {
    cwd: ROOT,
    shell: true,
    detached: true,
    stdio: ["ignore", logFd, logFd],
  });
  child.unref();
  fs.writeFileSync(STATE_FILE, JSON.stringify({ pid: child.pid, url, cmd: devCmd, startedAt: new Date().toISOString() }, null, 2));
  console.log(`Launched pid=${child.pid} (${devCmd}) url=${url}`);
  console.log(`Log: ${LOG_FILE}`);
}

function stopPid(pid) {
  if (!pid || !pidAlive(pid)) return;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      void 0;
    }
  }
}

async function isReachable(url) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(1500) });
    return true;
  } catch {
    return false;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readLogTail(lines = 20) {
  try {
    const content = fs.readFileSync(LOG_FILE, "utf8");
    return content.split(/\r?\n/).slice(-lines).join("\n").trim();
  } catch {
    return "";
  }
}

function parseScreenshotArgs(rest) {
  const opts = {
    url: null,
    out: null,
    waitMs: 800,
    timeoutMs: 25000,
    fullPage: true,
    noLaunch: false,
    allowConsoleErrors: false,
  };
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a === "--out" && i + 1 < rest.length) opts.out = rest[++i];
    else if (a.startsWith("--out=")) opts.out = a.slice("--out=".length);
    else if (a === "--wait" && i + 1 < rest.length) opts.waitMs = Number(rest[++i]);
    else if (a.startsWith("--wait=")) opts.waitMs = Number(a.slice("--wait=".length));
    else if (a === "--timeout" && i + 1 < rest.length) opts.timeoutMs = Number(rest[++i]);
    else if (a.startsWith("--timeout=")) opts.timeoutMs = Number(a.slice("--timeout=".length));
    else if (a === "--no-full-page") opts.fullPage = false;
    else if (a === "--no-launch") opts.noLaunch = true;
    else if (a === "--allow-console-errors") opts.allowConsoleErrors = true;
    else if (!a.startsWith("-") && !opts.url) opts.url = a;
    else throw new Error(`Unknown --screenshot option: ${a}`);
  }
  if (!Number.isFinite(opts.waitMs) || opts.waitMs < 0) opts.waitMs = 800;
  if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs <= 0) opts.timeoutMs = 25000;
  return opts;
}

function resolveOutputPng(outArg, targetDir = EVIDENCE_DIR) {
  fs.mkdirSync(targetDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const rawName = outArg ? path.basename(String(outArg)).replace(/[^a-zA-Z0-9._-]/g, "-") : `ui-${stamp}.png`;
  const fileName = rawName.toLowerCase().endsWith(".png") ? rawName : `${rawName}.png`;
  return path.join(targetDir, fileName);
}

function evaluateUiInvariants({ pageErrors, consoleErrors, dom }) {
  const violations = [];
  if (pageErrors.length) violations.push({ kind: "pageerror", detail: pageErrors.join(" | ") });
  if (consoleErrors.length) violations.push({ kind: "console.error", detail: consoleErrors.join(" | ") });
  if (dom?.isBlank) {
    violations.push({
      kind: "blank-screen",
      detail: `body rendered empty content (textLength=${dom.textLength}, childCount=${dom.childCount}, hasMedia=${dom.hasMedia})`,
    });
  }
  return violations;
}

function writeTraceJson(outFile, payload) {
  const traceFile = outFile.replace(/\.png$/i, ".trace.json");
  fs.writeFileSync(traceFile, JSON.stringify(payload, null, 2) + "\n");
  return traceFile;
}

async function captureWithPlaywright(pw, url, outFile, { waitMs, timeoutMs, fullPage }) {
  const browser = await pw.chromium.launch({ headless: true });
  const pageErrors = [];
  const consoleErrors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on("pageerror", (err) => pageErrors.push(err?.message ?? String(err)));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    await page.goto(url, { waitUntil: "load", timeout: timeoutMs });
    if (waitMs > 0) await page.waitForTimeout(waitMs);
    const dom = await page.evaluate(() => {
      const textLength = (document.body?.innerText ?? "").trim().length;
      const childCount = document.body?.children?.length ?? 0;
      const hasMedia = Boolean(document.querySelector("canvas, svg, img, video, iframe"));
      return { textLength, childCount, hasMedia, isBlank: textLength === 0 && !hasMedia };
    });
    await page.screenshot({ path: outFile, fullPage });
    const title = await page.title();
    return { title, pageErrors, consoleErrors, dom };
  } finally {
    await browser.close();
  }
}

function captureWithChrome(bin, url, outFile, { waitMs, timeoutMs }) {
  const flags = ["--headless=new", "--headless"];
  let lastErr = "";
  for (const headlessFlag of flags) {
    fs.rmSync(outFile, { force: true });
    const res = spawnSync(
      bin,
      [
        headlessFlag,
        "--disable-gpu",
        "--no-sandbox",
        "--window-size=1440,900",
        `--virtual-time-budget=${Math.max(Math.round(waitMs), 500)}`,
        `--screenshot=${outFile}`,
        url,
      ],
      { encoding: "utf8", timeout: timeoutMs },
    );
    if (isValidPng(outFile)) {
      return { ok: true, flag: headlessFlag };
    }
    lastErr = ((res.stderr ?? "") + (res.stdout ?? "")).trim() || (res.error ? res.error.message : `exit ${res.status}`);
  }
  return { ok: false, error: lastErr };
}

function findValidPng(dir, maxDepth = 3) {
  if (!fs.existsSync(dir)) return null;
  const queue = [{ cur: dir, depth: 0 }];
  let newest = null;
  while (queue.length) {
    const { cur, depth } = queue.shift();
    let entries = [];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (ent.name.startsWith(".")) continue;
      const abs = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (depth < maxDepth) queue.push({ cur: abs, depth: depth + 1 });
        continue;
      }
      if (!ent.isFile() || !ent.name.toLowerCase().endsWith(".png")) continue;
      if (!isValidPng(abs)) continue;
      const mtimeMs = fs.statSync(abs).mtimeMs;
      if (!newest || mtimeMs > newest.mtimeMs) newest = { abs, mtimeMs };
    }
  }
  return newest?.abs ?? null;
}

async function screenshot(rest) {
  const opts = parseScreenshotArgs(rest);
  const cfg = await readVerifyConfig();
  const evidenceRel =
    typeof cfg.evidenceDir === "string" && cfg.evidenceDir.trim()
      ? cfg.evidenceDir.trim().replace(/\\/g, "/").replace(/\/+$/, "")
      : ".guardrails/evidence";
  const evidenceAbs = path.resolve(ROOT, evidenceRel);
  const screenshotCmd = process.env.VERIFY_SCREENSHOT_CMD || cfg.screenshotCmd || "";
  if (screenshotCmd) {
    fs.mkdirSync(evidenceAbs, { recursive: true });
    const res = spawnSync(screenshotCmd, { cwd: ROOT, shell: true, encoding: "utf8" });
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);
    if (res.status !== 0) {
      console.error(`FAIL  screenshot — custom screenshotCmd exited with status ${res.status ?? "unknown"}`);
      process.exit(1);
    }
    const pngPath = findValidPng(evidenceAbs, 3);
    if (!pngPath) {
      console.error(`FAIL  screenshot — custom screenshotCmd succeeded, but no valid PNG found in ${evidenceRel}/`);
      process.exit(1);
    }
    const rel = path.relative(ROOT, pngPath).split(path.sep).join("/");
    console.log(`PASS  screenshot — ${rel} (engine=screenshotCmd)`);
    return;
  }

  const state = readState();
  const url = opts.url || process.env.VERIFY_URL || state?.url || cfg.url || "http://127.0.0.1:5173";
  const devCmd = process.env.VERIFY_CMD || cfg.cmd || "";
  const outFile = resolveOutputPng(opts.out, evidenceAbs);
  const failOnError = !opts.allowConsoleErrors && cfg.failOnConsoleError !== false;

  const pw = resolvePlaywright();
  const browserBin = pw ? null : findBrowserBinary();
  if (!pw && !browserBin) {
    console.error("FAIL  screenshot — neither Playwright nor Chrome/Chromium is available.");
    console.error("      Install Playwright (`npm i -D playwright && npx playwright install chromium`), set CHROME_BIN, or configure verify.screenshotCmd.");
    console.error("      Until captured, mark UI changes as Unverified in your completion Evidence.");
    process.exit(1);
  }

  let spawnedChild = null;
  try {
    let reachable = await isReachable(url);
    if (!reachable && devCmd && !opts.noLaunch) {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      const logFd = fs.openSync(LOG_FILE, "a");
      spawnedChild = spawn(devCmd, {
        cwd: ROOT,
        shell: true,
        detached: true,
        stdio: ["ignore", logFd, logFd],
      });
      spawnedChild.unref();
      const deadline = Date.now() + opts.timeoutMs;
      while (Date.now() < deadline) {
        if (await isReachable(url)) {
          reachable = true;
          break;
        }
        await sleep(300);
      }
      if (!reachable) {
        const tail = readLogTail();
        console.error(`FAIL  screenshot — timed out waiting for ${url} after launching '${devCmd}'`);
        if (tail) console.error(tail);
        process.exit(1);
      }
    } else if (!reachable) {
      console.error(`FAIL  screenshot — ${url} is not reachable (start the server or omit --no-launch).`);
      console.error("      Until captured, mark UI changes as Unverified in your completion Evidence.");
      process.exit(1);
    }

    if (pw) {
      const info = await captureWithPlaywright(pw, url, outFile, opts);
      if (!isValidPng(outFile)) {
        console.error(`FAIL  screenshot — Playwright did not produce a valid PNG at ${outFile}`);
        process.exit(1);
      }
      const rel = path.relative(ROOT, outFile).split(path.sep).join("/");
      const violations = evaluateUiInvariants(info);
      const traceFile = writeTraceJson(outFile, {
        timestamp: new Date().toISOString(),
        url,
        title: info.title,
        screenshot: rel,
        engine: pw.name,
        pageErrors: info.pageErrors,
        consoleErrors: info.consoleErrors,
        dom: info.dom,
        violations,
        passed: violations.length === 0 || !failOnError,
      });
      const traceRel = path.relative(ROOT, traceFile).split(path.sep).join("/");
      if (violations.length && failOnError) {
        console.error(`FAIL  screenshot — ${rel} (engine=${pw.name}, trace=${traceRel})`);
        for (const v of violations) console.error(`FAIL  ${v.kind} — ${v.detail}`);
        process.exit(1);
      }
      console.log(`PASS  screenshot — ${rel} (engine=${pw.name}, title=${JSON.stringify(info.title)}, trace=${traceRel})`);
      for (const v of violations) console.log(`WARN  ${v.kind} — ${v.detail}`);
      return;
    }

    const res = captureWithChrome(browserBin, url, outFile, opts);
    if (!res.ok) {
      console.error(`FAIL  screenshot — headless browser failed (${path.basename(browserBin)}): ${res.error}`);
      console.error("      Until captured, mark UI changes as Unverified in your completion Evidence.");
      process.exit(1);
    }
    const rel = path.relative(ROOT, outFile).split(path.sep).join("/");
    console.log(`PASS  screenshot — ${rel} (engine=${path.basename(browserBin)} ${res.flag})`);
  } finally {
    if (spawnedChild?.pid) stopPid(spawnedChild.pid);
  }
}

async function resolveLiveUrlAndServer(opts, cfg, label) {
  const state = readState();
  const url = opts.url || process.env.VERIFY_URL || state?.url || cfg.url || "http://127.0.0.1:5173";
  const devCmd = process.env.VERIFY_CMD || cfg.cmd || "";
  let spawnedChild = null;
  let reachable = await isReachable(url);
  if (!reachable && devCmd && !opts.noLaunch) {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const logFd = fs.openSync(LOG_FILE, "a");
    spawnedChild = spawn(devCmd, {
      cwd: ROOT,
      shell: true,
      detached: true,
      stdio: ["ignore", logFd, logFd],
    });
    spawnedChild.unref();
    const deadline = Date.now() + opts.timeoutMs;
    while (Date.now() < deadline) {
      if (await isReachable(url)) {
        reachable = true;
        break;
      }
      await sleep(300);
    }
    if (!reachable) {
      const tail = readLogTail();
      console.error(`FAIL  ${label} — timed out waiting for ${url} after launching '${devCmd}'`);
      if (tail) console.error(tail);
      if (spawnedChild?.pid) stopPid(spawnedChild.pid);
      process.exit(1);
    }
  } else if (!reachable) {
    console.error(`FAIL  ${label} — ${url} is not reachable (start the server or omit --no-launch).`);
    process.exit(1);
  }
  return { url, spawnedChild };
}

function parseAriaArgs(rest) {
  const opts = {
    url: null,
    role: null,
    name: null,
    out: null,
    snapshot: false,
    waitMs: 800,
    timeoutMs: 30000,
    noLaunch: false,
    allowConsoleErrors: false,
    fullPage: true,
  };
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a === "--role") opts.role = rest[++i] ?? null;
    else if (a === "--name" || a === "--accessible-name") opts.name = rest[++i] ?? null;
    else if (a === "--out") opts.out = rest[++i] ?? null;
    else if (a === "--snapshot") opts.snapshot = true;
    else if (a === "--wait") opts.waitMs = Number(rest[++i] ?? 800);
    else if (a === "--timeout") opts.timeoutMs = Number(rest[++i] ?? 30000);
    else if (a === "--no-launch") opts.noLaunch = true;
    else if (a === "--allow-console-errors") opts.allowConsoleErrors = true;
    else if (a === "--no-full-page") opts.fullPage = false;
    else if (!a.startsWith("-") && !opts.url) opts.url = a;
  }
  return opts;
}

async function getAriaSnapshotText(page) {
  const body = page.locator("body");
  if (typeof body.ariaSnapshot === "function") {
    return await body.ariaSnapshot();
  }
  if (page.accessibility && typeof page.accessibility.snapshot === "function") {
    const tree = await page.accessibility.snapshot();
    return JSON.stringify(tree ?? {}, null, 2);
  }
  throw new Error("installed Playwright version does not expose ariaSnapshot() or accessibility.snapshot()");
}

async function snapshot(rest) {
  const opts = parseAriaArgs(rest);
  const cfg = await readVerifyConfig();
  const pw = resolvePlaywright();
  if (!pw) {
    console.error("FAIL  snapshot — Playwright is required for accessibility snapshots.");
    console.error("      Install Playwright (`npm i -D playwright && npx playwright install chromium`).");
    process.exit(1);
  }
  const evidenceRel =
    typeof cfg.evidenceDir === "string" && cfg.evidenceDir.trim()
      ? cfg.evidenceDir.trim().replace(/\\/g, "/").replace(/\/+$/, "")
      : ".guardrails/evidence";
  const evidenceAbs = path.resolve(ROOT, evidenceRel);
  const { url, spawnedChild } = await resolveLiveUrlAndServer(opts, cfg, "snapshot");
  let browser = null;
  try {
    browser = await pw.chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(url, { waitUntil: "networkidle", timeout: opts.timeoutMs });
    if (opts.waitMs > 0) await page.waitForTimeout(opts.waitMs);
    const ariaText = await getAriaSnapshotText(page);
    if (opts.out) {
      fs.mkdirSync(evidenceAbs, { recursive: true });
      const target = path.isAbsolute(opts.out) ? opts.out : path.join(evidenceAbs, opts.out);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, ariaText + "\n");
      const rel = path.relative(ROOT, target).split(path.sep).join("/");
      console.log(`PASS  snapshot — ${rel} (engine=${pw.name}, url=${url})`);
    } else {
      console.log(`PASS  snapshot — url=${url} (engine=${pw.name})`);
      console.log(ariaText);
    }
  } finally {
    if (browser) await browser.close();
    if (spawnedChild?.pid) stopPid(spawnedChild.pid);
  }
}

async function ariaClick(rest) {
  const opts = parseAriaArgs(rest);
  if (!opts.name && !opts.role) {
    console.error("FAIL  aria-click — pass --accessible-name <label> (and optionally --role <role>).");
    console.error('      Example: node scripts/verify.mjs --aria-click --accessible-name "Settings" --snapshot');
    process.exit(2);
  }
  const cfg = await readVerifyConfig();
  const pw = resolvePlaywright();
  if (!pw) {
    console.error("FAIL  aria-click — Playwright is required for semantic aria-click.");
    console.error("      Install Playwright (`npm i -D playwright && npx playwright install chromium`).");
    process.exit(1);
  }
  const evidenceRel =
    typeof cfg.evidenceDir === "string" && cfg.evidenceDir.trim()
      ? cfg.evidenceDir.trim().replace(/\\/g, "/").replace(/\/+$/, "")
      : ".guardrails/evidence";
  const evidenceAbs = path.resolve(ROOT, evidenceRel);
  const failOnError = !opts.allowConsoleErrors && cfg.failOnConsoleError !== false;
  const { url, spawnedChild } = await resolveLiveUrlAndServer(opts, cfg, "aria-click");
  let browser = null;
  try {
    browser = await pw.chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const pageErrors = [];
    const consoleErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err?.message || String(err)));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    await page.goto(url, { waitUntil: "networkidle", timeout: opts.timeoutMs });
    if (opts.waitMs > 0) await page.waitForTimeout(opts.waitMs);

    const locator = opts.role
      ? page.getByRole(opts.role, opts.name ? { name: opts.name, exact: true } : undefined)
      : page.getByLabel(opts.name, { exact: true }).or(page.getByRole("button", { name: opts.name, exact: true })).or(page.getByRole("link", { name: opts.name, exact: true })).or(page.getByText(opts.name, { exact: true }));
    const count = await locator.count();
    if (count === 0) {
      console.error(
        `FAIL  aria-click — no element matched ${opts.role ? `role=${opts.role} ` : ""}name=${JSON.stringify(opts.name)} at ${url}. Run --snapshot to inspect accessible names.`,
      );
      process.exit(1);
    }
    if (count > 1) {
      console.error(
        `FAIL  aria-click — matched ${count} elements for ${opts.role ? `role=${opts.role} ` : ""}name=${JSON.stringify(opts.name)}; pass --role <role> to disambiguate.`,
      );
      process.exit(1);
    }
    await locator.first().click({ timeout: opts.timeoutMs });
    if (opts.waitMs > 0) await page.waitForTimeout(opts.waitMs);

    const targetDesc = `${opts.role ? `role=${opts.role} ` : ""}name=${JSON.stringify(opts.name)}`;
    const errors = [...pageErrors, ...consoleErrors];
    if (opts.out) {
      const outFile = resolveOutputPng(opts.out, evidenceAbs);
      await page.screenshot({ path: outFile, fullPage: opts.fullPage });
      const rel = path.relative(ROOT, outFile).split(path.sep).join("/");
      console.log(`PASS  aria-click — clicked ${targetDesc} -> ${rel}`);
    } else {
      console.log(`PASS  aria-click — clicked ${targetDesc} at ${page.url()}`);
    }
    if (opts.snapshot) {
      const ariaText = await getAriaSnapshotText(page);
      console.log(ariaText);
    }
    if (errors.length && failOnError) {
      console.error(`FAIL  aria-click — runtime error(s) after click: ${errors.join(" | ")}`);
      process.exit(1);
    }
  } finally {
    if (browser) await browser.close();
    if (spawnedChild?.pid) stopPid(spawnedChild.pid);
  }
}

async function fuzz(rest) {
  const cfg = await readVerifyConfig();
  const evidenceRel =
    typeof cfg.evidenceDir === "string" && cfg.evidenceDir.trim()
      ? cfg.evidenceDir.trim().replace(/\\/g, "/").replace(/\/+$/, "")
      : ".guardrails/evidence";
  const evidenceAbs = path.resolve(ROOT, evidenceRel);
  const urlArg = rest.find((a) => !a.startsWith("-")) ?? null;
  const state = readState();
  const url = urlArg || process.env.VERIFY_URL || state?.url || cfg.url || "http://127.0.0.1:5173";
  const fuzzCmd = process.env.VERIFY_FUZZ_CMD || cfg.fuzzCmd || "";
  if (!fuzzCmd) {
    console.error("FAIL  fuzz — no verify.fuzzCmd configured in guard.config.mjs (and VERIFY_FUZZ_CMD is unset).");
    console.error("      Configure an exploratory property-testing runner such as Bombadil (https://github.com/antithesishq/bombadil).");
    process.exit(1);
  }
  fs.mkdirSync(evidenceAbs, { recursive: true });
  const res = spawnSync(fuzzCmd, {
    cwd: ROOT,
    shell: true,
    encoding: "utf8",
    env: { ...process.env, VERIFY_URL: url, VERIFY_EVIDENCE_DIR: evidenceAbs },
  });
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  if (res.status !== 0) {
    console.error(`FAIL  fuzz — custom fuzzCmd exited with status ${res.status ?? "unknown"}`);
    process.exit(1);
  }
  console.log(`PASS  fuzz — ${fuzzCmd} (engine=fuzzCmd, url=${url})`);
}

function evidence() {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = path.join(EVIDENCE_DIR, `run-${stamp}.txt`);
  const state = readState();
  const body = [
    `timestamp: ${new Date().toISOString()}`,
    `url: ${state?.url ?? "not-launched"}`,
    `pid: ${state?.pid ?? "none"}`,
    `note: replace with real Playwright screenshot / API trace paths from create-verification-skill`,
  ].join("\n");
  fs.writeFileSync(target, body + "\n");
  console.log(`Evidence written: ${target}`);
}

function cleanup() {
  const state = readState();
  if (!state?.pid) {
    console.log("No managed verify process recorded.");
    return;
  }
  if (pidAlive(state.pid)) {
    stopPid(state.pid);
    console.log(`Stopped managed verify process group pid=${state.pid}`);
  } else {
    console.log(`Managed pid=${state.pid} was not running.`);
  }
  fs.rmSync(STATE_FILE, { force: true });
}

if (cmd === "--doctor") doctor();
else if (cmd === "--launch") {
  launch().catch((err) => {
    console.error("FAIL  launch —", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
else if (cmd === "--screenshot") {
  screenshot(args.slice(1)).catch((err) => {
    console.error("FAIL  screenshot —", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
} else if (cmd === "--snapshot") {
  snapshot(args.slice(1)).catch((err) => {
    console.error("FAIL  snapshot —", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
} else if (cmd === "--aria-click") {
  ariaClick(args.slice(1)).catch((err) => {
    console.error("FAIL  aria-click —", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
} else if (cmd === "--fuzz") {
  fuzz(args.slice(1)).catch((err) => {
    console.error("FAIL  fuzz —", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
} else if (cmd === "--evidence") evidence();
else if (cmd === "--cleanup") cleanup();
else {
  console.error("Usage: node scripts/verify.mjs [--doctor | --launch | --screenshot [url] [--out <name.png>] [--wait <ms>] [--timeout <ms>] [--no-full-page] [--no-launch] [--allow-console-errors] | --snapshot [url] [--out <name.txt>] [--no-launch] | --aria-click [--role <role>] --accessible-name <label> [--snapshot] [--out <name.png>] [--no-launch] | --fuzz [url] | --evidence | --cleanup]");
  process.exit(2);
}
