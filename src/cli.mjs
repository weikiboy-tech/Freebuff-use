#!/usr/bin/env node
// freebuff-use - desktop computer use, launched through Electron so the overlay
// and Escape stop always exist while the agent works.
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAIN = path.join(ROOT, "electron", "main.cjs");

const HELP = `freebuff-use - let an agent use this computer

  freebuff-use run "open the settings and turn on dark mode"
      Drives the whole desktop. An overlay shows "Freebuff is using your
      computer"; press Escape or hit Stop to take control back.

  freebuff-use act '<json actions>'
      Execute one action batch without a model (testing, scripted demos).

  freebuff-use see [--process chrome] [--json]
      Print what the agent sees: the accessibility tree of a window - window
      title, every named control, roles, values and rectangles. No screenshots.

  freebuff-use doctor
      Check platform, driver, permissions and API key.

Options: --model, --max-steps, --screenshots fallback|always|never
         --fallback-min N, --process NAME, --title TEXT
         --headless (the "Freebuff is using your computer" indicator is only
         hidden together with --acknowledge-safety)
`;

const argv = process.argv.slice(2);
const command = argv.shift() ?? "help";
const flags = {};
const words = [];
for (let i = 0; i < argv.length; i += 1) {
  const token = argv[i];
  if (token === "--acknowledge-safety" || token === "--headless" || token === "--json") flags[token.slice(2)] = true;
  else if (token.startsWith("--")) flags[token.slice(2)] = argv[++i];
  else words.push(token);
}

async function electronBinary() {
  const mod = await import("electron");
  const binary = mod.default;
  if (typeof binary !== "string") throw new Error("electron is not installed (npm install)");
  return binary;
}

// Which window the agent should look at and act in.
function windowFlags(flags) {
  const extra = [];
  if (flags.process) extra.push("--observe-process", String(flags.process));
  if (flags.title) extra.push("--observe-title", String(flags.title));
  if (flags.screenshots) extra.push("--screenshots", String(flags.screenshots));
  if (flags["fallback-min"]) extra.push("--fallback-min", String(flags["fallback-min"]));
  return extra;
}

function launch(extra) {
  return new Promise(async (resolve, reject) => {
    let binary;
    try {
      binary = await electronBinary();
    } catch (error) {
      return reject(error);
    }
    const child = spawn(binary, ["--no-sandbox", MAIN, ...extra], { stdio: "inherit", env: process.env });
    child.on("exit", (code) => resolve(code ?? 1));
    child.on("error", reject);
  });
}

async function doctor() {
  const report = { platform: process.platform, node: process.version, display: process.env.DISPLAY ?? null, apiKey: Boolean(process.env.OPENAI_API_KEY), driver: null, details: [] };
  try {
    const { createDesktop } = await import("./desktop/index.mjs");
    const driver = createDesktop();
    report.driver = driver.name;
    report.details.push(`screen ${JSON.stringify(await driver.size())}`);
    if (process.platform === "linux") {
      try { await run("xdotool", ["version"]); report.details.push("xdotool ok"); }
      catch { report.details.push("xdotool missing: install it (apt install xdotool)"); }
    }
  } catch (error) {
    report.details.push(`driver failed: ${error.message}`);
  }
  console.log(JSON.stringify(report, null, 2));
  return report.driver ? 0 : 1;
}

async function main() {
  if (command === "help" || flags.help) return console.log(HELP);
  if (command === "doctor") return process.exit(await doctor());
  if (command === "act") {
    const actions = words.join(" ");
    if (!actions) throw new Error("act needs a JSON action array");
    return process.exit(await launch(["--actions", actions, ...(flags.headless ? ["--headless"] : []), ...(flags["shot-out"] ? ["--shot-out", String(flags["shot-out"])] : []), ...windowFlags(flags)]));
  }
  if (command === "see") {
    const { createDesktop } = await import("./desktop/index.mjs");
    const { renderView } = await import("./screen/view.mjs");
    const driver = createDesktop();
    if (typeof driver.observe !== "function") throw new Error("see is only implemented on Windows so far");
    const limit = Number(flags.max ?? 260);
    const view = await driver.observe({ process: flags.process ?? "", title: flags.title ?? "", max: limit });
    if (flags.json) {
      console.log(JSON.stringify(view, null, 2));
      return process.exit(0);
    }
    console.log(renderView(view, { max: limit }));
    return process.exit(0);
  }
  if (command === "run") {
    const task = words.join(" ").trim();
    if (!task) throw new Error("run needs a task");
    if (!process.env.OPENAI_API_KEY) throw new Error("set OPENAI_API_KEY first (see .env.example)");
    const extra = ["--task", task];
    if (flags.model) extra.push("--model", String(flags.model));
    if (flags["max-steps"]) extra.push("--max-steps", String(flags["max-steps"]));
    if (flags["acknowledge-safety"]) extra.push("--acknowledge-safety");
    if (flags.headless) extra.push("--headless");
    extra.push(...windowFlags(flags));
    return process.exit(await launch(extra));
  }
  console.log(HELP);
}

main().catch((error) => {
  console.error(`error: ${error.message}`);
  process.exit(1);
});
