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

// The indicator is the promise we make to the human: while this runs, the screen
// tells them so. It can only be hidden when that is asked for twice - --headless
// alone is not enough, because a silent hide is exactly how a run gets scary.
const hideIndicator = () => Boolean(flag("headless") && flag("acknowledge-safety"));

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
  // Resolve only once the pill is actually painted, so the first action never
  // runs before the human can see that the computer is being used.
  const painted = new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (!state.overlay || state.overlay.isDestroyed()) return resolve(null);
      if (hideIndicator()) {
        state.overlay.hide();
        log("indicator hidden: --headless and --acknowledge-safety were both passed");
      } else {
        state.overlay.showInactive();
        log("indicator on screen: the \"Freebuff is using your computer\" pill is visible");
      }
      resolve(state.overlay);
    };
    state.overlay.once("ready-to-show", finish);
    setTimeout(finish, 2500);
  });
  state.overlay.loadFile(path.join(__dirname, "overlay.html"));
  state.overlay.painted = painted;
  return state.overlay;
}

let decorations = [];
let cursorBadge = null;
let cursorTimer = null;

// A glowing frame on every display: the "Freebuff is using this computer" ring.
function createDecorations() {
  if (hideIndicator()) return Promise.resolve([]);
  const painted = [];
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
    painted.push(
      new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          if (!win.isDestroyed()) win.showInactive();
          resolve(win);
        };
        win.once("ready-to-show", finish);
        setTimeout(finish, 2500);
      }),
    );
    decorations.push(win);
  }
  return Promise.all(painted);
}

