import test from "node:test";
import assert from "node:assert/strict";
import {
  WindowGuardError,
  windowHandle,
  windowLabel,
  sameWindow,
  pointInRect,
  assertTargetForeground,
  assertPointInWindow,
  isFocusSwitch,
} from "../src/screen/guard.mjs";

const chrome = { hwnd: 197_218, pid: 4242, process: "chrome", title: "Issues - Chrome", rect: [54, 58, 1221, 634] };
const notepad = { hwnd: 98_112, pid: 777, process: "notepad", title: "x.txt - Notepad", rect: [300, 200, 500, 400] };

test("a window is identified by its handle", () => {
  assert.equal(windowHandle(chrome), 197218);
  assert.equal(windowHandle({ hwnd: "197218" }), 197218);
  assert.equal(windowHandle({ hwnd: 0 }), null);
  assert.equal(windowHandle({}), null);
  assert.equal(sameWindow(chrome, { ...chrome, title: "Assigned to me - Issues" }), true);
  assert.equal(sameWindow(chrome, notepad), false);
});

test("without a handle the title and process decide", () => {
  const a = { pid: 5, process: "chrome", title: "X" };
  assert.equal(sameWindow(a, { pid: 5, title: "X" }), true);
  assert.equal(sameWindow(a, { pid: 6, title: "X" }), false);
  assert.equal(sameWindow(a, { pid: 5, title: "Y" }), false);
  assert.equal(sameWindow(null, a), false);
});

test("a window can be described for a log or an error", () => {
  assert.equal(windowLabel(chrome), '"Issues - Chrome" (chrome)');
  assert.equal(windowLabel({ process: "chrome" }), "chrome");
  assert.equal(windowLabel(null), "an unknown window");
});

test("the guard accepts the target window and refuses another one", () => {
  assert.doesNotThrow(() => assertTargetForeground({ target: chrome, foreground: { ...chrome } }));
  assert.throws(
    () => assertTargetForeground({ target: chrome, foreground: notepad, action: "the click" }),
    (error) => {
      assert.ok(error instanceof WindowGuardError);
      assert.match(error.message, /not sent/);
      assert.match(error.message, /Issues - Chrome/);
      assert.match(error.message, /Notepad/);
      return true;
    },
  );
  // Nothing to guard against (no observation yet) is not an error.
  assert.doesNotThrow(() => assertTargetForeground({ target: null, foreground: notepad }));
});

test("points are checked against the window they were measured in", () => {
  assert.equal(pointInRect({ x: 100, y: 100 }, chrome.rect), true);
  assert.equal(pointInRect({ x: 10, y: 10 }, chrome.rect), false);
  assert.equal(pointInRect({ x: 10, y: 10 }, chrome.rect, 60), true);
  assert.equal(pointInRect({ x: 1, y: 1 }, [0, 0, 0, 0]), false);

  assert.doesNotThrow(() => assertPointInWindow({ x: 200, y: 300 }, chrome));
  assert.throws(() => assertPointInWindow({ x: 900, y: 900 }, chrome), WindowGuardError);
});

test("keys that are meant to switch windows are not held back", () => {
  for (const combo of ["Alt+Tab", "Alt+Shift+Tab", "Meta", "Meta+d", "Control+Escape"]) {
    assert.equal(isFocusSwitch(combo), true, combo);
  }
  // Alt+F4 closes a window, so it must stay pinned to the agent's own window.
  for (const combo of ["Enter", "Control+s", "Tab", "Alt", "Shift+Tab", "Alt+F4", ""]) {
    assert.equal(isFocusSwitch(combo), false, combo);
  }
});
