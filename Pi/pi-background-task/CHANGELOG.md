# Changelog

English | [简体中文](./CHANGELOG.zh-CN.md)

## 0.1.13 — 2027-01-01

- Only the version number changed to match the bundle.

## 0.1.12 — 2026-12-29

- Only the version number changed to match the bundle.

## 0.1.11 — 2026-12-29

### Opening tasks

- **Open a task from the row below the input field.** Your tasks stand there, also those started before `/new` or on another branch. A click or tap opens and closes the Rex pane of a running task or shows its output in Pi. Without a mouse, press `↓` in an empty input field; `⌃⇧T` (`Ctrl+Alt+B` outside macOS, setting `keys.tasks`) opens and closes the newest task.
- **Read the output in `/bg`, also on a phone.** `Enter` or a tap on a task opens its output, with the whole panel to scroll in by keys, wheel or touch. `i` shows its ID, command, folder and paths. These used to come first, so a small terminal had no room left for the output.
- **Small windows stay whole.** Below 64 columns or 20 rows, a new task no longer splits the window: it stays in the row, one tap from its output. A ninth task beside eight open panes does the same and no longer brings a warning.
- The message about finished tasks says how long each one took, and the exit code of one that failed, instead of its ID. `Ctrl+O` shows the ID.
- `/bg clear` keeps the question and both choices in reach, even on a short screen.

### Running commands

- **A task runs its command as Pi's `bash` tool does,** with the same shell, command prefix and environment variables. Before, a login shell could put the system's Python in front of your virtual environment, and zsh refused addresses such as `http://localhost:3000/?a=1`.
- **You hear how a task ended even if Pi was closed.** When you resume a branch after Pi quit or crashed, the model learns how its tasks ended, without a request of its own. It used to take them for running.
- `git log` and other commands that page their output end by themselves instead of waiting for a key.
- A log that has reached its 50 MiB also keeps the last 64 KiB, so the error at the end is there.
- Cleaning a project, for example with `git clean -fdx`, no longer cuts running tasks off from Pi: their records come back.
- Stopping several tasks at once no longer reports errors for tasks that did end, and a deleted tmux socket no longer makes a running task look interrupted. One call to tmux checks all tasks of a server.
- `/bg status` says when the model cannot find the tools because neither `codemode` nor `tool_search` is active.
- Records of ended tasks are cleaned up on time even if the computer's name has changed.
- With the standalone Pi program, tasks run in Node.js as they should, instead of starting Pi again.

### Shared by the Orbit plugins

- **Settings at every window size.** `/bg settings` and `/bg help` fit any window from 32 columns by 10 rows up, by keys, mouse or touch. Enter or a tap switches a setting or lists its choices, `→` explains it and shows its full value, and a value you have to type comes into the input field with its command. A choice that is cut off opens in full before you can take it.
- **Updates.** Before you agree, the update command shows highlights for each plugin and offers **All notes** (`v`) for a long release. The first new session after an update shows what changed since your last version, once, whether you used `/bg update`, `pi update` or `pi install` with a version. `/bg update` also updates a second copy, such as one for a project, leaves a newer one alone, and says what it did after Pi has reloaded. In Orbit in Pi, `update.check` now looks for a newer bundle; it did nothing there before. If you pin several plugins to the same new version, their shared notes appear once.
- **Uninstalling.** If Pi Background Task is installed on its own and in Orbit in Pi, `/bg uninstall` removes only the copy in use and leaves settings and data to the other. A copy loaded from a folder or with `pi -e` no longer removes the npm installation of the same name. On a short screen you can read the question to its end, as that of an update, before Enter agrees.
- **After a Rex restart.** A pane from `/bg panes open` reconnects to a surviving task without rerunning the command. If the task ended, Pi closes only its unused shell. A page above or below gets twice the task’s height by default.
- **Rex panes.** A pane opens about 60 ms sooner, and beside Pi even if you moved an earlier one to another tab. Closing panes while Rex quits no longer starts a second Rex server that takes over your sessions.
- **Faster start.** The npm package now contains compiled JavaScript, so Pi starts and reloads faster, above all the first time after an installation.
- `Esc` ends a call of a task tool within about a second, even if `tmux` hangs. A cancelled call still waiting for the project to open no longer runs when it finally opens.
- **Quitting Pi.** Pi waits up to two seconds for all Orbit plugins to stop, even if `tmux` no longer answers. A task that needs longer to stop still ends, a few seconds after Pi. Before, Pi could stand there for 20 seconds and more.

