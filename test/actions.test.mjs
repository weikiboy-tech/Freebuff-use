import test from "node:test";
import assert from "node:assert/strict";
import { executeActions, executeAction, describeAction } from "../src/actions.mjs";
import { normalizeKey, normalizeButton, normalizeDragPath, formatCombo } from "../src/keys.mjs";

class FakeComputer {
  constructor() { this.calls = []; }
  #record(name, args) { this.calls.push([name, ...args]); }
  click(...a) { this.#record("click", a); }
  doubleClick(...a) { this.#record("doubleClick", a); }
  move(...a) { this.#record("move", a); }
  drag(...a) { this.#record("drag", a); }
  scroll(...a) { this.#record("scroll", a); }
  type(...a) { this.#record("type", a); }
  keypress(...a) { this.#record("keypress", a); }
  wait(...a) { this.#record("wait", a); }
}

test("keys normalize like the computer tool", () => {
  assert.equal(normalizeKey("ENTER"), "Enter");
  assert.equal(normalizeKey("ctrl"), "Control");
  assert.equal(normalizeKey("a"), "a");
  assert.equal(formatCombo(["CTRL", "c"]), "Control+c");
  assert.equal(normalizeButton("wheel"), "middle");
  assert.throws(() => normalizeButton("back"), RangeError);
});

test("drag paths accept tuples and objects", () => {
  assert.deepEqual(normalizeDragPath([[1, 2], { x: 3, y: 4 }]), [[1, 2], [3, 4]]);
  assert.throws(() => normalizeDragPath([{ x: 1 }]), TypeError);
  assert.throws(() => normalizeDragPath("nope"), TypeError);
});

test("a batched turn runs in order", async () => {
  const computer = new FakeComputer();
  await executeActions(computer, [
    { type: "click", x: 10, y: 20, button: "left" },
    { type: "type", text: "hi" },
    { type: "keypress", keys: ["ENTER"] },
  ]);
  assert.deepEqual(computer.calls, [
    ["click", 10, 20, "left", []],
    ["type", "hi"],
    ["keypress", "Enter"],
  ]);
});

test("scroll, double click and wait map correctly", async () => {
  const computer = new FakeComputer();
  await executeActions(computer, [
    { type: "scroll", x: 5, y: 6, scroll_y: 240 },
    { type: "double_click", x: 7, y: 8 },
    { type: "wait" },
  ]);
  assert.deepEqual(computer.calls, [
    ["scroll", 5, 6, 0, 240],
    ["doubleClick", 7, 8, []],
    ["wait", 1000],
  ]);
});

test("screenshot action is a no-op and unknown actions fail loudly", async () => {
  const computer = new FakeComputer();
  await executeAction(computer, { type: "screenshot" });
  assert.equal(computer.calls.length, 0);
  await assert.rejects(() => executeAction(computer, { type: "teleport" }), /unsupported computer action/);
});

test("actions describe themselves for the overlay", () => {
  assert.equal(describeAction({ type: "click", x: 3, y: 4 }), "click left 3,4");
  assert.match(describeAction({ type: "keypress", keys: ["META", "l"] }), /Meta\+l/);
});
