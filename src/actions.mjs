// The computer-use action space (click, double_click, drag, move, scroll,
// keypress, type, wait, screenshot) and its dispatcher.
import { formatCombo, normalizeButton, normalizeDragPath } from "./keys.mjs";

export const ACTION_TYPES = ["click_element", "click", "double_click", "drag", "move", "scroll", "type", "keypress", "wait", "screenshot"];

const num = (value, label) => {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new TypeError(`${label} must be a finite number`);
  return n;
};

export async function executeAction(computer, action, defaultWaitMs = 1000) {
  switch (action.type) {
    case "click_element":
      if (typeof computer.clickElement !== "function") throw new Error("this platform cannot click elements by name");
      return computer.clickElement({ name: action.name, index: action.index });
    case "click":
      return computer.click(num(action.x, "click.x"), num(action.y, "click.y"), action.button ?? "left", action.keys ?? []);
    case "double_click":
      return computer.doubleClick(num(action.x, "double_click.x"), num(action.y, "double_click.y"), action.keys ?? []);
    case "move":
      return computer.move(num(action.x, "move.x"), num(action.y, "move.y"));
    case "drag":
      return computer.drag(normalizeDragPath(action.path), action.keys ?? []);
    case "scroll":
      return computer.scroll(
        num(action.x, "scroll.x"), num(action.y, "scroll.y"),
        num(action.scroll_x ?? action.scrollX ?? 0, "scroll_x"),
        num(action.scroll_y ?? action.scrollY ?? 0, "scroll_y"),
      );
    case "type":
      return computer.type(String(action.text ?? ""));
    case "keypress":
      return computer.keypress(formatCombo(action.keys));
    case "wait":
      return computer.wait(num(action.ms ?? defaultWaitMs, "wait.ms"));
    case "screenshot":
      return undefined; // the caller captures a fresh frame after the turn
    default:
      throw new TypeError(`unsupported computer action: ${JSON.stringify(action?.type)}`);
  }
}

export async function executeActions(computer, actions, { onAction, afterAction, defaultWaitMs = 1000 } = {}) {
  if (!Array.isArray(actions)) throw new TypeError("a computer call must carry an actions array");
  for (const action of actions) {
    if (onAction) await onAction(action);
    await executeAction(computer, action, defaultWaitMs);
    if (afterAction) await afterAction(action);
  }
}

export function describeAction(action) {
  const at = action.type !== "type" && action.type !== "keypress" ? `${action.x},${action.y}` : "";
  switch (action.type) {
    case "click_element": return `click element ${JSON.stringify(action.name ?? action.index)}`;
    case "click": return `click ${action.button ?? "left"} ${at}`;
    case "double_click": return `double click ${at}`;
    case "move": return `move ${at}`;
    case "drag": return `drag ${action.path?.length ?? 0} points`;
    case "scroll": return `scroll ${action.scroll_y ?? action.scrollY ?? 0} ${at}`;
    case "type": return `type ${JSON.stringify(String(action.text ?? "").slice(0, 40))}`;
    case "keypress": return `key ${formatCombo(action.keys ?? [])}`;
    case "wait": return `wait ${action.ms ?? 1000}ms`;
    default: return String(action.type);
  }
}

export { normalizeButton };
