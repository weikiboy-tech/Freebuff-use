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
    show: false,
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
  state.overlay.once("ready-to-show", () => {
    if (flag("headless")) state.overlay.hide();
    else state.overlay.showInactive();
  });
  state.overlay.loadFile(path.join(__dirname, "overlay.html"));
  return state.overlay;
}

let decorations = [];
let cursorBadge = null;
let cursorTimer = null;

// A glowing frame on every display: the "Freebuff is using this computer" ring.
function createDecorations() {
  if (flag("headless")) return;
  for (const display of screen.getAllDisplays()) {
    const win = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      webPreferences: { contextIsolation: true },
    });
    win.setAlwaysOnTop(true, "screen-saver");
    win.setIgnoreMouseEvents(true, { forward: true });
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.loadFile(path.join(__dirname, "decor.html"));
    win.once("ready-to-show", () => { if (!win.isDestroyed()) win.showInactive(); });
    decorations.push(win);
  }
}

// The badge that rides along with the pointer while the agent works.
function createCursorBadge() {
  if (flag("headless")) return;
  cursorBadge = new BrowserWindow({
    width: 52,
    height: 52,
    frame: false,
    transparent: true,
    resizable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    alwaysOnTop: true,
  });
  cursorBadge.setAlwaysOnTop(true, "screen-saver");
  cursorBadge.setIgnoreMouseEvents(true);
  cursorBadge.loadFile(path.join(__dirname, "cursor.html"));
  cursorBadge.once("ready-to-show", () => {
    if (!cursorBadge || cursorBadge.isDestroyed()) return;
    cursorBadge.showInactive();
    cursorTimer = setInterval(() => {
      if (!cursorBadge || cursorBadge.isDestroyed()) return;
      const point = screen.getCursorScreenPoint();
      const area = screen.getDisplayNearestPoint(point).bounds;
      const x = Math.min(point.x + 16, area.x + area.width - 56);
      const y = Math.min(point.y + 16, area.y + area.height - 56);
      cursorBadge.setPosition(Math.max(area.x, x), Math.max(area.y, y));
    }, 40);
  });
}

function clearDecorations() {
  if (cursorTimer) clearInterval(cursorTimer);
  cursorTimer = null;
  if (cursorBadge && !cursorBadge.isDestroyed()) cursorBadge.destroy();
  cursorBadge = null;
  for (const win of decorations) if (!win.isDestroyed()) win.destroy();
  decorations = [];
}

function update(payload) {
  if (state.overlay && !state.overlay.isDestroyed()) state.overlay.webContents.send("state", payload);
}

function stop(reason) {
  if (state.stopped) return;
  state.stopped = true;
  state.controller.abort();
  state.controller = new AbortController();
  clearDecorations();
  log(`stopped (${reason})`);
  update({ phase: "stopped", reason, step: state.step });
  // The human took the computer back: end the run, do not linger.
  setTimeout(() => app.exit(2), 400);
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

// A screenshot is the fallback, not the default: only when the accessibility
// tree is too thin to act on, and always downscaled so it stays cheap.
const SHOT_MODE = () => {
  const mode = flag("screenshots");
  return typeof mode === "string" ? mode : "fallback";
};
const FALLBACK_MIN = () => Number(flag("fallback-min") ?? 5);

async function captureSmall() {
  const display = screen.getPrimaryDisplay();
  const { width, height } = display.size;
  const scale = Math.min(1, 1280 / Math.max(width, 1));
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width: Math.round(width * scale), height: Math.round(height * scale) },
  });
  if (!sources.length) throw new Error("no screen source available");
  return sources[0].thumbnail.toJPEG(62);
}

async function main() {
  const { createDesktop } = await import("../src/desktop/index.mjs");
  const { executeActions, describeAction } = await import("../src/actions.mjs");
  const { findElement, elementCenter, closestNames } = await import("../src/screen/view.mjs");

  const driver = createDesktop();
  let lastView = null;
  const observeOptions = {
    process: typeof flag("observe-process") === "string" ? flag("observe-process") : "",
    title: typeof flag("observe-title") === "string" ? flag("observe-title") : "",
  };
  const observe = async (options = {}) => {
    if (typeof driver.observe !== "function") throw new Error("observing the screen is only implemented on Windows so far");
    lastView = await driver.observe({ ...observeOptions, ...options });
    const named = (lastView.elements ?? []).filter((e) => (e.name || e.value || "").trim() !== "").length;
    const mode = SHOT_MODE();
    const wantsShot = mode === "always" || (mode === "fallback" && named < FALLBACK_MIN());
    if (wantsShot) {
      try {
        const jpeg = await captureSmall();
        lastView.fallbackImage = jpeg.toString("base64");
        log("observe: " + named + " named elements, screenshot attached (" + Math.round(jpeg.length / 1024) + " KB jpeg)");
      } catch (error) {
        log("observe: " + named + " named elements, screenshot failed: " + error.message);
      }
    } else {
      log("observe: " + named + " named elements, no screenshot needed");
    }
    return lastView;
  };
  const clickElement = async ({ name, index } = {}) => {
    const view = lastView ?? (await observe());
    const element = findElement(view, { name, index });
    if (!element) {
      const near = closestNames(view, name).map((n) => JSON.stringify(n)).join(", ");
      throw new Error("no element matches " + JSON.stringify(name ?? index) + (near ? "; closest names: " + near : "; this window exposes no such name"));
    }
    const center = elementCenter(element);
    if (!center) throw new Error("that element has no usable rectangle");
    return driver.click(center.x, center.y);
  };
  const computer = {
    observe,
    clickElement,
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
  createDecorations();
  createCursorBadge();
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
        onAction: async (action) => {
          if (state.stopped) {
            const error = new Error("stopped by the human");
            error.name = "AbortedError";
            throw error;
          }
          log(`action ${describeAction(action)}`);
        },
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
