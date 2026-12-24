# Orbit in Pi changelog

English | [简体中文](./CHANGELOG.zh-CN.md)

## 0.1.1 — 2026-12-24

### Pi Background Task 0.1.1

#### Fixed

- Pi no longer shows the notes of 0.1.2 to 0.1.10 at every start. The first start after an update from one of them shows what is new since then, once.

#### Upgrading from 0.1.10 or earlier

Pi does not offer a lower version number as an update. Run `pi install npm:@orbit-labs-ai/pi-background-task@0.1.1` once, then `/reload`.

### Translator 0.1.1

#### Fixed

- Pi no longer shows the notes of 0.5.0 to 0.7.5 at every start.

#### Upgrading from 0.7.5 or earlier

Pi does not offer a lower version number as an update. Run `pi install npm:@orbit-labs-ai/translator@0.1.1` once, then `/reload`. For Claude Code, see [Install](./README.md#install).

## 0.1.0 — 2026-12-24

- Install all Orbit plugins with one Pi package. Update them together or uninstall one plugin without removing the others.

### Pi Antigravity 0.1.0

#### Added

- With `commands.native` on, type `/usage` followed by a space and press Tab for `all` and your account IDs.
- Changing `acp.mode` to `default` in `/agy settings` or with `/agy set` now warns if AGY still suppresses permission prompts.

#### Changed

- Short commands such as `/agy mode plan` now show the setting they changed: `acp.mode = plan`.
- `/agy login` still works. For account suggestions, type `/agy accounts login` followed by a space.
- `/agy usage` aligns the quota bars and percentages so you can compare accounts.
- Help, settings, update and uninstall prompts under `/agy` now match the other Orbit packages.
- Edit cards show before-and-after text. Edits supplied only as a unified diff no longer appear in the card.

#### Fixed

- Loading or uninstalling Pi Antigravity now leaves other packages' data folders alone, even if those packages are no longer installed.
- `/agy commands` shows the active conversation's commands even if AGY sent the list at startup or you switched profiles.
- Cancelling a sign-in or closing AGY while Pi waits for a code frees the account slot immediately. A cancelled or failed sign-in no longer deletes conversations you kept after removing an account or uninstalling.
- Account edits preserve unknown entries and extra fields in `config.json`. If another window changes the same account, the edit stops instead of overwriting it.
- Account removal and `/agy uninstall` leave newly added or replaced account homes alone. Only the homes you approved are deleted.
- Pi Metrics counts the full turn, including `/agy btw` side questions, even when AGY has saved only some steps. Late steps are not counted again.
- Two Pi windows on the same session no longer overwrite each other's usage records. Accounts with matching conversation IDs are billed separately.
- A temporary read failure no longer discards session bindings or pending usage. A damaged `sessions.json` is set aside as `sessions.json.damaged`.
- Esc stops a reply immediately, even while Pi waits for the final usage counts.
- Closing a session cancels pending pane and web page opens. If Rex cannot close a pane, Pi keeps track of it and retries on the next close.
- Helper processes stop with AGY, even if they ignore the first stop request.
- The Swarm status line above the editor clears as soon as the Swarm finishes.

### Pi Background Task 0.1.0

#### Changed

- Orbit in Pi plugins share a version number starting at 0.1.0. If your installed version is higher, Pi won't offer an update. Run `pi install npm:@orbit-labs-ai/pi-background-task@0.1.0` once to reinstall.
- **`/bg` answers like the commands of the other Orbit plugins.** A mistyped subcommand, setting or value gets a hint with the right usage instead of an extension error. `/bg help`, `settings`, `set`, `reset`, `update` and `uninstall` use the same words everywhere, and `/bg status` marks a stored setting as `(file)`.
- `config.json` holds only what differs from the defaults. `/bg reset all` leaves entries alone that it does not know, such as those of a newer release.

#### Fixed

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

### Pi Metrics 0.1.0

#### Added

- `/metrics summary` shows the same report as `/metrics`. Tab now suggests `summary`, `accounts`, pane and footer options, and setting names.

#### Changed

- Each dashboard tab starts with its key figures. Related values line up in columns below, side by side on wide screens. Words and symbols replace most abbreviations and color cues.
- `/metrics help` shows the arguments each subcommand accepts. An unknown subcommand is named in the reply. Outside the interactive terminal, `/metrics settings` lists the current values.
- For a child session, the token total now sums input, output and cache tokens. `API-eq` identifies estimates for providers Pi recognizes as subscriptions.
- `/metrics details` clarifies that child usage in top-level tool reports already counts toward native totals.

#### Fixed

- Reopening a session no longer counts a subagent twice when its ID or step differs from the name or position in the saved result. Reusing a tool-call ID in a later reply no longer merges two workers.
- A continued child’s session file no longer adds earlier runs to the latest one. If a tool and a linked run report the same usage for that child, the footer flags the possible overlap instead of adding it twice.
- A `pi -p` run now accounts for large child files before it starts and before it exits, so the parent neither pays for old work nor misses the last reply.
- A resumed session shows which model answered and which thinking level the provider received.
- When call IDs repeat, Codemode restores each script and nested call with its own name, arguments, timings and cost.
- Context shows edits in the middle of a request. It distinguishes hook messages from saved messages of the same length and matches each saved copy only once.
- Context keeps the selected item when token counts reorder categories. Folding a category with Left selects that category rather than its neighbor.
- Inspector search accepts phrases with spaces. Backspace removes a whole emoji or accented letter.
- The dashboard follows Pi’s light or dark theme, with stronger contrast for text and figures. Press `t` to switch manually.
- Outside Rex, the dashboard covers the full terminal width so chat text no longer shows at the edges. It stays inside the pane even during very narrow resizes.
- Model settings, request status and message roles stay on one dashboard line even if they contain line breaks or terminal controls.
- Agents with long IDs open in the Rex pane. If Rex cannot close the pane, `/metrics pane close` reports the failure and lets you retry.
- If another Pi updates the package, an open Pi session keeps using the matching version of its dashboard.

### Pi Models 0.1.0

#### Changed

- Pi Models finds and masks credentials in tool results faster, even after many token refreshes.
- When pi.dev does not answer, `/model` now says so for your added accounts too ("Could not refresh …; showing cached models."), once per provider. Pi's own code now fetches their model lists.
- If you answer No to `pi --pi-models-uninstall`, the session goes on as usual. It used to miss sign-ins from other Pi windows and Gemini keys supplied by a command until the next `/reload`.
- The start notice names what a setting accepts when it ignored your value.

#### Fixed

- Account and provider names taken from the settings cannot change terminal formatting.
- Damaged model entries in the cache are ignored. If Pi supersedes a catalog write, another waiting account can save the shared list.
- Pi Models reads Pi’s JSON files up to 16 MiB. If the first read of `auth.json` fails or the file is too large, Pi replaces affected tool results with an error. If a later read catches a partially written file, the guard can use the last valid copy.
- A new model-list refresh starts its own request when all callers of the previous one have cancelled.
- Saving a new account keeps unrecognized fields and skipped entries. The legacy Pi Metrics move verifies the destination on disk before clearing the source and leaves invalid or newer formats alone.
- Uninstall checks again before removal if another session changes your accounts, a sign-in or a provider you were asked about. Unrelated edits survive, including in a large `models.json`.
- An invalid account entry cannot replace a built-in provider or Google Decisions. Uninstall no longer claims a built-in login or a login method the account cannot use.
- Gemini Decision 1 masks echoed keys in errors, ignores attempts to override its key header, and respects cancellation during a reply. A payload replacement of `null` and the default endpoint work as before.
- A command-backed Gemini slot no longer reuses an old key after its environment changes or the slot is removed. A late lookup cannot replace a newer one.
- The credential guard now checks tool-result metadata as well as visible text, snapshots dynamic fields, and still masks a value when a map or set already contains its redaction marker. An image containing a literal stored secret is withheld.
- **An error of Gemini Decision 1 could show a stored key in full** if the key contained a line break, for example two keys pasted at once. Such a key is now passed over without being quoted, and the next key is used.
- A new Gemini key takes effect immediately when you replace a rejected key. It no longer inherits the old key’s cooldown of up to 5 minutes.
- A key stored with spaces around it is now also hidden when a tool prints it without them.
- A new account that cannot be saved, because `config.json` has a typo or its folder is read-only, works until Pi exits, and the start notice says why it was not saved.
- `pi --pi-models-uninstall` no longer signs out accounts that a standalone `model-accounts.ts` or `google-decisions.ts` still uses. If `models.json` contains comments, it stays as it is, and the question tells you what to remove from it yourself.
- Accounts that two Pi windows save at the same moment are both kept.
- A sign-in that another Pi window stores just as this one starts now appears here too. On macOS it could go unnoticed until the next one.
- An empty variable in a login's own environment now falls back to Pi's environment, as it does in Pi.

### Pi Notify 0.1.0

First public release of `@orbit-labs-ai/pi-notify` for macOS.

#### Added

- Pi Notify sends a notification when Pi finishes a turn and waits for you. The package includes the `pi-notify` command-line tool, so Pi does not need it on your `PATH`.
- `/notify` opens the settings in Pi. Use `/notify test` to check delivery, `/notify off` to silence alerts and `/notify on` to resume them. The command also supports `set`, `reset`, `update`, `uninstall` and `help`, with completion.
- In `~/.pi/agent/pi-notify/config.json`, turn alerts on or off (`alert.enabled`), choose a banner, a dialog, both or sound alone (`alert.mode`), set the sound or mute it (`alert.sound`) and set how long dialogs stay open (`dialog.seconds`). The terminal bell (`alert.bell`) and daily update checks (`update.check`) are off by default.
- Added a reusable desktop notification adapter.

#### Fixed

- If a notification fails, Pi shows one short warning without the command-line tool’s prefix.
- The desktop notifier reads each field once and reports unreadable fields without exposing the underlying error. If the host disposes of the notifier while creating a notification, the notification closes immediately.

### Pi Rich Content 0.1.0

#### Security

- Local HTML and SVG files now stay offline in the viewer, including attachments, linked files and files opened with `artifact(path)`. Scripts can still read non-hidden files in and below the same folder. `artifacts.libraries` applies only to pages created with `artifact(html)`.

#### Added

- **Read attachments beside the chat.** Click a label such as `[PDF #1]` in the input box, the bar above it or a sent message. Thumbnails work the same way. Command+click (Ctrl+click on Linux) opens the file in its usual app.
- **Read documents in the viewer.** Open PDFs, Word, PowerPoint, Excel, CSV and TSV, OpenDocument, legacy `.doc`, `.xls` and `.ppt` files, web pages, Markdown, source code, pictures, audio, video and folders. On macOS you can also read RTF.
- Jump to a page, zoom, search or enter a document password. Copy text with paragraph breaks and cells in columns. Large PDFs load a page at a time. The viewer also reads GB 18030 text and tables.
- When Excel formulas have no saved results, the viewer calculates values for cells and charts without changing the file. If it cannot calculate a formula, it shows the formula itself.
- The model can show a report or spreadsheet with `artifact`. Links to documents in answers open in the viewer, too. Links to source files still open in your editor.

#### Changed

- The package includes third-party notices and links to the source of elkjs. Exported HTML includes notices for its embedded styles, fonts and scripts.
- Attaching or viewing a file makes no copy. The viewer reads the original and follows changes. It opens beside the chat when there is room and uses the full screen otherwise.
- For attached documents and files attached from outside the project, Pi blocks `edit` and `write` on the original and directs the model to one working copy per file and session. Project text and source files are still edited in place.
- `/rich help` now explains each subcommand separately.
- Markdown documents can now contain up to 3,000 formulas and 2 MB of text, up from 128 formulas and 256 KB.
- The installation takes less space because it includes only the parts of Mermaid and the PDF reader needed for display.

#### Fixed

- `/reload` keeps draft attachments, their undo history and the links in sent messages. Undo no longer adds a suggested bracket or list marker after a reload.
- Prompt history, `/tree` and sent labels keep each picture tied to its own file, even when two prompts have the same text or two files contain the same picture.
- Ending a session cancels unsent artifact replies and prompts still waiting for image compression.
- Canceling an artifact update before it starts leaves the saved page and the viewer alone. Switching pages no longer lets one page save a download after you click another.
- The viewer reports missing files and pages that stop responding after a click. Closing a page during a reload no longer keeps Chrome running.
- If Pi cannot read your settings, it explains the problem and uses defaults without overwriting the file.
- In full screen, copying through the end of an answer keeps the last table row tab-separated and omits the last code border. Two identical display formulas in the selection are both copied.
- Resizing the editor or a long conversation no longer loses formulas or their formatting. Switching terminals frees the old images. New formulas and pictures keep appearing even in very long sessions.
- `render.placeholders` now applies to pictures and diagrams as well as formulas. Visible previews load first, and `/rich repaint` can restart a stalled renderer.
- After a change of font size or display, untouched pages redraw at the new resolution. Pages you have used keep their state until you reload them.

### Translator 0.1.0

#### Changed

- Translator is included in Orbit in Pi and remains available on its own as `@orbit-labs-ai/translator`. The source is now in `Pi/translator`. If you installed from a clone, move your config and records with it and update the link.
- Orbit in Pi plugins share a version number starting at 0.1.0. If you have a higher version such as 0.7.5, Pi won't offer an update. Run `pi install npm:@orbit-labs-ai/translator@0.1.0` once to reinstall. Your settings, history and Claude Code registration still work. See [Install](./README.md#install).
- The package and Claude Code plugin now link to `Orbit-Labs-AI/Orbit-in-Pi` for source, documentation and issues.
- The Pi package listing and both guides now show an example Pi session with synthetic prompts and responses, including the Chinese original, English prompt and translated answer.

#### Fixed

- The opt-in `npm run eval:live` now translates answers as well as prompts. It reports skipped cases separately instead of counting them as passes. Both directions can incur charges.
