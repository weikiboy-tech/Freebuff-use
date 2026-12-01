// Key and button translation for the computer-use action space.
const ALIASES = {
  ENTER: "Enter", RETURN: "Enter", ESC: "Escape", ESCAPE: "Escape", TAB: "Tab",
  SPACE: "Space", BACKSPACE: "Backspace", DELETE: "Delete", DEL: "Delete",
  INSERT: "Insert", HOME: "Home", END: "End", PAGEUP: "PageUp", PAGEDOWN: "PageDown",
  UP: "Up", ARROWUP: "Up", DOWN: "Down", ARROWDOWN: "Down", LEFT: "Left",
  ARROWLEFT: "Left", RIGHT: "Right", ARROWRIGHT: "Right", CTRL: "Control",
  CONTROL: "Control", SHIFT: "Shift", OPTION: "Alt", ALT: "Alt", META: "Meta",
  CMD: "Meta", COMMAND: "Meta", SUPER: "Meta", WIN: "Meta", CAPSLOCK: "CapsLock",
};

export function normalizeKey(key) {
  if (typeof key !== "string" || key.length === 0) throw new TypeError("key must be a non-empty string");
  return ALIASES[key.toUpperCase()] ?? key;
}

export function formatCombo(keys) {
  if (!Array.isArray(keys) || keys.length === 0) throw new TypeError("keypress needs at least one key");
  return keys.map(normalizeKey).join("+");
}

export function normalizeButton(button = "left") {
  switch (button) {
    case "left": return "left";
    case "right": return "right";
    case "wheel": case "middle": return "middle";
    case "back": case "forward":
      throw new RangeError(`button "${button}" has no desktop equivalent`);
    default: throw new RangeError(`unsupported mouse button: ${String(button)}`);
  }
}

export function normalizeDragPath(path) {
  if (!Array.isArray(path)) throw new TypeError("drag needs a path array");
  return path.map((p, i) => {
    const pair = Array.isArray(p) ? p : p && typeof p === "object" ? [p.x, p.y] : null;
    if (!pair) throw new TypeError(`drag path entry ${i} is not a point`);
    const x = Number(pair[0]); const y = Number(pair[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError(`drag path entry ${i} is not numeric`);
    return [x, y];
  });
}
