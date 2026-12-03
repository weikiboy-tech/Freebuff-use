// The safety belt around every input event.
//
// An action always belongs to the window the agent last observed. If the human
// brought a different window forward in the meantime, the coordinates are
// meaningless - the click would land in whatever happens to be on top. So the
// target window is identified by its OS handle, checked immediately before the
// event is sent, brought back to the front if needed, and the event is refused
// outright when it still is not the foreground window.

export class WindowGuardError extends Error {
  constructor(message) {
    super(message);
    this.name = "WindowGuardError";
  }
}

// Window handles come back from PowerShell as numbers or numeric strings.
export function windowHandle(win) {
  const raw = win?.hwnd;
  if (typeof raw === "number" && Number.isFinite(raw) && raw !== 0) return raw;
  if (typeof raw === "string" && /^\d+$/.test(raw) && raw !== "0") return Number(raw);
  return null;
}

export function windowLabel(win) {
  if (!win) return "an unknown window";
  const title = String(win.title ?? "").trim();
  const process = String(win.process ?? "").trim();
  const who = process ? process : "unknown process";
  return title ? `"${title}" (${who})` : who;
}

// Same window, by handle when the platform gives us one, otherwise by process
// and title (Linux and macOS drivers report no handle yet).
export function sameWindow(a, b) {
  if (!a || !b) return false;
  const ha = windowHandle(a);
  const hb = windowHandle(b);
  if (ha !== null && hb !== null) return ha === hb;
  const pa = Number(a.pid);
  const pb = Number(b.pid);
  if (Number.isFinite(pa) && Number.isFinite(pb) && pa !== pb) return false;
  return String(a.title ?? "") === String(b.title ?? "");
}

export function pointInRect(point, rect, tolerance = 0) {
  if (!point || !Array.isArray(rect) || rect.length < 4) return false;
  const [x, y, w, h] = rect;
  if (![x, y, w, h].every(Number.isFinite)) return false;
  const pad = Math.max(0, Number(tolerance) || 0);
  return (
    point.x >= x - pad &&
    point.x < x + w + pad &&
    point.y >= y - pad &&
    point.y < y + h + pad
  );
}

export function assertTargetForeground({ target, foreground, action = "the action" }) {
  if (!target) return;
  if (sameWindow(target, foreground)) return;
  throw new WindowGuardError(
    `${action} was not sent: it belongs to ${windowLabel(target)}, but ${windowLabel(foreground)} is in front`,
  );
}

export function assertPointInWindow(point, win, action = "the click") {
  if (!win) return;
  const rect = win.rect;
  if (!Array.isArray(rect) || rect.length < 4) return;
  if (pointInRect(point, rect)) return;
  throw new WindowGuardError(
    `${action} was not sent: ${point.x},${point.y} lies outside ${windowLabel(win)} (${rect.join(",")}) - the window moved or the view is stale`,
  );
}

// Keys that are meant to change which window is in front. Guarding those would
// undo the switch the agent asked for.
export function isFocusSwitch(combo) {
  const text = String(combo ?? "").trim().toLowerCase();
  if (text === "") return false;
  const parts = text.split("+").map((p) => p.trim());
  const key = parts.pop();
  const holds = new Set(parts);
  // A bare Windows key opens the start menu on its own.
  if (["meta", "win", "windows"].includes(key)) return true;
  if (key === "tab") return holds.has("alt");
  if (key === "escape") return holds.has("alt") || holds.has("control");
  // Alt+F4 closes a window, so it stays guarded and can only close the window
  // the agent is working in - never the one the human has in front.
  // The Windows key alone opens the start menu; any combo starting with it
  // leaves the window the agent was in.
  return holds.has("meta") || holds.has("win") || holds.has("windows");
}
