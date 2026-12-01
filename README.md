# freebuff-use

Computer use for the whole desktop, the way the ChatGPT desktop app does it:
the agent sees the full screen, moves the real mouse and keyboard, and an
overlay says **"Freebuff is using your computer"** with a **Stop** button and
**Escape** to take control back at any moment.

## What is implemented

| ChatGPT behaviour | here |
|---|---|
| Sees the whole screen | Electron `desktopCapturer`, full display at native scale, next to a fresh screenshot after every action |
| Controls the whole computer | OS-level input: `xdotool` on X11, `cliclick` + AppleScript on macOS, `user32` via PowerShell on Windows |
| Same action space | `click`, `double_click`, `drag`, `move`, `scroll`, `keypress`, `type`, `wait`, `screenshot` as one batched turn |
| Agent loop | `src/loop.mjs`: screenshot → model → batched actions → screenshot, `previous_response_id`, safety checks |
| Overlay while running | always-on-top frameless Electron window |
| Escape / Stop | global `Escape` shortcut plus a Stop button; the abort signal is checked before every action |
| Runs end to end | `freebuff-use run "task"` needs only `OPENAI_API_KEY` |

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
    src/desktop/*.mjs      per-OS input drivers
    src/cli.mjs            run / act / doctor

## Status

- Unit tests: `npm test` (action space, key translation, batching).
- Verified on Linux/X11 in a headless VM: full-screen capture (1440x900 PNG),
  overlay window present on the X server, global Escape registered, actions
  dispatched through the app (`{"ok":true}`).
- Not verified there: that clicks land inside third-party windows (the bare
  Xvfb has no window manager, so focus behaves differently than on a real
  desktop), and the model loop itself (needs an API key).
- macOS and Windows drivers are implemented but could not be run in this
  Linux environment.
