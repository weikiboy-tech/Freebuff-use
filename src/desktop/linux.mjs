// Linux/X11 input driver. Uses xdotool; screen capture comes from the shell.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const BIN = () => process.env.FREEBUFF_USE_XDOTOOL || "xdotool";
const BUTTONS = { left: "1", middle: "2", right: "3" };

export class LinuxDesktop {
  name = "linux-x11";

  constructor({ display = process.env.DISPLAY } = {}) {
    this.display = display;
    this.env = { ...process.env, DISPLAY: display };
  }

  async #x(args) {
    const { stdout } = await run(BIN(), args, { env: this.env, maxBuffer: 8 * 1024 * 1024 });
    return stdout;
  }

  async size() {
    const out = await this.#x(["getdisplaygeometry"]);
    const [width, height] = out.trim().split(/\s+/).map(Number);
    return { width, height };
  }

  async #move(x, y) {
    await this.#x(["mousemove", "--sync", String(Math.round(x)), String(Math.round(y))]);
  }

  async #withKeys(keys, fn) {
    const held = [];
    try {
      for (const key of keys) {
        await this.#x(["keydown", key]);
        held.push(key);
      }
      return await fn();
    } finally {
      for (const key of held.reverse()) await this.#x(["keyup", key]).catch(() => {});
    }
  }

  async click(x, y, button = "left", keys = []) {
    await this.#move(x, y);
    await this.#withKeys(keys, () => this.#x(["click", BUTTONS[button] ?? "1"]));
  }

  async doubleClick(x, y, keys = []) {
    await this.#move(x, y);
    await this.#withKeys(keys, () => this.#x(["click", "--repeat", "2", "--delay", "90", "1"]));
  }

  async move(x, y) {
    await this.#move(x, y);
  }

  async drag(path, keys = []) {
    if (path.length < 2) throw new RangeError("drag needs at least two points");
    const [start, ...rest] = path;
    await this.#move(start[0], start[1]);
    await this.#withKeys(keys, async () => {
      await this.#x(["mousedown", "1"]);
      try {
        for (const point of rest) await this.#move(point[0], point[1]);
      } finally {
        await this.#x(["mouseup", "1"]);
      }
    });
  }

  async scroll(x, y, deltaX, deltaY) {
    await this.#move(x, y);
    const vertical = deltaY === 0 ? 0 : Math.max(1, Math.round(Math.abs(deltaY) / 120));
    const horizontal = deltaX === 0 ? 0 : Math.max(1, Math.round(Math.abs(deltaX) / 120));
    const button = deltaY < 0 ? "4" : "5";
    const side = deltaX < 0 ? "6" : "7";
    for (let i = 0; i < vertical; i += 1) await this.#x(["click", button]);
    for (let i = 0; i < horizontal; i += 1) await this.#x(["click", side]);
  }

  async type(text) {
    if (!text) return;
    await this.#x(["type", "--clearmodifiers", "--delay", "12", text]);
  }

  async keypress(combo) {
    await this.#x(["key", "--clearmodifiers", combo]);
  }

  async wait(ms) {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }
}
