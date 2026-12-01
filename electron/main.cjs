// Freebuff Use - desktop computer use with a visible overlay and Escape stop.
const path = require("node:path");
const { app, BrowserWindow, desktopCapturer, globalShortcut, screen, ipcMain } = require("electron");

const args = process.argv.slice(2);
const flag = (name) => {
  const hit = args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return undefined;
  if (hit.includes("=")) return hit.slice(hit.indexOf("=") + 1);
  const next = args[args.indexOf(hit) + 1];
  return next && !next.startsWith("--") ? next : true;
};

const state = { controller: new AbortController(), overlay: null, stopped: false, step: 0, task: "" };
const log = (...parts) => process.stderr.write(`[freebuff-use] ${parts.join(" ")}\n`);

function createOverlay() {
  const { width } = screen.getPrimaryDisplay().workAreaSize;
  state.overlay = new BrowserWindow({
    width: 520,
    height: 108,
    x: Math.round(width / 2 - 260),
    y: 18,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: true,
    hasShadow: false,
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true },
  });
  state.overlay.setAlwaysOnTop(true, "screen-saver");
  state.overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  state.overlay.loadFile(path.join(__dirname, "overlay.html"));
  if (flag("headless")) state.overlay.hide();
  return state.overlay;
}

function update(payload) {
  if (state.overlay && !state.overlay.isDestroyed()) state.overlay.webContents.send("state", payload);
}

function stop(reason) {
  if (state.stopped) return;
  state.stopped = true;
  state.controller.abort();
  state.controller = new AbortController();
  log(`stopped (${reason})`);
  update({ phase: "stopped", reason, step: state.step });
}

async function captureScreen() {
  const display = screen.getPrimaryDisplay();
  const { width, height } = display.size;
  const scale = display.scaleFactor || 1;
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width: Math.round(width * scale), height: Math.round(height * scale) },
  });
  if (!sources.length) throw new Error("no screen source available (grant Screen Recording permission)");
  return sources[0].thumbnail.toPNG();
}

async function main() {
  const { createDesktop } = await import("../src/desktop/index.mjs");
  const { executeActions, describeAction } = await import("../src/actions.mjs");

  const driver = createDesktop();
  const computer = {
    environment: driver.name,
    size: () => driver.size(),
    screenshot: captureScreen,
    click: (...a) => driver.click(...a),
    doubleClick: (...a) => driver.doubleClick(...a),
    move: (...a) => driver.move(...a),
    drag: (...a) => driver.drag(...a),
    scroll: (...a) => driver.scroll(...a),
    type: (...a) => driver.type(...a),
    keypress: (...a) => driver.keypress(...a),
    wait: (...a) => driver.wait(...a),
  };

  const task = typeof flag("task") === "string" ? flag("task") : "";
  const script = typeof flag("actions") === "string" ? JSON.parse(flag("actions")) : null;

  createOverlay();
  app.on("web-contents-created", () => {});
  ipcMain.on("stop", () => stop("button"));

  const ok = globalShortcut.register("Escape", () => stop("escape"));
  if (!ok) log("global Escape shortcut unavailable, use the Stop button");

  state.task = task || "scripted run";
  update({ phase: "running", task: state.task, step: 0 });
  log(`overlay ready, platform=${driver.name}, task=${JSON.stringify(state.task)}`);

  try {
    if (script) {
      update({ phase: "running", task: "scripted actions", step: 0 });
      await executeActions(computer, script, {
        onAction: async (action) => log(`action ${describeAction(action)}`),
      });
      if (flag("shot-out")) {
        const png = await captureScreen();
        const out = String(flag("shot-out"));
        require("node:fs").writeFileSync(out, png);
        log("wrote " + out + " (" + png.length + " bytes)");
      }
      update({ phase: "done", step: 0, summary: "scripted actions executed" });
      console.log(JSON.stringify({ ok: true, mode: "actions", platform: driver.name }));
    } else {
      const { runComputerUse } = await import("../src/loop.mjs");
      const result = await runComputerUse({
        task,
        computer,
        signal: state.controller.signal,
        maxSteps: Number(flag("max-steps") || 40),
        acknowledgeSafety: Boolean(flag("acknowledge-safety")),
        onStep: ({ step, summary }) => {
          state.step = step;
          log(`step ${step}: ${summary}`);
          update({ phase: "running", task: state.task, step, detail: summary });
        },
      });
      update({ phase: "done", step: result.steps, summary: result.text.slice(0, 200) });
      console.log(JSON.stringify({ ok: true, mode: "agent", platform: driver.name, steps: result.steps, text: result.text }));
    }
    setTimeout(() => app.exit(0), 600);
  } catch (error) {
    const aborted = state.stopped || error?.name === "AbortedError";
    log(`${aborted ? "aborted" : "failed"}: ${error?.message ?? error}`);
    update({ phase: aborted ? "stopped" : "error", step: state.step, error: error?.message ?? String(error) });
    console.log(JSON.stringify({ ok: false, aborted, platform: driver.name, error: error?.message ?? String(error) }));
    setTimeout(() => app.exit(aborted ? 2 : 1), 600);
  }
}

app.whenReady().then(main);
app.on("window-all-closed", (event) => event.preventDefault());
