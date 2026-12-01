// Windows input driver: user32 through a small PowerShell interop shim.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);

const PRELUDE = `Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class FB {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int d, IntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint f, IntPtr e);
}
"@
`;

const VK = {
  Enter: 0x0d, Return: 0x0d, Tab: 0x09, Space: 0x20, Backspace: 0x08, Delete: 0x2e,
  Escape: 0x1b, Up: 0x26, Down: 0x28, Left: 0x25, Right: 0x27, Home: 0x24, End: 0x23,
  PageUp: 0x21, PageDown: 0x22, Control: 0x11, Shift: 0x10, Alt: 0x12, Meta: 0x5b, CapsLock: 0x14,
};

function vk(key) {
  if (VK[key] !== undefined) return VK[key];
  if (/^[A-Z0-9]$/.test(key)) return key.charCodeAt(0);
  if (key.length === 1) return key.toUpperCase().charCodeAt(0);
  throw new Error(`unsupported key: ${key}`);
}

const LEFT_DOWN = 0x0002;
const LEFT_UP = 0x0004;
const WHEEL = 0x0800;
const KEY_UP = 0x0002;

export class WindowsDesktop {
  name = "windows";

  async #ps(body) {
    await run("powershell", ["-NoProfile", "-NonInteractive", "-Command", PRELUDE + body], { maxBuffer: 8 * 1024 * 1024 });
  }

  async size() {
    const { stdout } = await run("powershell", [
      "-NoProfile",
      "-Command",
      "Add-Type -AssemblyName System.Windows.Forms; $s=[System.Windows.Forms.SystemInformation]::VirtualScreen; \"$($s.Width) $($s.Height)\"",
    ]);
    const [width, height] = stdout.trim().split(/\s+/).map(Number);
    return { width, height };
  }

  async #down(x, y) {
    await this.#ps(`[FB]::SetCursorPos(${Math.round(x)},${Math.round(y)});[FB]::mouse_event(${LEFT_DOWN},0,0,0,[IntPtr]::Zero);`);
  }

  async #up() {
    await this.#ps(`[FB]::mouse_event(${LEFT_UP},0,0,0,[IntPtr]::Zero);`);
  }

  async #withKeys(keys, fn) {
    for (const key of keys) await this.#ps(`[FB]::keybd_event(${vk(key)},0,0,[IntPtr]::Zero);`);
    try {
      return await fn();
    } finally {
      for (const key of [...keys].reverse()) await this.#ps(`[FB]::keybd_event(${vk(key)},0,${KEY_UP},[IntPtr]::Zero);`);
    }
  }

  async click(x, y, button = "left", keys = []) {
    const flags = button === "right" ? [0x08, 0x10] : button === "middle" ? [0x20, 0x40] : [LEFT_DOWN, LEFT_UP];
    await this.#withKeys(keys, () =>
      this.#ps(`[FB]::SetCursorPos(${Math.round(x)},${Math.round(y)});[FB]::mouse_event(${flags[0]},0,0,0,[IntPtr]::Zero);[FB]::mouse_event(${flags[1]},0,0,0,[IntPtr]::Zero);`),
    );
  }

  async doubleClick(x, y, keys = []) {
    await this.#withKeys(keys, async () => {
      await this.#ps(`[FB]::SetCursorPos(${Math.round(x)},${Math.round(y)});`);
      await this.click(x, y, "left");
      await this.click(x, y, "left");
    });
  }

  async move(x, y) {
    await this.#ps(`[FB]::SetCursorPos(${Math.round(x)},${Math.round(y)});`);
  }

  async drag(path, keys = []) {
    if (path.length < 2) throw new RangeError("drag needs at least two points");
    await this.#withKeys(keys, async () => {
      await this.#down(path[0][0], path[0][1]);
      try {
        for (const [x, y] of path.slice(1)) await this.move(x, y);
      } finally {
        await this.#up();
      }
    });
  }

  async scroll(x, y, deltaX, deltaY) {
    await this.move(x, y);
    if (deltaY !== 0) {
      await this.#ps(`[FB]::mouse_event(${WHEEL},0,0,${Math.round(deltaY)},[IntPtr]::Zero);`);
    }
    if (deltaX !== 0) {
      await this.#ps(`[FB]::mouse_event(0x01000,0,0,${Math.round(deltaX)},[IntPtr]::Zero);`);
    }
  }

  async type(text) {
    if (!text) return;
    const escaped = text.replace(/[+^%~()[\]{}]/g, (c) => `{${c}}`).replace(/\n/g, "{ENTER}");
    await this.#ps(`Add-Type -AssemblyName System.Windows.Forms;[System.Windows.Forms.SendKeys]::SendWait(${JSON.stringify(escaped)});`);
  }

  async keypress(combo) {
    const parts = combo.split("+");
    const key = parts.pop();
    await this.#withKeys(parts, async () => {
      await this.#ps(`[FB]::keybd_event(${vk(key)},0,0,[IntPtr]::Zero);[FB]::keybd_event(${vk(key)},0,${KEY_UP},[IntPtr]::Zero);`);
    });
  }

  // Read the window as a UI Automation tree instead of a picture.
  async observe({ process = "", title = "", depth = 14, max = 700 } = {}) {
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "uia.ps1");
    const args = [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
      "-File", script, "-MaxDepth", String(depth), "-MaxNodes", String(max),
    ];
    if (process) args.push("-Process", process);
    if (title) args.push("-Title", title);
    const { stdout } = await run("powershell", args, { maxBuffer: 32 * 1024 * 1024 });
    const text = stdout.trim();
    if (!text) throw new Error("the accessibility query returned nothing");
    return JSON.parse(text);
  }
  async wait(ms) {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }
}