## 0.1.1 — 2026-12-24

### Fixed

- Pi no longer shows the notes of 0.1.2 to 0.1.10 at every start. The first start after an update from one of them shows what is new since then, once.

### Upgrading from 0.1.10 or earlier

Pi does not offer a lower version number as an update. Run `pi install npm:@orbit-labs-ai/pi-background-task@latest` once, then `/reload`.

## 0.1.0 — 2026-12-24

### Changed

- Orbit in Pi plugins share a version number starting at 0.1.0. If your installed version is higher, Pi won't offer an update. Run `pi install npm:@orbit-labs-ai/pi-background-task@latest` once to reinstall.
- **`/bg` answers like the commands of the other Orbit plugins.** A mistyped subcommand, setting or value gets a hint with the right usage instead of an extension error. `/bg help`, `settings`, `set`, `reset`, `update` and `uninstall` use the same words everywhere, and `/bg status` marks a stored setting as `(file)`.
- `config.json` holds only what differs from the defaults. `/bg reset all` leaves entries alone that it does not know, such as those of a newer release.

### Fixed

- An incomplete tool call can be drawn while its arguments are still arriving. Print, JSON and RPC sessions register the tools without loading terminal widgets.
- Task calls, saved results and completion notices display external text safely, even in an older or damaged transcript. `task_wait` retains `details.waiting` on progress events.
- The task panel keeps your selection if a refresh finishes while you move.
- Task records reject mismatched IDs, unsupported versions and invalid session fields. Linked task directories and named pipes are refused. History cleanup removes only the expired task folders it verified, not unrelated files.
- Shutdown waits for tasks still starting. A failed tmux server shutdown stops uninstall. Extra arguments to `tasks`, `attach`, `clear` or `panes` now give a usage hint instead of acting on a partial command.
- Cancelling a wait during the final record write no longer loses the completion. One broken task or a failed attempt to send a notice does not hide other completions.
- A stop now rechecks the task terminal before signalling a live runner. A changed process ID, an inaccessible runner or an expired observation cannot authorize killing a different process group.
- Tasks work in folders on exFAT and other drives without hard links. Their end could not be recorded there, so every task ended with an error.
- Stopping a task in the moment after its start took a second. It is immediate now, also when Pi quits after going on to another project.
- What a command started also ends when the task's own process was killed, for example by `pkill node`. A command that ignores the closing of its terminal ran on for good, while its task read as interrupted.
- If a project cannot hold tasks, for example because other users may write to its folder, every task tool says why, and works as soon as that is fixed. Before, the tools said only that they were not initialized, until `/reload`.
- Commands and raw output (`stripAnsi: false`) with control sequences are shown as text in the transcript and in the task panel. They could restyle or rewrite the terminal.
- In the task panel, long paths keep their indent and tabs in the output no longer break the frame.
- A task whose folder is deleted, or whose record is damaged, while it runs no longer stays in the status line.
- A damaged record of a task that has ended no longer blocks `/bg uninstall`, and a damaged stop request no longer keeps the tools of a project from starting.
- Task panes also open when `rex` is not on the `PATH` but Rex for macOS is installed.

## Before the shared version number

These releases are older than 0.1.0, although their numbers are higher.

### 0.1.10 — 2026-12-22

#### Fixed

