// macOS input driver: cliclick for the pointer, AppleScript for keys and text.
// Needs Accessibility + Screen Recording permission for the app that runs it.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const CLICLICK = () => process.env.FREEBUFF_USE_CLICLICK || "cliclick";
const osa = (script) => run("osascript", ["-e", script]);

const KEYCODES = {
  Enter: 36, Return: 36, Tab: 48, Space: 49, Backspace: 51, Delete: 117,
  Escape: 53, Left: 123, Right: 124, Down: 125, Up: 126, Home: 115, End: 119,
  PageUp: 116, PageDown: 121, Meta: 55, Shift: 56, Alt: 58, Control: 59,
};

export class MacDesktop {
  name = "macos";

  async size() {
    const { stdout } = await osa(
      'tell application "Finder" to get bounds of window of desktop',
    );
    const [x1, y1, x2, y2] = stdout.trim().split(",").map(Number);
    return { width: x2 - x1, height: y2 - y1 };
  }

  async #mods(keys, fn) {
    for (const key of keys) await run(CLICLICK(), [`kd:${key.toLowerCase()}`]);
    try {
      return await fn();
    } finally {
      for (const key of [...keys].reverse()) await run(CLICLICK(), [`ku:${key.toLowerCase()}`]).catch(() => {});
    }
  }

  async click(x, y, button = "left", keys = []) {
    await this.#mods(keys, () => run(CLICLICK(), [`${button === "right" ? "rc" : "c"}:${x},${y}`]));
  }

  async doubleClick(x, y, keys = []) {
    await this.#mods(keys, () => run(CLICLICK(), [`dc:${x},${y}`]));
  }

  async move(x, y) {
    await run(CLICLICK(), [`m:${x},${y}`]);
  }

  async drag(path, keys = []) {
    if (path.length < 2) throw new RangeError("drag needs at least two points");
    await this.#mods(keys, async () => {
      await run(CLICLICK(), [`dd:${path[0][0]},${path[0][1]}`]);
      for (const [x, y] of path.slice(1)) await run(CLICLICK(), [`dm:${x},${y}`]);
      await run(CLICLICK(), ["du:" + path[path.length - 1].join(",")]);
    });
  }

  async scroll(x, y, deltaX, deltaY) {
    await this.move(x, y);
    const steps = Math.max(1, Math.round(Math.abs(deltaY) / 240));
    const key = deltaY < 0 ? KEYCODES.PageUp : KEYCODES.PageDown;
    for (let i = 0; i < steps; i += 1) await osa(`tell application "System Events" to key code ${key}`);
  }

  async type(text) {
    if (!text) return;
    const escaped = JSON.stringify(text).replace(/\\"/g, '\\"');
    await osa(`tell application "System Events" to keystroke ${escaped}`);
  }

  async keypress(combo) {
    const parts = combo.split("+");
    const key = parts.pop();
    const modifiers = parts.map((m) => `{${m === "Control" ? "control" : m === "Alt" ? "option" : m === "Meta" ? "command" : m.toLowerCase()} down}`);
    const prefix = modifiers.length ? `using {${parts.map((m) => (m === "Control" ? "control" : m === "Alt" ? "option" : m === "Meta" ? "command" : m.toLowerCase())).join(", ")} down}` : "";
    const code = KEYCODES[key];
    if (code !== undefined) {
      await osa(`tell application "System Events" to key code ${code}${prefix ? ` ${prefix}` : ""}`);
      return;
    }
    await osa(`tell application "System Events" to keystroke "${key}"${prefix ? ` ${prefix}` : ""}`);
  }

  async wait(ms) {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }
}
