# Pi Background Task

English | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-background-task?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-background-task)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-background-task)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

Run builds, test suites, dev servers, and training jobs in real `tmux` terminals so Pi keeps working while they run and hears back as soon as they finish.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="Example Pi session with simulated data: /bg shows dev-server running, unit-tests finished, and Vite output" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-background-task
```

## Install

Run `/reload` (or restart Pi) after installing.

- **Requirements:** macOS or Linux (WSL on Windows), Node.js 22.19+, and `tmux` on `PATH` (`brew install tmux` or `sudo apt-get install tmux`). Rex is optional and adds live task panes beside Pi.
- **Update:** run `/bg update` in Pi to upgrade in place and reload while keeping your settings. Turn on `update.check` to check npm once a day at startup. Installed as part of Orbit in Pi, an update replaces the whole bundle, and an uninstall switches off only this plugin.
- **Moving from upstream `pi-background-task`:** run `pi remove npm:pi-background-task` before installing this package, then run `/reload`. You can still read existing records in `.pi/background-tasks/`.

This package is the Orbit Labs fork of [pi-background-task](https://github.com/ZKiteLM/pi-background-task) by liming (MIT).

## Features

### Start, read, type into, wait for, and stop tasks

- **Keep working while commands run:** Pi calls `task_start` and gets a task ID (`bg_…`) right away instead of blocking on a long shell call.
- **Run real interactive programs:** every task runs inside its own `tmux` terminal, so REPLs, debuggers, and TUIs work and accept input through `task_send` (literal text, Enter, `Ctrl+C`, `Ctrl+D`, `Ctrl+Z`, `Escape`, and arrow keys).
- **Read clean, bounded logs:** `task_logs` returns up to 64 KiB per page with control sequences stripped and progress bars collapsed to their latest line. Pass a negative `offset` such as `-4096` to read the tail, or `stripAnsi: false` for UTF-8 text with the control sequences intact.
- **Wait without polling:** `task_wait` waits for one or up to 50 tasks in a single tool call (`mode: "any"` returns on the first finish). Any task that finishes without an active wait sends a batched completion notice once Pi is idle on the same branch.
- **Inspect everything with `/bg`:** open a live panel showing tasks on the current branch (`/bg tasks all` shows full project history), press `Enter` to inspect live output, or run `/bg attach <taskId>` for a `tmux` command outside Rex.
- **Use directly from codemode:** all six tools live in the deferred `background_tasks` namespace and resolve to structured values such as `{ taskId, name, status, exitCode, durationMs }`.

| Tool | What it does |
| --- | --- |
| `task_start` | Start a command (`command`, optional `name`, `cwd`, `timeoutSeconds`, `notifyOnCompletion`) and return its `bg_…` ID. |
| `task_status` | List IDs, names, states, and exit codes for up to 50 tasks (or the current branch by default). |
| `task_logs` | Read a bounded log page by `offset` (negative counts from the end) or capture the current screen. |
| `task_send` | Send literal text, Enter, or allowed control keys to a running task. |
| `task_wait` | Wait for all or any of up to 50 tasks; set `timeoutSeconds` when you do not want to wait indefinitely. |
| `task_kill` | Send `Ctrl+C` and escalate if needed (`force: true` stops immediately). |

### Live Rex panes beside Pi

Inside Rex, each new task opens a live pane beside Pi (read-only by default) and closes it when the task ends. Task panes share a single side strip with Pi Metrics and Pi Antigravity panes so Pi's chat keeps its width.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/panes.en.dark.svg">
  <img alt="A Rex window: the chat on the left, the panes of dev-server and unit-tests stacked in one strip on the right, both read-only; /bg panes close hides them, /bg panes rw lets you type into new ones" src="./assets/panes.en.light.svg" width="840">
</picture>

- **Watch safely or type in:** panes open read-only by default; run `/bg panes rw` when you want to type directly into new task panes.
- **Hide panes without stopping work:** `/bg panes close` closes all task panes while leaving their commands running; `/bg panes open` brings them back.

## Commands and settings

### Commands

`/bg` is the only slash command by default and completes subcommands, pane actions, settings, and running task IDs. Turning on `commands.aliases` also registers `/bg-tasks`, `/bg-attach`, `/bg-clear`, and `/bg-panes`.

| Command | Action |
| --- | --- |
| `/bg`, `/bg tasks [all]` | Open the live task panel for the current branch (or `all` project history). |
| `/bg attach <taskId>` | Print the `tmux` command to attach to a running task from another terminal. |
| `/bg clear` | Delete finished task records and logs on the current branch after confirmation. |
| `/bg panes [open\|close\|on\|off\|ro\|rw\|status]` | Open, close, toggle, or inspect live Rex task panes. |
| `/bg status` | Show version, active task counts, pane state, and settings sources. |
| `/bg settings` | Open all settings in Pi's settings list. |
| `/bg set <key> <value>` | Change a setting, e.g. `/bg set rex.attach interactive`. |
| `/bg reset <key>\|all` | Restore one setting or every setting to its default. |
| `/bg update` | Upgrade in place through Pi's package manager and reload. |
| `/bg uninstall` | Stop running tasks, remove settings and package registration, and reload. |
| `/bg help` | List every subcommand. |

### Settings

Only changed settings are saved in `~/.pi/agent/pi-background-task/config.json`. A saved setting overrides its environment variable, which overrides the default.

| Key | Values | Default | Effect |
| --- | --- | --- | --- |
| `rex.panes` | `on`, `off` | `on` | Automatically open a Rex pane beside Pi for each new task (`PI_BACKGROUND_TASK_REX_PANES`). |
| `rex.attach` | `read-only`, `interactive` | `read-only` | Keep Rex panes view-only or forward your keystrokes (`PI_BACKGROUND_TASK_REX_ATTACH`). |
| `commands.aliases` | `on`, `off` | `off` | Also register `/bg-tasks`, `/bg-attach`, `/bg-clear`, and `/bg-panes`; applies after `/reload`. |
| `update.check` | `on`, `off` | `off` | Check npm once a day on startup for a newer release. |

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/lifecycle.en.dark.svg">
  <img alt="A time line: Pi starts two tasks in tmux and goes on editing code; a notice arrives in the chat when unit-tests ends, while dev-server keeps running" src="./assets/lifecycle.en.light.svg" width="840">
</picture>

When Pi calls `task_start`, the plugin starts your command in a private `tmux` session behind a one-way start gate so even fast commands never lose their first lines of output. Logs stream to disk as the command runs, and Pi watches the runner process directly instead of polling `tmux` every second. When the shell exits, remaining child jobs in its process group are stopped too (unless a process intentionally detaches).

Tasks inherit Pi's session environment variables (`PI_SESSION_ID`, `PI_SESSION_FILE`, `PI_PROVIDER`, `PI_MODEL`, `PI_REASONING_LEVEL`), so a `pi -p` run launched as a background task reports its spend to Pi Metrics.

## Files, network and privacy

| Path | Contents | Lifetime |
| --- | --- | --- |
| `~/.pi/agent/pi-background-task/config.json` | Non-default settings | Until `reset` or uninstall |
| `~/.pi/agent/pi-background-task/state.json` | Installed version and update-check timestamp | Until uninstall |
| `.pi/background-tasks/` (in each project) | Task metadata, logs, and exit records (auto-gitignored) | Finished records from exited Pi processes are cleaned after 14 days |

- **Network:** used only for `/bg update` and `update.check` (npm registry).
- **Permissions & safety:** commands run with Pi’s permissions, not in a sandbox. Keep secrets out of commands and logs. The plugin rejects symlinked records. On filesystems that enforce Unix permissions, it also checks whether other users can change the project or `.pi` folder. Log privacy depends on filesystem permissions. Use a private volume, especially with filesystems such as exFAT that ignore Unix permissions.

## Limits

- **`tmux` required:** without `tmux` on `PATH`, `task_start` fails with an explanation.
- **Process ownership:** you can read tasks started by another Pi process, but only the Pi process that started a task can type into or stop it. Quitting Pi stops the tasks it owns; `/reload`, `/resume`, `/fork`, and `/new` leave them running.
- **Log & pane caps:** each task saves up to 50 MiB of log output. The limit depends on the shell (25 MiB with `dash`). The log ends with a notice if output was cut off. At most 8 Rex panes stay open at once; if pane setup times out after 10 s, the pane is skipped while the task keeps running.
- **Servers & `task_wait`:** `task_wait` has no default timeout; for long-lived servers, pass `timeoutSeconds` or check readiness with `task_logs`.

## Uninstall

Run `/bg uninstall` in Pi. It stops tasks owned by this Pi process, closes their panes, removes the package registration and `~/.pi/agent/pi-background-task/`, and reloads Pi. If a task refuses to stop, uninstall cancels without removing controls so you can stop it first.

To remove from a shell instead, run `pi remove npm:@orbit-labs-ai/pi-background-task` and delete `~/.pi/agent/pi-background-task/`. Project task histories in `.pi/background-tasks/` stay until you delete them.

Licensed under the [MIT](./LICENSE) license. Copyright © 2026 liming (original pi-background-task) and Orbit Labs.
