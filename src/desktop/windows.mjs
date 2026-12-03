// Windows input driver: user32 through a small PowerShell interop shim.
//
// Every input event carries the window handle the agent observed. Right before
// the event is sent - inside the same PowerShell process, so the human cannot
// slip a window change in between - the driver checks that this window is in
// front, brings it back if it is not, and refuses the event when it still is
// not. A click can therefore never land in a window the agent did not mean.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WindowGuardError, windowHandle } from "../screen/guard.mjs";

const run = promisify(execFile);

const PRELUDE = `Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class FB {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int d, IntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint f, IntPtr e);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern IntPtr SetFocus(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr h, bool alt);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

function Get-FbWindowInfo([IntPtr]$h) {
  $wpid = 0
  [void][FB]::GetWindowThreadProcessId($h, [ref]$wpid)
  $p = Get-Process -Id $wpid -ErrorAction SilentlyContinue
  $sb = New-Object System.Text.StringBuilder 512
  [void][FB]::GetWindowText($h, $sb, 512)
  $r = New-Object FB+RECT
  [void][FB]::GetWindowRect($h, [ref]$r)
  return [ordered]@{
    hwnd    = [int64]$h
    pid     = [int]$wpid
    process = $(if ($p) { $p.ProcessName } else { "" })
    title   = $sb.ToString()
    rect    = @([int]$r.Left, [int]$r.Top, [int]($r.Right - $r.Left), [int]($r.Bottom - $r.Top))
    foreground = ([FB]::GetForegroundWindow() -eq $h)
  }
}

# Windows only lets the foreground process call SetForegroundWindow. Attaching
# this thread to the foreground thread (the documented workaround), and, if that
# is not enough, a synthetic Alt press, lifts that restriction.
function Set-FbForeground([IntPtr]$h) {
  if (-not [FB]::IsWindow($h)) { return $false }
  if ([FB]::GetForegroundWindow() -eq $h) { return $true }
  if ([FB]::IsIconic($h)) { [void][FB]::ShowWindow($h, 9) } else { [void][FB]::ShowWindow($h, 5) }

  $fgPid = 0
  $hPid = 0
  $fgThread = [FB]::GetWindowThreadProcessId([FB]::GetForegroundWindow(), [ref]$fgPid)
  $hThread = [FB]::GetWindowThreadProcessId($h, [ref]$hPid)
  $ourThread = [FB]::GetCurrentThreadId()
  $attached = New-Object System.Collections.ArrayList
  foreach ($t in @($fgThread, $hThread)) {
    if ($t -ne 0 -and $t -ne $ourThread -and -not $attached.Contains($t)) {
      if ([FB]::AttachThreadInput($ourThread, $t, $true)) { [void]$attached.Add($t) }
    }
  }
  try {
    [void][FB]::BringWindowToTop($h)
    [void][FB]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, 0, 0, 0x0001 -bor 0x0002 -bor 0x0040)
    [void][FB]::SetForegroundWindow($h)
    [void][FB]::SetFocus($h)
    if ([FB]::GetForegroundWindow() -ne $h) {
      [FB]::keybd_event(0x12, 0, 0, [IntPtr]::Zero)
      [FB]::keybd_event(0x12, 0, 2, [IntPtr]::Zero)
      [void][FB]::SetForegroundWindow($h)
    }
    if ([FB]::GetForegroundWindow() -ne $h) { [FB]::SwitchToThisWindow($h, $true) }
  } finally {
    foreach ($t in $attached) { [void][FB]::AttachThreadInput($ourThread, $t, $false) }
  }
  Start-Sleep -Milliseconds 80
  return ([FB]::GetForegroundWindow() -eq $h)
}

# The one primitive every input event goes through: "is this still my window?"
function Assert-FbForeground([IntPtr]$h) {
  if (-not [FB]::IsWindow($h)) { throw "FB_GUARD: the target window is gone; nothing was sent" }
  if ([FB]::GetForegroundWindow() -eq $h) { return }
  $null = Set-FbForeground $h
  if ([FB]::GetForegroundWindow() -ne $h) {
    throw "FB_GUARD: another window stays in front; nothing was sent"
  }
  Write-Output "FB_REFOCUSED"
}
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

// The guard fragment for one input event. Empty when there is no target yet:
// callers always observe first, so that is only the scripted-demo case.
function guard(target) {
  const hwnd = windowHandle(target);
  return hwnd === null ? "" : `Assert-FbForeground ${hwnd};`;
}

function refocused(stdout) {
  return typeof stdout === "string" && stdout.includes("FB_REFOCUSED");
}

export class WindowsDesktop {
  name = "windows";

  async #ps(body) {
    try {
      const { stdout } = await run("powershell", ["-NoProfile", "-NonInteractive", "-Command", PRELUDE + body], {
        maxBuffer: 8 * 1024 * 1024,
      });
      return stdout;
    } catch (error) {
      const text = `${error?.stderr ?? ""}\n${error?.stdout ?? ""}\n${error?.message ?? ""}`;
      const marker = text.match(/FB_GUARD: ([^\r\n]+)/);
      if (marker) throw new WindowGuardError(marker[1].trim());
      throw error;
    }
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

  // Which window is in front right now, as the guard sees it.
  async foregroundWindow() {
    const stdout = await this.#ps("Get-FbWindowInfo ([FB]::GetForegroundWindow()) | ConvertTo-Json -Compress;");
    return JSON.parse(String(stdout).trim().split("\n").pop());
  }

  // Bring an observed window back to the front without sending any input.
  async focusWindow({ hwnd } = {}) {
    const handle = windowHandle({ hwnd });
    if (handle === null) throw new WindowGuardError("cannot focus a window without a handle");
    const stdout = await this.#ps(`Assert-FbForeground ${handle}; Get-FbWindowInfo ${handle} | ConvertTo-Json -Compress;`);
    return { refocused: refocused(stdout), window: JSON.parse(String(stdout).trim().split("\n").pop()) };
  }

  async click(x, y, button = "left", keys = [], { target } = {}) {
    const flags = button === "right" ? [0x08, 0x10] : button === "middle" ? [0x20, 0x40] : [LEFT_DOWN, LEFT_UP];
    const stdout = await this.#withKeys(keys, () =>
      this.#ps(`${guard(target)}[FB]::SetCursorPos(${Math.round(x)},${Math.round(y)});[FB]::mouse_event(${flags[0]},0,0,0,[IntPtr]::Zero);[FB]::mouse_event(${flags[1]},0,0,0,[IntPtr]::Zero);`),
    );
    return { refocused: refocused(stdout) };
  }

  async doubleClick(x, y, keys = [], { target } = {}) {
    const stdout = await this.#withKeys(keys, () =>
      this.#ps(
        `${guard(target)}[FB]::SetCursorPos(${Math.round(x)},${Math.round(y)});` +
          `[FB]::mouse_event(${LEFT_DOWN},0,0,0,[IntPtr]::Zero);[FB]::mouse_event(${LEFT_UP},0,0,0,[IntPtr]::Zero);` +
          `[FB]::mouse_event(${LEFT_DOWN},0,0,0,[IntPtr]::Zero);[FB]::mouse_event(${LEFT_UP},0,0,0,[IntPtr]::Zero);`,
      ),
    );
    return { refocused: refocused(stdout) };
  }

  async move(x, y) {
    await this.#ps(`[FB]::SetCursorPos(${Math.round(x)},${Math.round(y)});`);
  }

  async #moveTo(x, y) {
    await this.#ps(`[FB]::SetCursorPos(${Math.round(x)},${Math.round(y)});`);
  }

  async drag(path, keys = [], { target } = {}) {
    if (path.length < 2) throw new RangeError("drag needs at least two points");
    let guarded = "";
    await this.#withKeys(keys, async () => {
      // Guard once, at the grab: everything after it belongs to the same drag.
      guarded = await this.#ps(
        `${guard(target)}[FB]::SetCursorPos(${Math.round(path[0][0])},${Math.round(path[0][1])});[FB]::mouse_event(${LEFT_DOWN},0,0,0,[IntPtr]::Zero);`,
      );
      try {
        for (const [x, y] of path.slice(1)) await this.#moveTo(x, y);
      } finally {
        await this.#up();
      }
    });
    return { refocused: refocused(guarded) };
  }

  async scroll(x, y, deltaX, deltaY, { target } = {}) {
    let stdout = await this.#ps(`${guard(target)}[FB]::SetCursorPos(${Math.round(x)},${Math.round(y)});`);
    if (deltaY !== 0) {
      stdout = await this.#ps(`[FB]::mouse_event(${WHEEL},0,0,${Math.round(deltaY)},[IntPtr]::Zero);`);
    }
    if (deltaX !== 0) {
      stdout = await this.#ps(`[FB]::mouse_event(0x01000,0,0,${Math.round(deltaX)},[IntPtr]::Zero);`);
    }
    return { refocused: refocused(stdout) };
  }

  async type(text, { target } = {}) {
    if (!text) return { refocused: false };
    const escaped = text.replace(/[+^%~()[\]{}]/g, (c) => `{${c}}`).replace(/\n/g, "{ENTER}");
    const stdout = await this.#ps(
      `${guard(target)}Add-Type -AssemblyName System.Windows.Forms;[System.Windows.Forms.SendKeys]::SendWait(${JSON.stringify(escaped)});`,
    );
    return { refocused: refocused(stdout) };
  }

  async keypress(combo, { target } = {}) {
    const parts = combo.split("+");
    const key = parts.pop();
    const stdout = await this.#withKeys(parts, async () => {
      await this.#ps(`${guard(target)}[FB]::keybd_event(${vk(key)},0,0,[IntPtr]::Zero);[FB]::keybd_event(${vk(key)},0,${KEY_UP},[IntPtr]::Zero);`);
      return "";
    });
    return { refocused: refocused(stdout) };
  }

  // Read the window as a UI Automation tree instead of a picture.
  async observe({ process = "", title = "", hwnd = 0, depth = 14, max = 700 } = {}) {
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "uia.ps1");
    const args = [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
      "-File", script, "-MaxDepth", String(depth), "-MaxNodes", String(max),
    ];
    if (process) args.push("-Process", process);
    if (title) args.push("-Title", title);
    const handle = windowHandle({ hwnd });
    if (handle !== null) args.push("-Hwnd", String(handle));
    const { stdout } = await run("powershell", args, { maxBuffer: 32 * 1024 * 1024 });
    const text = stdout.trim();
    if (!text) throw new Error("the accessibility query returned nothing");
    return JSON.parse(text);
  }

  async wait(ms) {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }
}
