# Pi Background Task

English | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-background-task?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-background-task)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-background-task)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

Run builds, test suites, dev servers, and training jobs in real `tmux` terminals so Pi keeps working while they run and hears back as soon as they finish.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="Example Pi session with simulated data: a notice says that unit-tests has completed, the output of dev-server is open at the bottom, and both tasks stand in the row below it" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-background-task
```

## Install

Run `/reload` (or restart Pi) after installing. On a clean install, the model needs `codemode` or `tool_search` to discover the background tools. Try `pi --tools +codemode` for one session. `/bg status` shows which is active. The plugin does not enable tools or change Pi's tool restrictions.

- **Requirements:** macOS or Linux (WSL on Windows), Node.js 22.19+, and `tmux` on `PATH` (`brew install tmux` or `sudo apt-get install tmux`). Rex is optional and adds live task panes beside Pi.
- **Update:** `/bg update` installs the newest version and reloads Pi; your settings stay and tasks go on. If Pi Background Task came with Orbit in Pi, this updates the whole bundle. For long release notes, choose **All notes** (`v`) to read beyond the highlights before you agree. Other Pi windows keep the old version until you run `/reload` there.
- **Moving from upstream `pi-background-task`:** run `pi remove npm:pi-background-task` before installing this package, then run `/reload`. You can still read existing records in `.pi/background-tasks/`.

This package is the Orbit Labs fork of [pi-background-task](https://github.com/ZKiteLM/pi-background-task) by liming (MIT).

## Features

### Start, read, type into, wait for, and stop tasks

- **Keep working while commands run:** Pi calls `task_start` and gets a task ID (`bg_…`) right away instead of blocking on a long shell call.
- **Run real interactive programs:** every task runs inside its own `tmux` terminal, so REPLs, debuggers, and TUIs work and accept input through `task_send` (literal text, Enter, `Ctrl+C`, `Ctrl+D`, `Ctrl+Z`, `Escape`, and arrow keys).
- **Read clean, bounded logs:** `task_logs` returns up to 64 KiB per page with control sequences stripped and progress bars collapsed to their latest line. Pass a negative `offset` such as `-4096` to read the tail, or `stripAnsi: false` for UTF-8 text with the control sequences intact.
- **Wait without polling:** `task_wait` waits for up to 50 tasks at once (`mode: "any"` returns on the first finish). Other completions are batched once Pi is idle on the same branch. Set `notifyOnCompletion: false` to opt out. In a trusted project, resuming a branch also reports tasks that ended when its previous Pi quit or crashed. This update starts no model request.
- **Inspect a task with `/bg`:** press `Enter` or tap a row to open its output. Press `i` for the full name, ID, command, folder, log path and, while running, the attach command. Press `i` again to return to the output, `Enter` for the list or `Esc` to close. `/bg tasks all` includes the project's history. `/bg attach <taskId>` prints the `tmux` command outside Rex.
- **Read earlier output:** scroll with the arrow keys, Page Up/Down, the wheel or the page controls under the text. On a narrow screen, tap More for hidden controls. Scrolling up pauses live updates. Use `[` and `]` for older and newer sections of a large log, Home (`g`) for the start and End (`G`) to follow the latest output again.
- **Use directly from codemode:** all six tools live in the deferred `background_tasks` namespace and resolve to structured values such as `{ taskId, name, status, exitCode, durationMs }`.

| Tool | What it does |
| --- | --- |
| `task_start` | Start a command (`command`, optional `name`, `cwd`, `timeoutSeconds`, `notifyOnCompletion`) and return its `bg_…` ID. |
| `task_status` | List IDs, names, states, and exit codes for up to 50 tasks (or the current branch by default). |
| `task_logs` | Read a bounded log page by `offset` (negative counts from the end) or capture the current screen. |
| `task_send` | Send literal text, Enter, or allowed control keys to a running task. |
| `task_wait` | Wait for all or any of up to 50 tasks; set `timeoutSeconds` when you do not want to wait indefinitely. |
| `task_kill` | Send `Ctrl+C` and escalate if needed (`force: true` stops immediately). |

### Open a task below the input field

Click or tap a task in the lower right of fullscreen Pi. In Rex this opens or closes its live pane without stopping the command. On a small screen, outside Rex, when all eight panes are in use, or after the task ends, the output opens in Pi instead. Click a running task again to close it. Click a count such as `+8` for the full list.

In either terminal mode, press `↓` in an empty input field, choose with `←` or `→`, and press `Enter`. Leave with `Esc` or `↑`. One shortcut opens and closes the newest task: `⌃⇧T` on macOS, `Ctrl+Alt+B` elsewhere.

The row shows tasks running in this Pi for the project, the newest first, including those started before `/new` or on another branch. After its first minute a running task shows its age, such as `3m`, `2h` or `1d`. Finished tasks stand after them until you open them or send another message. Stopped tasks disappear at once. If you have Pi Rich Content or Pi Antigravity, the latest artifact and a running Swarm stand in the same row.

### Live Rex panes beside Pi

In Rex, each new task opens a live pane beside Pi (read-only by default) and closes it when the task ends. Below 64 columns or 20 rows, new tasks only appear in the row below the input field; `/bg panes open` splits the window anyway. Task panes share a single side strip with Pi Metrics and Pi Antigravity panes so Pi's chat keeps its width.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/panes.en.dark.svg">
  <img alt="A Rex window: the chat on the left with dev-server and unit-tests in the row below the input field, their read-only panes stacked in one strip on the right. The pointer is on dev-server, and its pane is highlighted. /bg panes close closes the panes, /bg panes rw lets you type into new ones." src="./assets/panes.en.light.svg" width="840">
</picture>

- **After a Rex restart:** resume the same Pi session in the original pane. Pi reconnects to a task that is still running and removes an unused shell if it ended. It never reruns the command. When one task shares a column with a page, the page gets two thirds of the height unless you move the divider.
- **Watch safely or type in:** panes open read-only by default; run `/bg panes rw` when you want to type directly into new task panes.
- **Hide panes without stopping work:** `/bg panes close` closes all task panes while leaving their commands running; `/bg panes open` brings them back.

## Commands and settings

### Commands

`/bg` is the only slash command by default and completes subcommands, pane actions, settings, and running task IDs. Turning on `commands.aliases` also registers `/bg-tasks`, `/bg-attach`, `/bg-clear`, and `/bg-panes`.

| Command | Action |
| --- | --- |
| `/bg`, `/bg tasks [all]` | Open the live task panel for the current branch (or `all` project history). |
| `/bg attach <taskId>` | Print the `tmux` command to attach to a running task from another terminal. |
| `/bg clear` | Check what will be deleted, then choose **Yes** to delete finished task records and logs on the current branch. |
| `/bg panes [open\|close\|on\|off\|ro\|rw\|status]` | Open, close, toggle, or inspect live Rex task panes. |
| `/bg status` | Show version, task counts, model tool discovery, pane state, and settings sources. |
| `/bg settings` | Open all settings, to read and to change by keys, mouse or touch. |
| `/bg set <key> <value>` | Change a setting, e.g. `/bg set rex.attach interactive`. |
| `/bg reset <key>\|all` | Restore one setting or every setting to its default. |
| `/bg update` | Install the newest version and reload Pi. |
| `/bg uninstall` | Stop running tasks, remove the plugin and its settings, and reload Pi. |
| `/bg help` | List every subcommand. |

### Settings

Only changed settings are saved in `~/.pi/agent/pi-background-task/config.json`. A saved setting overrides its environment variable, which overrides the default.

| Key | Values | Default | Effect |
| --- | --- | --- | --- |
| `rex.panes` | `on`, `off` | `on` | Automatically open a Rex pane for each new task when there is room (`PI_BACKGROUND_TASK_REX_PANES`). |
| `rex.attach` | `read-only`, `interactive` | `read-only` | Keep Rex panes view-only or forward your keystrokes (`PI_BACKGROUND_TASK_REX_ATTACH`). |
| `keys.tasks` | shortcut, empty | `⌃⇧T · Ctrl+Alt+B` | Toggle the newest task or open the list if the row has none. Use `none` to disable; applies after `/reload`. |
| `commands.aliases` | `on`, `off` | `off` | Also register `/bg-tasks`, `/bg-attach`, `/bg-clear`, and `/bg-panes`; applies after `/reload`. |
| `update.check` | `on`, `off` | `off` | Check npm once a day on startup for a newer release. |

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/lifecycle.en.dark.svg">
  <img alt="A time line: Pi starts two tasks in tmux and goes on editing code; a notice arrives in the chat when unit-tests ends, while dev-server keeps running" src="./assets/lifecycle.en.light.svg" width="840">
</picture>

When Pi calls `task_start`, the plugin starts your command in a private `tmux` session behind a one-way start gate so even fast commands never lose their first lines of output. Logs stream to disk as the command runs, and Pi watches the runner process directly instead of polling `tmux` every second. When the shell exits, remaining child jobs in its process group are stopped too (unless a process intentionally detaches).

Commands use the same shell, command prefix (`shellPath` and `shellCommandPrefix`) and environment variables as Pi's `bash` tool, including `PATH` and an active Python virtual environment. Before tmux 3.2, a task that starts while another one runs misses other variables that changed in between. The terminal remains interactive, but the default pagers for Git, man and systemd are set to `cat` so they don't wait for a keypress.

Tasks inherit Pi's session environment variables (`PI_SESSION_ID`, `PI_SESSION_FILE`, `PI_PROVIDER`, `PI_MODEL`, `PI_REASONING_LEVEL`), so a `pi -p` run launched as a background task reports its spend to Pi Metrics.

## Files, network and privacy

| Path | Contents | Lifetime |
| --- | --- | --- |
| `~/.pi/agent/pi-background-task/rex/*.json` | Task and pane IDs | Until Pi confirms the pane is gone, or it has been unused for 30 days |
| `~/.pi/agent/pi-background-task/config.json` | Non-default settings | Until `reset` or uninstall |
| `~/.pi/agent/pi-background-task/state.json` | Installed version and update-check timestamp | Until uninstall |
| `.pi/background-tasks/` (in each project) | Task metadata, logs, and exit records (auto-gitignored) | Finished records from exited Pi processes are cleaned after 14 days |

- **Network:** used only for `/bg update` and `update.check` (npm registry).
- **Permissions & safety:** commands run with Pi's permissions, not in a sandbox. Keep secrets out of commands and logs. The plugin rejects symlinked records. On filesystems that enforce Unix permissions, it also checks whether other users can change the project or `.pi` folder. Log privacy depends on filesystem permissions. Use a private volume, especially with filesystems such as exFAT that ignore Unix permissions.

## Limits

- **`tmux` required:** without `tmux` on `PATH`, `task_start` fails with an explanation.
- **Process ownership:** you can read tasks started by another Pi process, but only the Pi process that started a task can type into or stop it. Quitting Pi stops the tasks it owns. If a task takes longer than Pi can wait, its runner stops it within a few seconds of Pi exiting. `/reload`, `/resume`, `/fork`, and `/new` leave tasks running.
- **Log & pane caps:** each log keeps the first 50 MiB and says so when it is full. Up to the last 64 KiB follow when the task ends. Until then the task's terminal still shows what it prints. At most 8 Rex panes stay open at once; if pane setup times out after 10 s, the pane is skipped while the task keeps running.
- **Servers & `task_wait`:** `task_wait` has no default timeout; for long-lived servers, pass `timeoutSeconds` or check readiness with `task_logs`.

## Uninstall

Run `/bg uninstall` while Pi is idle. It lists what it will delete and asks first. Then it stops the tasks this Pi started, closes their panes, removes the package and `~/.pi/agent/pi-background-task/`, and reloads Pi. If a task refuses to stop, nothing is removed, so that you can stop it first. In Orbit in Pi it switches off only Pi Background Task. If you have Pi Background Task on its own as well, it removes only the copy in use and keeps the data for the other.

By hand, run `pi remove npm:@orbit-labs-ai/pi-background-task` and delete `~/.pi/agent/pi-background-task/`. The task histories in `.pi/background-tasks/` of your projects stay until you delete them.

Licensed under the [MIT](./LICENSE) license. Copyright © 2026 liming (original pi-background-task) and Orbit Labs.