// The badge that rides along with the pointer while the agent works.
function createCursorBadge() {
  if (hideIndicator()) return;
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
  const { sameWindow, windowLabel, windowHandle, pointInRect, assertPointInWindow, isFocusSwitch } = await import("../src/screen/guard.mjs");

  const driver = createDesktop();
  let lastView = null;
  // The window the agent works in. Every input event is pinned to it.
  let pinned = null;
  const observeOptions = {
    process: typeof flag("observe-process") === "string" ? flag("observe-process") : "",
    title: typeof flag("observe-title") === "string" ? flag("observe-title") : "",
  };
  const target = () => lastView?.active ?? pinned ?? null;
  const canGuard = typeof driver.foregroundWindow === "function" && typeof driver.focusWindow === "function";

  const observe = async ({ capture = true, ...options } = {}) => {
    if (typeof driver.observe !== "function") throw new Error("observing the screen is only implemented on Windows so far");
    const current = target();
    const pinnedByFlag = Boolean(observeOptions.process || observeOptions.title);
    const hold = !pinnedByFlag && current && canGuard ? windowHandle(current) : null;
    if (hold !== null) {
      // The human may have raised another window while the agent was thinking.
      // Keep working in the window the agent is on, and say so out loud.
      try {
        const foreground = await driver.foregroundWindow();
        if (foreground?.hwnd && !sameWindow(foreground, current)) {
          log(`the foreground changed to ${windowLabel(foreground)}; bringing ${windowLabel(current)} back first`);
          await driver.focusWindow(current);
        }
      } catch (error) {
        log(`could not bring ${windowLabel(current)} back: ${error.message}`);
      }
    }
    // Never adopt a different window on our own: keep observing the one the run
    // is pinned to, so a stolen foreground can only make an action fail, not
    // redirect it.
    const viewOptions = hold !== null ? { ...options, hwnd: hold } : options;
    lastView = await driver.observe({ ...observeOptions, ...viewOptions });
    if (lastView?.active?.hwnd) {
      pinned = lastView.active;
      log(`target window: ${windowLabel(pinned)}`);
    }
    if (capture) {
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
    }
    return lastView;
  };

  const noteRefocus = (label, result) => {
    if (result?.refocused) log(`guard: the foreground had changed, brought the window back before the ${label}`);
    return result;
  };

  // Every input event is pinned to the observed window: the driver restores it
  // when it is not in front and refuses the event when that does not work.
  const withTarget = async (label, send) => {
    if (!target() && typeof driver.observe === "function") await observe({ capture: false });
    return noteRefocus(label, await send(target()));
  };

  // Only actions that are meant to move focus elsewhere (Alt+Tab, a click on
  // the taskbar) may do so; the agent then follows the window it landed in.
  const legitimatelyMovesFocus = (action) => {
    if (action.type === "keypress") return isFocusSwitch(String((action.keys ?? []).join("+")));
    if (action.type === "click" || action.type === "double_click") {
      const win = target();
      if (!win || !Array.isArray(win.rect)) return false;
      return !pointInRect({ x: Number(action.x), y: Number(action.y) }, win.rect, 2);
    }
    return false;
  };

  const afterAction = async (action) => {
    if (state.stopped || !canGuard) return;
    if (!legitimatelyMovesFocus(action)) return;
    try {
      const foreground = await driver.foregroundWindow();
      if (!foreground?.hwnd) return;
      const current = target();
      if (current && sameWindow(foreground, current)) return;
      pinned = foreground;
      if (lastView) lastView.active = foreground;
      log(`the agent moved to ${windowLabel(foreground)} itself; following that window`);
    } catch (error) {
      log(`could not read the foreground after ${action.type}: ${error.message}`);
    }
  };
  const clickElement = async ({ name, index } = {}) => {
    // Re-read the window right before clicking. Everything in the view was
    // measured a moment ago; acting on an old rectangle is exactly how a click
    // lands somewhere the agent never meant to touch.
    const view = await observe({ capture: false });
    const element = findElement(view, { name, index });
    if (!element) {
      const near = closestNames(view, name).map((n) => JSON.stringify(n)).join(", ");
      throw new Error("no element matches " + JSON.stringify(name ?? index) + (near ? "; closest names: " + near : "; this window exposes no such name"));
    }
    const center = elementCenter(element);
    if (!center) throw new Error("that element has no usable rectangle");
    assertPointInWindow(center, view.active, `the click on ${JSON.stringify(name ?? index)}`);
    const result = await driver.click(center.x, center.y, "left", [], { target: view.active });
    return noteRefocus("click", result);
  };
  const computer = {
    observe,
    clickElement,
    environment: driver.name,
    size: () => driver.size(),
    screenshot: captureScreen,
    click: (x, y, button, keys) => withTarget("click", (t) => driver.click(x, y, button, keys, { target: t })),
    doubleClick: (x, y, keys) => withTarget("double click", (t) => driver.doubleClick(x, y, keys, { target: t })),
    move: (...a) => driver.move(...a),
    drag: (path, keys) => withTarget("drag", (t) => driver.drag(path, keys, { target: t })),
    scroll: (x, y, deltaX, deltaY) => withTarget("scroll", (t) => driver.scroll(x, y, deltaX, deltaY, { target: t })),
    type: (text) => withTarget("type", (t) => driver.type(text, { target: t })),
    keypress: (combo) => {
      if (isFocusSwitch(combo)) {
        log(`key ${combo}: this one is meant to change the window, so the guard stays out of the way`);
        return driver.keypress(combo, {});
      }
      return withTarget("keypress", (t) => driver.keypress(combo, { target: t }));
    },
    wait: (...a) => driver.wait(...a),
  };

  const task = typeof flag("task") === "string" ? flag("task") : "";
  const script = typeof flag("actions") === "string" ? JSON.parse(flag("actions")) : null;

  const overlay = createOverlay();
  await createDecorations();
  if (overlay?.painted) await overlay.painted;
  createCursorBadge();
  app.on("web-contents-created", () => {});
  ipcMain.on("stop", () => stop("button"));

  const ok = globalShortcut.register("Escape", () => stop("escape"));
  if (!ok) log("global Escape shortcut unavailable, use the Stop button");

  state.task = task || "scripted run";
  update({ phase: "running", task: state.task, step: 0 });
  log(`indicator ${hideIndicator() ? "hidden by request" : "visible"}, platform=${driver.name}, task=${JSON.stringify(state.task)}`);

  try {
    // Pin the window the run starts in, before anything can move it.
    const willAct = script ? script.length > 0 : Boolean(task);
    if (willAct) await observe({ capture: false }).catch((error) => log("could not pin a starting window: " + error.message));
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
        afterAction,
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
        afterAction,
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