- **Esc and clearing the queue no longer lose a task’s completion message.** If Pi is busy, the message waits until Pi is idle. It counts as delivered only once it appears in the session, so reloading or resuming does not repeat it.
- **A completed task wakes only a branch that contains it.** Switching branches or receiving the result through `task_wait` while Pi was preparing a notification could trigger an extra turn. Cancelling a wait just as the task finishes no longer swallows the notification.
- **Uninstall stops if a command cannot be stopped.** Previously it could remove the package while the command kept running. Settings and task controls now stay available so you can retry.
- Updating or uninstalling could undo package changes made in another Pi session while a prompt was open or npm was running. Those changes are now preserved. If this package’s registration changed, check it and retry.
- A command that finished normally could leave background children running even after Pi quit. When the shell exits, Pi now stops the remaining processes in the task’s group. Processes that deliberately detach are left alone.
- Reading a 64 KiB page full of carriage returns could freeze Pi for over a second. Pi now handles each line without repeatedly scanning the same characters.
- A stalled tmux command could block Rex panes for every plugin in the session. Pane setup now uses a 10-second timeout per command and skips the split if setup fails.
- Quitting after the last task finished could leave a dead tmux socket behind. Cleanup also checks for sockets left by earlier versions and removes only those confirmed to be unused.

#### Changed

- Task descriptions now distinguish the result the model reads from the extra details shown on screen. `/bg tasks` completion correctly describes the current branch as the default.
- `task_wait` now warns that it has no default timeout. For a server, check `task_logs` for readiness or set `timeoutSeconds`.

### 0.1.9 — 2026-12-22

#### Changed

- **Codemode scripts get values from the task tools.** `tools.task_start()` resolves to `{ taskId, name, status, exitCode, durationMs }`, and the other tools to values of their own. They used to resolve to the text the model reads: scripts searched "Started bg_… (name); status: running." for the id, often in vain, and the agent needed another call. What the model reads after a direct call has not changed.

### 0.1.8 — 2026-12-22

#### Highlights

- Starting a task is faster. Pi checks the task’s process directly instead of starting a `tmux` process every second for each running task. Sending input takes one `tmux` command instead of five.
- Pi starts faster in projects with many tasks. The status line no longer reads the project’s whole task history, and finished records are read only once.

#### Added

- `task_logs` takes a negative `offset` that counts from the end: `-4096` reads the last 4 KiB, which took two calls and a guess before.
- A task's command gets the session variables that Pi's `bash` tool sets (`PI_SESSION_ID` and four more), so Pi Metrics counts what a `pi -p` agent started as a task spends. It used to get those of whatever started this Pi, or none.

#### Changed

- Logs read as the terminal shows them: a progress bar or spinner is its last state instead of one line per update, which filled whole pages. `stripAnsi: false` still returns the raw output.
- The `/bg tasks` panel shows twelve tasks at a time and scrolls with the selection.

#### Fixed

- A task's runner no longer hangs for good when its pane closes after its project folder was deleted: it stayed behind for days, with the command it ran. A closed pane also ends a command that ignores the hangup.
- Window titles, links and images in a task's output no longer leave fragments: `npm run dev` read as `pm run dev` with a control character.
- Tasks start again after Homebrew upgraded Node under a running Pi and deleted the version Pi runs on.
- A log page never ends inside a control sequence, whose rest opened the next page as text.
- Task names in Chinese, Japanese or Korean keep the panel's columns aligned; a task list that cannot be read for a moment no longer ends Pi.
- Text sent to a task whose tmux ended meanwhile is an error instead of a crash; a working directory whose name ends in a semicolon works.
- Quitting a Pi that started no task no longer starts tmux twice.

### 0.1.7 — 2026-12-18

#### Fixed

- Stopping a task no longer wakes the agent with a second completion. Failed stops stay visible, and clearing history only removes the records you confirmed.
- Log pages advance past malformed UTF-8. Empty dashboards fit narrow terminals, settings errors stay in the panel, and task panes reopen after a failed lookup or manual close.

### 0.1.6 — 2026-12-17

#### Changed

