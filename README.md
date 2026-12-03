# freebuff-use

Computer use for the whole desktop, the way the ChatGPT desktop app does it:
the agent sees the full screen, moves the real mouse and keyboard, and an
overlay says **"Freebuff is using your computer"** with a **Stop** button and
**Escape** to take control back at any moment.

## What is implemented

| ChatGPT behaviour | here |
|---|---|
| Sees the window | the UI Automation tree of the active window: title, process, every named control with role, value and rectangle - no pixels |
| Controls the whole computer | OS-level input: `xdotool` on X11, `cliclick` + AppleScript on macOS, `user32` via PowerShell on Windows |
| Same action space | `click`, `double_click`, `drag`, `move`, `scroll`, `keypress`, `type`, `wait`, `screenshot` as one batched turn |
| Agent loop | `src/loop.mjs`: screenshot → model → batched actions → screenshot, `previous_response_id`, safety checks |
| Sees it happening | a glowing border frame on every display plus a Freebuff badge that follows the pointer |
| Overlay while running | always-on-top frameless Electron window |
| Escape / Stop | global `Escape` shortcut plus a Stop button: it aborts the task, closes the overlays and exits with code 2, checked before every action |
| Runs end to end | `freebuff-use run "task"` needs only `OPENAI_API_KEY` |

## While it works

- A glowing border frame lights up the outer edge of every display, so it is
  obvious that the computer is being used - on all monitors, not just one.
- A small Freebuff badge rides next to the pointer and shows where the agent
  is acting right now.
- Both are click-through and never take focus, so they cannot get in the way of
  what is being controlled.
- The indicator is shown before the first action, not while the run warms up:
  the run waits until the pill is painted.
- It cannot be hidden by accident. `--headless` on its own no longer hides it;
  both `--headless` and `--acknowledge-safety` are needed, and the log then says
  `indicator hidden` out loud.

## How it sees

The agent does not look at pictures. After every action it reads the UI
Automation tree of the window it works in (`src/desktop/uia.ps1`):

```
ACTIVE WINDOW: "Your Repositories - Google Chrome" (chrome) rect 54,58,1221,634
FOCUSED: [22] Edit "Adress- und Suchleiste" value="github.com/..."
[19] Document "Releases - weikiboy-tech/Freebuff-use" @62,179,1205,505
[27] TabItem "Your Repositories" @327,58,255,41
```

That is more complete than a screenshot and far cheaper: exact roles, names,
text field contents and hit rectangles. Because every element has a rectangle,
the agent can act on a name instead of guessing pixels:

    freebuff-use see --process chrome          # what the agent sees
    freebuff-use act '[{"type":"click_element","name":"Your Repositories"}]'

Caveats worth knowing: Chromium apps only expose their page content when they
run with `--force-renderer-accessibility` (plain Chrome does not enable it on
its own), Electron apps expose almost nothing until they enable accessibility,
and games or canvas apps expose no tree at all. That is exactly where the fallback kicks in, and it is a fallback, not the default:

- Every observation counts the named elements. Below `--fallback-min` (5) the
  agent gets one downscaled screenshot as well: 1280 px wide, JPEG q62, 78-90 KB
  in practice, about 1.1k image tokens.
- `--screenshots fallback|always|never` controls it; `fallback` is the default.
- Measured: an Electron window (2 named elements) attaches a 90 KB JPEG, a
  Chrome page with 139 named elements attaches nothing, `--screenshots never`
  stays text only, `--screenshots always` attaches even when the tree is rich.

## Never in the wrong window

The agent acts on the window it observed - never on whatever happens to be in
front. Clicking into a window the model only *looked* at is the worst failure a
computer-use agent can have, so it is guarded at several layers:

- Every observation carries the window's OS handle (`hwnd`), not just a title.
- The run pins that window as its target and keeps observing *it*, so a window
the human raises cannot silently become the target.
- A named element is never clicked from an old view: the window is read again
  immediately before the click, and the element's rectangle must still lie inside
  that window.
- Every input event - click, double click, drag, scroll, type, keypress - is
  guarded inside the very PowerShell process that sends it. If the pinned window
  is not in front it is brought back first (`AttachThreadInput` plus an Alt press,
  because Windows refuses `SetForegroundWindow` from a background process). If it
  still is not in front, the event is **not sent** and the action fails with a
  readable error instead.
- `Alt+Tab` and the Windows key are allowed on purpose, and the agent follows the
  window it lands in. `Alt+F4` is guarded, so it can only close the window the
  agent is working in.
- Typing is guarded the same way - text can no longer land in a chat window that
  happened to be in front.

Measured once on a real desktop with two overlapping Explorer windows: with the
second window raised in front, a click aimed at the first reported
`refocused=true`, the foreground moved back, the text `GUARD` ended up in the
search box of window A and window B stayed empty. A click carrying a dead window
handle was refused with `WindowGuardError` and no pixel was touched.

### Measured on Windows 11, 1920x1080

| Window | nodes | named | observe (avg of 3) |
|---|---|---|---|
| Chrome, GitHub page | 103 | 103 | 1.14 s |
| Explorer | 89-93 | 89-93 | 1.28 s |
| Notepad, 10k-char document | 20 | 20 | 1.05 s |
| Electron app (Freebuff) | 2 | 2 | 0.98 s |

Spread inside one window stayed under 60 ms, so the cost is the tree walk,
not jitter. Clicks by name were verified across windows: Explorer's address
bar took focus, and clicking "Issues" in Chrome changed the observed title to
"Assigned to me - Issues".
## Install

    npm install

Linux (X11) also needs xdotool: `apt install xdotool`.
macOS: grant Accessibility + Screen Recording; `brew install cliclick` for
pointer control. Windows: nothing extra.

## Use

    export OPENAI_API_KEY=sk-...
    npx freebuff-use run "open the system settings and switch the theme to dark"

    npx freebuff-use doctor                  # platform, driver, display, key
    npx freebuff-use act '[{"type":"click","x":420,"y":300}]'

Environment: `OPENAI_COMPUTER_MODEL` (default `computer-use-preview`),
`OPENAI_BASE_URL`, `FREEBUFF_USE_XDOTOOL`, `FREEBUFF_USE_CLICLICK`.

## Layout

    electron/main.cjs      overlay, screen capture, Escape/Stop, orchestration
    electron/overlay.html  the "Freebuff is using your computer" pill
    src/loop.mjs           the model loop
    src/actions.mjs        action space + dispatcher
    src/keys.mjs           key/button translation
    src/screen/guard.mjs   the window guard every input event goes through
    src/desktop/*.mjs      per-OS input drivers
    src/cli.mjs            run / act / doctor

## Status

- Unit tests: `npm test`, 12/12 on Windows (actions plus the focus guard).
- Verified on Windows 11 against a real desktop: the overlay renders above other
  windows, the global Escape shortcut registers, the user32 driver moves the
  real pointer and scrolls live windows, and `act --shot-out` writes a
  full-screen PNG (3840x1080) through Electron's desktopCapturer.
- Verified earlier on Linux/X11: same capture and overlay on a virtual display.
- Verified on a real desktop: the focus guard described above, including the
  refusal path, with two overlapping Explorer windows.
- Not verified: the model loop, which needs `OPENAI_API_KEY`, and the guard on
  Linux/macOS (those drivers still report no window handle, so the check falls
  back to process plus title).
- The macOS driver is implemented but has not been run.
