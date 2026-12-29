# Pi Notify

English | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-notify?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-notify)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-notify)
[![macOS](https://img.shields.io/badge/macOS-only-000000?logo=apple&logoColor=white)](https://www.apple.com/macos/)

Get a macOS notification when Pi finishes a turn and waits for you — without interrupting retries, subagents, or stopped runs. Also includes a standalone `pi-notify` CLI and a desktop notification helper.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/flow.en.dark.svg">
  <img alt="A session as a line: a retry, a queued turn, the end of a subagent and a run you stop with Esc stay silent; only when Pi is done and waits for you does a macOS banner appear" src="./assets/flow.en.light.svg" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-notify
```

## Install

Run `/reload` (or restart Pi), then run `/notify test` to verify macOS delivers the banner.

- **Requirements:** macOS, Node.js 22.19+, and `python3` on `PATH` (used by the bundled `pi_notify.py` helper).
- **Allow banners once:** if `/notify test` shows nothing, enable notifications for **Script Editor** in **System Settings → Notifications** and check Focus / Do Not Disturb.
- **Update:** `/notify update` installs the newest version and reloads Pi; your settings stay. If Pi Notify came with Orbit in Pi, this updates the whole bundle. For long release notes, choose **All notes** (`v`) to read beyond the highlights before you agree. Other Pi windows keep the old version until you run `/reload` there.
- **If you use Pi's example extension `notify.ts`:** delete `~/.pi/agent/extensions/notify.ts`, or you are notified twice.
- **Using the CLI from your shell (optional):** install globally with `npm install -g @orbit-labs-ai/pi-notify` or symlink `pi_notify.py` onto your `PATH` as `pi-notify`.

## Features

### Quiet until Pi truly waits for you

- **Notify only at settlement:** waits until retries and queued turns finish before asking macOS to show a banner titled `Pi · <folder>`.
- **Stay silent when nobody is waiting:** skips non-interactive `-p` runs, Pi and Rex subagents, and runs you stopped yourself.
- **Never escalate to a blocking popup:** requests a Notification Center banner by default and never falls back to a modal dialog unless you explicitly choose `dialog` or `both`.
- **Optional sound and terminal bell:** plays one macOS system sound (`Glass` by default) and can ring your terminal's bell (`alert.bell`) so terminals mark the tab or bounce in the Dock.

### Three surfaces, one notification model

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/surfaces.en.dark.svg">
  <img alt="The pi-notify command, Pi and a desktop app, each with the macOS banner it brings up" src="./assets/surfaces.en.light.svg" width="840">
</picture>

- **Pi plugin:** installs with `pi install`, bundles its own `pi_notify.py`, and adds the `/notify` command hub.
- **Command line (`pi-notify`):** send notifications from shell scripts, builds, or hooks:

```sh
pi-notify "Build complete" --title "CI"
pi-notify "Needs approval" --mode dialog --timeout 30 --sound Hero
pi-notify "Done" --mode silent --bell
pi-notify "Check setup" --dry-run
```

- **Desktop apps (`shared/notification.js`):** `createNotifier()` wraps a host notification API (such as Electron) with one shared interface and reports `status: "unsupported"` when unavailable.

## Commands and settings

### Commands

`/notify` completes subcommands, setting keys, and macOS sound names.

| Command | Action |
| --- | --- |
| `/notify`, `/notify settings` | Open all settings, to read and to change by keys, mouse or touch. |
| `/notify test` | Send a test notification right now to check macOS delivery. |
| `/notify on` | Turn alerts back on when Pi waits for you. |
| `/notify off` | Silence alerts until you turn them back on. |
| `/notify set <key> <value>` | Change one setting, e.g. `/notify set alert.sound Ping`. |
| `/notify reset <key>\|all` | Restore one setting or every setting to its default. |
| `/notify update` | Install the newest version and reload Pi. |
| `/notify uninstall` | Remove the plugin and its settings, and reload Pi. |
| `/notify help` | List every subcommand. |

### Settings

Only changed settings are saved in `~/.pi/agent/pi-notify/config.json`. Changes take effect right away.

| Key | Values | Default | Effect |
| --- | --- | --- | --- |
| `alert.enabled` | `on`, `off` | `on` | Notify when an interactive run finishes and waits for you. |
| `alert.mode` | `banner`, `dialog`, `both`, `silent` | `banner` | Notification Center banner, centered auto-closing dialog, both, or sound/bell only. |
| `alert.sound` | `none`, `Glass`, `Ping`, `Hero`, … | `Glass` | System sound played once from `/System/Library/Sounds` (`Basso`, `Blow`, `Bottle`, `Frog`, `Funk`, `Glass`, `Hero`, `Morse`, `Ping`, `Pop`, `Purr`, `Sosumi`, `Submarine`, `Tink`). |
| `alert.bell` | `on`, `off` | `off` | Also ring the terminal bell in TUI mode. |
| `dialog.seconds` | `1`–`300` | `15` | Seconds before a `dialog` or `both` alert closes itself. |
| `update.check` | `on`, `off` | `off` | Check npm once a day on startup for a newer release. |

### CLI options

| Option | Default | Effect |
| --- | --- | --- |
| `--title TITLE` | `pi-notify` | Notification title. |
| `--mode banner\|dialog\|both\|silent` | `banner` | Delivery mode. |
| `--timeout SECONDS` | `15` | Auto-dismiss delay for `dialog` / `both` (clamped to `1`–`300`). |
| `--sound [NAME]` | `Glass` (if flag given) | Play one sound from `/System/Library/Sounds`. |
| `--bell` | off | Ring the terminal bell. |
| `--dry-run` | off | Print planned actions without calling macOS. |

## How it works

On `agent_settled` in an interactive TUI or RPC session, the plugin skips aborted runs and subagents. It reads the saved settings, including changes from another Pi window, and stays silent if alerts are disabled or the file is unreadable. It then runs the bundled `pi_notify.py` via `python3` with the current folder name as the title (`Pi · <folder>`) and returns control to Pi immediately so notifications never block your next message.

Starting a new run or switching alerts off in this window cancels any automatic alert still in progress, not an explicit `/notify test`. It cannot take back a banner that macOS has already received.

`pi_notify.py` passes your title and message strictly as data arguments to `osascript` (never interpolated into shell or AppleScript code) and plays sounds once via `afplay`. When Pi stops the helper, it also stops and waits for the active command. If macOS fails or times out, Pi prints one short warning line instead of retrying.

## Files, network and privacy

| Path | Contents | Lifetime |
| --- | --- | --- |
| `~/.pi/agent/pi-notify/config.json` | Non-default settings | Until `reset` or uninstall |
| `~/.pi/agent/pi-notify/state.json` | Installed version and update-check timestamp | Until uninstall |

- **Network:** used only for `/notify update` and `update.check` (npm registry). Notifications never leave your Mac.
- **Privacy:** only the folder name and short status message (`"Ready for input"`) are sent to macOS Notification Center — never conversation text, code, or credentials.

## Limits

- **macOS only:** requires macOS Notification Center (`osascript`, `afplay`) and `python3`. On another system, where the plugin comes with Orbit in Pi, only the terminal bell (`alert.bell`) works.
- **OS controls visibility:** Focus mode, Do Not Disturb, or disabled Script Editor permissions can hide banners; `pi-notify` cannot force macOS to show them.
- **Dialog timeout:** `dialog.seconds` applies only to `dialog` and `both` modes; macOS controls banner duration.

## Uninstall

Run `/notify uninstall` while Pi is idle. It lists what it will delete and asks first. Then it removes the package and `~/.pi/agent/pi-notify/`, and reloads Pi. In Orbit in Pi it switches off only Pi Notify. If you have Pi Notify on its own as well, it removes only the copy in use and keeps the settings for the other.

By hand, run `pi remove npm:@orbit-labs-ai/pi-notify` and delete `~/.pi/agent/pi-notify/`. A `pi-notify` link you added to `PATH` stays until you delete it.

Licensed under the [MIT](./LICENSE) license. Copyright © 2026 Orbit Labs.