- **Release notes after every update.** Pi shows Pi Background Task's release notes at the first start after an update, like its own "What's New". Updates pin a version (`npm:…@<version>`), and Pi took every newly pinned version for a new install and recorded it without showing anything. `/bg update` now moves Pi's record to the new source and lists what changed since the installed release before it asks; an update made with `pi install npm:…@<version>` shows the notes it skipped once, at the next start in a new session.

### 0.1.5 — 2026-12-17

#### Changed

- **One slash command by default.** `commands.aliases` now defaults to off, so Pi Background Task registers only `/bg`; `/bg tasks`, `/bg attach`, `/bg clear` and `/bg panes` cover the short forms, with completion. `/bg set commands.aliases on` brings back `/bg-tasks`, `/bg-attach`, `/bg-clear` and `/bg-panes`.
- **A safer `/bg uninstall`.** It stops the package's processes first, then unregisters it and stops when Pi could not record that, so a failed settings write never leaves the package registered without its data, and npm never removes files that running workers use. It waits until Pi is idle and changes nothing when `settings.json` is read-only.
- The task store (`.pi/background-tasks/`) is created by the first task, with a `.gitignore`, instead of in every folder Pi opens.
- **One strip of panes beside Pi in Rex.** Task panes join the strip that Pi Antigravity's and Pi Metrics' panes form instead of splitting Pi's pane again, and the three packages change the layout one at a time: together they used to leave Pi about a fifth of the window.

#### Security

- Task records planted in a project's `.pi/background-tasks/` are not followed: links are refused, the store must be private where Unix permissions apply, and an untrusted project shows only this process's tasks.
- On filesystems that enforce Unix permissions, tasks are not stored in a project folder, or a `.pi`, that other users may write to (everyone, or a group beyond your own): they could swap the store for one whose command would run. Text for a task reaches tmux on stdin instead of its command line, where `ps` showed it to every user; task names are shown without control characters.

#### Fixed

- Tasks started from codemode survive `/reload`, `/resume`, `/fork` and `/tree`, and their completion messages still arrive.
- Stopping a task ends its whole process group (SIGTERM, then SIGKILL), and the tasks of a Pi that exited become "interrupted" instead of staying "unknown".
- Quitting Pi stops this Pi's tasks in every project it started them in, also after `/resume` into another project.
- A task that finished while `task_wait` held it raises its completion message when that wait ends without returning it; one corrupt task record no longer disables the tools or holds up the other tasks.
- Tasks run in folders whose names hold `#`, `'` or tmux formats; the private tmux server ignores `~/.tmux.conf`; a symlinked working directory (macOS `/tmp`) works; the shell limits `output.log` to at most 50 MiB.
- The update check reads npm 12's answer and uses Pi's `npmCommand` setting.
- A task record is used only when it matches the folder it lies in and the tmux socket and session derived from it, so a record planted in a repository can never read or stop the user's own tmux sessions; linked store folders are refused before anything is created.
- A running task's output reaches its log as it is printed again (the size cap had held it until the task ended); a `%` in a path no longer loses the log.
- A task whose Pi exited without stopping it (a crash, SIGKILL) is stopped and recorded as interrupted; records of Pi on another host, VM or container are left alone.
- A stop by Ctrl+C also ends what the command started in the background (`nohup`, `&`).
- Stores on volumes without Unix permissions (WSL `/mnt/c`, exFAT) work; existing stores get their `.gitignore`.
- `/bg update` uses Pi's `npmCommand` setting.
- A task's timeout holds while the session is in another project; quitting Pi stops its private tmux server and removes the socket file, which every run left behind.
- When its Pi is gone, a task's background children (`nohup`, `&`) end with it.
- A tmux check that fails (a timeout, a process limit) no longer records a running task as interrupted.
- The records of exited Pi processes are removed 14 days after their last task ended; a record larger than 1 MiB is not read.
- `/bg set` keeps what another Pi process changed meanwhile, and leaves an unreadable `config.json` as it is instead of replacing it.

### 0.1.4 — 2026-12-13

Updated the documentation. Task behavior did not change.

### 0.1.3 — 2026-12-13

No change to task behavior.

### 0.1.2 — 2026-12-11

First release of `@orbit-labs-ai/pi-background-task`, based on liming’s `pi-background-task` 0.1.1.

#### Added

- **Rex panes are built in.** Inside Rex, every new task opens a pane beside Pi that attaches to its tmux session, read-only by default, in one strip of equal panes; a pane closes when its task ends. Panes now also open for tasks that codemode scripts start, because the package opens them itself instead of watching top-level tool results.
- **One `/bg` command hub**: `tasks [all]`, `attach`, `clear`, `panes [open|close|on|off|ro|rw|status]`, `status`, `settings`, `set`, `reset` and `help`, with completion for subcommands, setting keys and values and running task ids. `/bg-tasks`, `/bg-attach`, `/bg-clear` and `/bg-panes` stay as short forms while `commands.aliases` is on.
- **Settings** in `~/.pi/agent/pi-background-task/config.json`: `rex.panes`, `rex.attach`, `commands.aliases` and `update.check`, shown in Pi's settings list by `/bg settings`. `PI_BACKGROUND_TASK_REX_PANES` and `PI_BACKGROUND_TASK_REX_ATTACH` set defaults. `/bg panes on|off|ro|rw` now persist instead of lasting until Pi restarts.
- `/bg update` updates the package in place through Pi's package manager and reloads; with `update.check` on, Pi looks for a newer release once a day. `/bg uninstall` stops this Pi process's tasks, closes their panes, removes the registration and `~/.pi/agent/pi-background-task/`, and reloads.
- Tool annotations: `task_status`, `task_logs` and `task_wait` are read-only, `task_kill` is destructive.

#### Changed

- Codemode scripts and tool search can call all six tools in the `background_tasks` namespace without listing them in every request.
- tmux is checked when the first task starts, not at every session start, and the one-second check runs only while this Pi process has live tasks.
- Pi loads the TypeScript sources directly and the task runner ships as plain JavaScript, so there is no build step; `@earendil-works/pi-ai` is no longer needed.
- Listing tasks reads each task record once instead of twice, finished tasks are no longer watched, and bursts of task changes refresh the status line once.

#### Fixed

- A task could be reported as `interrupted` right after `task_start`, losing its exit code, when its state was read before tmux had created the session.
- Stopping a task right after starting it recorded `interrupted` instead of `cancelled`: the runner now handles stop signals before it waits at the start gate, and a requested stop wins when a session ends without a result.
- Several waits on one task finishing together could fail with `EEXIST`, and concurrent updates of a task's record could lose a change; record updates now run one after another and temporary files never collide.
- Overlapping completion checks could wake the agent twice for the same task.
- One-second checks could pile up when tmux answered slowly; a check now starts only after the previous one ended.
- More than ten concurrent `task_wait` calls printed a `MaxListenersExceededWarning`.
- A failed pane operation, or one that finished after `/reload`, `/new` or `/resume`, blocked every later pane until Pi restarted, and could raise unhandled errors.
- In the task panel, moving the selection while a log tail was loading showed no output, or the previous task's, until the next refresh.

#### Upgrading from `pi-background-task`

Run `pi remove npm:pi-background-task`, `pi install npm:@orbit-labs-ai/pi-background-task`, then `/reload`. Task records and running tasks carry over.

## Upstream history

Both versions of `pi-background-task` below were released by liming on 2026-09-08.

### Version 0.1.1

- The README screenshots are in the npm tarball, so Pi Gallery and jsDelivr can render them.
- TypeScript source stays in GitHub; npm receives the compiled runtime and declarations.

### Version 0.1.0

- Six Pi tools to start, inspect, read, type into, wait for and cancel background tasks.
- tmux-backed PTY execution with complete log capture and durable results.
- Task visibility that follows Pi's session tree across resume, fork, new sessions and reload.
- An event-driven `/bg-tasks` panel.
- Batched completion wake-ups, wait deduplication, task timeouts and runtime ownership isolation.
