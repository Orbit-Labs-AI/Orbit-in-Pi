# Changelog

English | [简体中文](./CHANGELOG.zh-CN.md)

## 0.1.13 — 2027-01-01

- **Swarm and orchestration can run unattended with `acp.mode = always-proceed`.** Choosing `always-proceed` (or aliases `bypass` / `yolo`) launches AGY's orchestration process with `--dangerously-skip-permissions`, maps the wire mode cleanly to `auto`, and auto-approves non-plan permission requests from both foreground and background Swarm workers without opening interactive dialogs. Toggling the mode starts a fresh orchestration process so permission flags never leak across modes, while `/plan` still requires review.

## 0.1.12 — 2026-12-29

- **Gemini works with Pi's tools again without a question for every call.** In 0.1.11 each call of a Pi tool opened an “AGY permission” dialog, and in `pi -p`, JSON and RPC runs it was refused, so an ordinary turn stopped at its first tool. Pi's own tools pass again in every mode: they keep Pi's permission rules.
- **AGY can read and edit again without a terminal.** In 0.1.11 Pi also refused requests for AGY's own reads, edits, searches and thinking. `accept-edits` and `auto` approve them again unless an AGY rule, protection or hook requires confirmation.
- Without a terminal, Pi follows the conversation's current permission mode. It could approve a read or edit in a `/plan` workflow because the default mode allowed it.
- The permission dialog also shows the details AGY gives for asking, such as the rule that matched.
- A question from AGY shows the words of your choice before you submit it. It showed the number behind them.

## 0.1.11 — 2026-12-29

### Swarm and subagents

- **See in the chat which agent speaks to whom.** In a Swarm, and when AGY starts subagents, every message names its sender and receivers, with role, model and task: `coordinator → parser`, `parser → coordinator`, `you → coordinator`. What an agent did before it spoke is one row that opens with a click. A reopened session shows the same, and no model is sent these rows.
- **See what every agent does right now.** The rows above the input field show who works, waits, needs approval, is done or has failed, what each one is doing and the newest message, from 32 columns up.
- **Read everything with `/agy activity`.** It lists what the agents said and did, down to every argument and result, and follows live. `/agy activity @parser` opens one agent, `/agy activity #12` one message. A Swarm also has an entry in the row below the input field.
- **A Swarm that works is no longer cancelled because its coordinator is silent.** Steps and messages of its agents, a command that still runs and an answer of up to ten minutes count as activity. If nobody does anything, Pi warns you halfway through the time limit.
- **A Swarm that is over lets go of the session.** One idle agent, or a Swarm that had ended together with Pi, used to send all your messages to AGY's own prompt and tools until you ran `/agy swarm close`. The final card, `/agy activity` and `/agy swarm status` agree on who finished, even when the coordinator dismissed its workers before writing its summary. Only agents interrupted at work are marked `stopped`.
- **The Swarm board opens beside Pi with Homebrew's `tmux` too.** Rex doesn't know the `PATH` of your shell, so the panes of the board, `/agy tasks` and `/agy subagents` did not open on a Mac. They now also find tmux sockets under your `TMUX_TMPDIR`. Answer AGY's setup questions in the pane once per account. The board, task list, agent list and `/agy diff` wait up to five minutes for setup or a folder trust decision, then open automatically.
- A Swarm goes on and delivers its report after you move to another branch with `/tree`. What its agents use while another session is open is counted, and a conversation ID quoted in a task no longer counts as an agent.

### Commands

- **Start anything AGY offers with `/agy run <command>`:** your own skills, those of plugins and new workflows, with completion. `/agy commands` lists them with AGY's descriptions: search, pick one and add its task in the input field. `/agy skills` opens the same list instead of naming folders.
- **An AGY command always runs as a command.** `/agy swarm` and the others now also work as the first prompt of a session, after `Esc`, and next to hidden notes of other extensions. Before, they could reach the model as plain text, or a note could start a workflow of its own.
- **Commands wait for their turn.** What you enter while Pi works or compacts, such as `/agy goal`, runs once Pi is idle, one command after another, on the account and model shown when you entered it. It used to go into the running turn as text. `Esc` takes back what waits and says so.
- **Reports fit every window.** `/agy status`, `accounts`, `usage`, `models`, `context` and `orchestrator` open in a panel for a phone as well as a wide screen, with whole percentages, prices and conversation IDs. Long texts such as `/agy changelog` can be read to the end; they were cut after 40 lines.
- A command that AGY does not offer costs no turn: Pi shows what it does offer.
- Your answer to a workflow such as `/agy grill-me` goes to that workflow, chosen or typed, and before the next waiting command starts.
- `/agy status` shows how much space the conversation databases of the active account take, and how to preview a cleanup. `/agy help` says where to find AGY's own screens, such as `/config`.

### Questions and permissions

- **Answer AGY's forms in Pi.** A question from AGY or one of its agents opens as a form: check the defaults, change the answers, submit. They go straight to the conversation that asked, without another chat message. Long options keep their full text; they used to be cut in the answer.
- **See what you allow.** A permission shows the arguments as AGY's hooks left them, the complete edit and only the choices AGY offers. You can approve once you have read it to the end. `Esc` never allows anything.
- **Typing no longer answers by accident.** A dialog that opens while you type takes only `Esc` until your keys and clicks have paused for half a second. Before, a stray `Enter` picked the first choice.
- Several requests wait in one queue, and the time you take does not count as inactivity. What an agent asks stays open when its coordinator's turn ends; it used to vanish and count as refused.
- On a short screen you can read the full account name and path before you agree to remove an account or delete its local data.

### Turns

- **A hung `agy` is replaced without restarting Pi.** Every further message used to go to the same dead process. `/new`, `/resume`, `/tree` and `/fork` no longer freeze for up to 20 seconds either.
- **A new model or thinking level takes effect during a turn**, with the result of the tool that runs. Changes to Pi's own prompt reach AGY at the same moment. Both used to be ignored until the next turn or for good.
- A message sent into a running turn is not lost when AGY ends or refuses it at that moment: it goes along with the next prompt.
- A message with a `[Reply #1]` chip of Pi Rich Content waits for its quotation and comment, also while AGY works.
- When AGY reads files or its board several times in a row, the calls share one row that opens. Edits, commands, artifacts and failures keep a card each.
- An opened card shows all the text the session has; it used to end after 120 lines. After 200 steps in one turn, the chat says how many it leaves out.
- A call that AGY announced and never made leaves no card and no longer holds up the turn. A call that begins and ends at once keeps its output, and one that still runs is not shown as done.

### Cost and files

- API-equivalent costs follow Pi's price for the same chat model, such as Gemini 3.5 Flash, Claude Opus 5.6 and Sonnet 5.6. The price of another provider or an image model can no longer replace it.
- Pi stops retrying when AGY says when a used-up quota resets. Short rate limits are still retried.
- Pictures from AGY no longer make the session file larger by their full size: Pi keeps only type and size.
- `sessions.json` is smaller and written faster: with 736 saved conversations, a change takes 4 ms instead of 16.
- Pi windows that start together run `agy update` once a day, not once each.
- A damaged usage record no longer hides a valid one when you resume a session.

### Shared by the Orbit plugins

- **Settings at every window size.** `/agy settings` and `/agy help` fit any window from 32 columns by 10 rows up, by keys, mouse or touch. Enter or a tap switches a setting or lists its choices, `→` explains it and shows its full value, and a value you have to type comes into the input field with its command. A choice that is cut off opens in full before you can take it.
- **Updates.** Before you agree, the update command shows highlights for each plugin and offers **All notes** (`v`) for a long release. The first new session after an update shows what changed since your last version, once, whether you used `/agy update`, `pi update` or `pi install` with a version. `/agy update` also updates a second copy, such as one for a project, leaves a newer one alone, and says what it did after Pi has reloaded. In Orbit in Pi, `update.check` now looks for a newer bundle; it did nothing there before. If you pin several plugins to the same new version, their shared notes appear once.
- **Uninstalling.** If Pi Antigravity is installed on its own and in Orbit in Pi, `/agy uninstall` removes only the copy in use and leaves settings and data to the other. A copy loaded from a folder or with `pi -e` no longer removes the npm installation of the same name. An account you signed in to again meanwhile stays signed in. On a short screen you can read the question to its end, as that of an update, before Enter agrees.
- **After a Rex restart.** The `/agy swarm board` pane comes back for the same account and conversation. This does not restart agents or replace a shell you have begun to use.
- **Rex panes.** A pane opens about 60 ms sooner, and beside Pi even if you moved an earlier one to another tab. Closing panes while Rex quits no longer starts a second Rex server that takes over your sessions.
- **Faster start.** The npm package now contains compiled JavaScript, so Pi starts and reloads faster, above all the first time after an installation.
- **Quitting Pi.** Pi waits up to two seconds for all Orbit plugins to stop, even if `rex` or `agy` no longer answers. Before, an open pane of AGY could keep it for 20 seconds and more.

## 0.1.0 — 2026-12-24

### Added

- With `commands.native` on, type `/usage` followed by a space and press Tab for `all` and your account IDs.
- Changing `acp.mode` to `default` in `/agy settings` or with `/agy set` now warns if AGY still suppresses permission prompts.

### Changed

- Short commands such as `/agy mode plan` now show the setting they changed: `acp.mode = plan`.
- `/agy login` still works. For account suggestions, type `/agy accounts login` followed by a space.
- `/agy usage` aligns the quota bars and percentages so you can compare accounts.
- Help, settings, update and uninstall prompts under `/agy` now match the other Orbit packages.
- Edit cards show before-and-after text. Edits supplied only as a unified diff no longer appear in the card.

### Fixed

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

## 0.0.24 — 2026-12-22

### Security

- **The permission dialog shows the whole command.** It cut a command after about 190 characters without a sign, so an end such as `; rm -rf ~/Documents` could be approved unseen. A request too long for the screen now comes in parts, with "Read on" ahead of "Allow". Every edit is shown, with the number of lines left out.
- Characters that draw nothing or change the direction of the text are written out in that dialog, such as `\u{1b}`, so they cannot hide a part of a command.
- **`/logout` deletes the account's Google sign-in from this computer** and ends the AGY processes that use it. Until now only Pi forgot the account: the sign-in stayed on disk, and running processes stayed signed in.

### Fixed

- **Pi no longer compacts a session because one AGY turn read a lot.** After a `/agy boost`, `goal` or `swarm` turn whose steps read more than a million tokens together, such as 12 steps of 90,000, Pi took the sum for a full context and replaced the history with a summary. A context that is really full is still compacted.
- **A running Swarm's report arrives after a compaction**, whether Pi starts it or you do. It was lost without a word.
- **When you switch accounts while a tool runs, the chosen account goes on.** The turn stayed on the first account and its quota, its tokens were counted twice, and the model was told to follow every earlier prompt again. The chosen account now takes over with the tool's result, and both accounts keep their conversations, also when you switch back.
- **AGY reads the context from the provider's cache again.** Pi's prompt changes once its MCP servers have connected, and AGY then read the whole context anew: at the second prompt of every session, and up to twice after a restart. For 200,000 tokens of Gemini Carbon that is $0.80 instead of $0.04 at API prices. A conversation now keeps the prompt it began with, and later changes go with the next message.
- **Images are part of the history an AGY conversation gets** after a model switch, `/compact` or `/tree`. They used to vanish without a hint. The newest go along, up to 10 and 10 MB together, and every other one leaves a note. When the history has to be shortened, the model also gets the path of a file with all of its text.
- **Esc ends a run at once, also while AGY opens a conversation.** That took up to 40 seconds, and the run then ended as an error.
- Choosing an Antigravity model while another model's tool runs no longer ends the run with "No user message to send to Antigravity". The same error could follow a message you sent during a turn.
- What AGY has stored is not sent again. After every Esc the handed-over history, up to 150 kB, went along once more, and every automatic retry added the same prompt to the conversation. What AGY did not store is still sent.
- `/fork` and `/clone` count the usage they inherit once instead of reporting it to Pi Metrics again, and the first prompt after `/fork` no longer repeats history the new conversation already holds.
- Adding an account in two open Pi windows keeps both. The second sign-in used to replace the first one.
- `/agy btw` reports what it used to Pi Metrics, and Esc stops it. It looked free and could not be stopped.
- The usage of Swarm workers counts for the account that ran them, not for `antigravity`, which no longer exists.
- When AGY needs more than 20 seconds to load a long conversation, its old messages no longer appear as new replies.
- A step that a killed agy left unfinished no longer holds back the exact usage of all later ones.
- The logs of accounts that no longer exist are removed.
- Updating or uninstalling could undo package changes that another Pi session made while a question was open or npm was running. Those changes are now kept. If the registration of Pi Antigravity itself changed meanwhile, the command asks you to run it again.

### Changed

- The notice after a switch to an Antigravity model says what the model gets of the session, instead of promising a seamless hand-over.

### Notes

- The guide explains how and why Pi Antigravity adjusts Pi's prompt for AGY. It also clarifies that `agy` writes its own process logs and the plugin does not redact them.

## 0.0.23 — 2026-12-22

### Added

- **AGY models can use tools that no codemode script can call**, such as Pi Rich Content's `artifact`, which shows an interactive page beside the chat. AGY was given `codemode` alone, so its models had no way to such a tool. Pi's own list decides which ones these are, and a session keeps its AGY conversation when one is added or removed. Everything else still goes through `codemode`.

## 0.0.22 — 2026-12-22

### Fixed

- **A session keeps its AGY conversation when AGY cannot open it at once.** When AGY had to open a conversation again, after a restart of Pi for example, any error and any wait of more than 20 seconds (a slow network, another process holding the conversation's database) made Pi Antigravity start a new one without a word. The model then worked from an extract of the history, and nothing of the context came from the provider's cache. The conversation is now loaded the way AGY asks for. If that fails too, the turn is not sent and Pi tries it again. Only a conversation AGY no longer has, or cannot open for three turns in a row, is replaced, and the transcript says so.
- **A Pi update no longer costs a session its AGY conversation.** An update can change the description of the `codemode` tool, which names a file of the installed Pi release, and any changed description made Pi Antigravity start a new conversation with at most 150 kB of the history. AGY reads the tools again whenever it opens a conversation, so the conversation now goes on whole. Its first request after the update still reads the context anew, because the tools ahead of it changed. Only other carrier instructions, which AGY keeps from the start of a conversation, need a new one.
- A session AGY closed is opened again instead of being replaced by a new one. When only the prompt found it closed, every later turn failed with `Session not found`.

## 0.0.21 — 2026-12-22

### Fixed

- **New models appear on every machine.** The model list was read with the standalone agy's sign-in. On a machine without one, the list of an earlier agy release stayed for good, and `gemini-helium` counted as unknown. It is now read with the first of Pi's Antigravity accounts that is signed in. `pi -p` and `pi --list-models` end before a background refresh does, so they wait for the list once after an agy update.
- A subagent's card names the agent and its task again: AGY 1.6 renamed the arguments it was read from. A command's card shows the command, and a failed call says why.
- A Swarm no longer fills the transcript with `🐝 Swarm 0 working · 0 waiting`, also in sessions recorded before.

## 0.0.20 — 2026-12-22

### Fixed

- **`/compact` with an Antigravity model keeps the whole conversation.** AGY cuts one message after about 190 kB and Pi was not told. Pi asks for a summary in one message, with the instructions at the end, so in a long session the model saw neither the instructions nor most of the conversation, and Pi replaced everything with a summary of its beginning. The start of such a request now travels in the system prompt of its own AGY session, which takes 900 kB whole.
- **Switching to an Antigravity model keeps the conversation.** An AGY conversation that has not seen the history, or the turns another model took since, got 24,000 characters of it at most. It now gets up to 150 kB, with the newest tool calls and results in more detail.
- **A long prompt keeps its end.** A pasted log of more than 190 kB lost its end, usually the question after it. Such a prompt, or a message sent while a turn runs, now arrives as its head and tail with the path of a file that holds all of it.
- When AGY's own agent fails, the turn ends with an error. It ended like an answer, with the error as its text.

### Changed

- **Tool results of up to 48 kB reach the model whole.** They were cut to a 10 kB preview, so reading a source file took several requests, or the model went on without the middle. A longer result shows 48 kB of head and tail, and the error at the end of a long failed script is always there. AGY only takes long results in the field for errors, so the model is told to go by their first line (`Script completed`); results with images still stop at 10 kB.
- The first prompt after this update starts a new AGY conversation in sessions that already have one, because the model's instructions changed. It gets the history as described above.

## 0.0.19 — 2026-12-22

### Fixed

- **Pi keeps other models' prompt cache warm again while you are idle.** Pi Antigravity listened to Pi's `turn_end` event in every session, also when no Antigravity model was in use. While any extension handles that event, Pi stops refreshing the prompt cache between runs as soon as the conversation holds a compaction or an extension's message, without saying so ([earendil-works/pi#10956](https://github.com/earendil-works/pi/issues/10956)). The next prompt after five idle minutes then paid for the whole context again. AGY's tool cards are now written when the next turn starts, a compaction begins or the run ends, in the same place in the transcript.
- **No more keychain dialog when an account's sign-in is renewed.** agy renews an account's token when it starts more than an hour after the last time. macOS then asked "A keychain cannot be found to store …", and agy waited five seconds for an answer before it used the account's own token file. It now uses that file at once. An account home with keychains of its own keeps them.
- **Gemini Helium at its own price.** It was billed at Neon's rate, twice the real one ($1.50 per million input tokens, $7.50 output, $0.075 cached), and Pi Metrics listed its replies under a second name, `gemini-4-helium`. Costs already saved in a session stay as they are.
- The transcript no longer says `AGY mode → accept-edits` after a resume or a restart of the AGY process. It names a mode only when AGY switches it itself.

### Changed

- **Written for AGY 1.6.1.** The offline model list has Gemini Helium and Google's current names, and `/agy orchestrator` offers the Orchestrators your account has, such as Neon and Carbon (Google no longer lists Argon). Helium is the first suggestion for an Orchestrator's executor.
- From 12 January 2027 Google bills tokens written to the cache of Gemini 4 models at 1.25 times the input price ([announcement](https://aistudio.google.com/docs/caching)). API-equivalent costs follow from that day.

## 0.0.18 — 2026-12-18

### Fixed

- Delayed SQLite steps no longer repeat usage already accounted for across reloads. Late child steps, stale contexts and multiline quota descriptions are handled.
- An evicted ACP session recovers with history after a prompt change. A queued steer keeps tool images and text after a bridge disconnect. Discussion of summaries or commands no longer truncates history, and switching branches clears old queued actions.
- Commands, refreshed models, context windows and sidecars follow the selected account. Account removal preserves concurrent additions. Closing a pane releases its shared layout position.
- Codemode-only mode exposes no direct tools if codemode is absent. Ambiguous calls are refused, late calls fail promptly and native jobs pause inactivity timers. Aborted or replaced permission prompts cannot grant access. Diagnostic entries mask common credential formats. The frame limit applies to individual UTF-8 lines.

## 0.0.17 — 2026-12-17

### Fixed

- Long-running Pi tool calls (such as `codemode` commands taking more than 3 minutes) no longer hit AGY's default 3-minute MCP timeout and fail on completion with `No user message to send to Antigravity.`. The strict carrier's `mcp_config.json` now sets `timeoutSeconds` to 1800 (matching the MCP bridge's 30-minute park window); if an MCP bridge call still closes or times out while Pi is running a tool, the bridge stops the orphaned AGY turn immediately instead of letting AGY loop on unreadable retries, and Pi resumes the same Antigravity conversation with the finished tool result automatically.

## 0.0.16 — 2026-12-17

### Highlights

- **Follows agy updates.** `agy update` rewrites the agy executable in place, and warm AGY processes kept running the earlier release until Pi restarted. Now idle processes are replaced on the next turn, a running turn finishes first, and an orchestration process that still reports work (a Swarm, a Boost) is kept until it has been quiet for two minutes; the cached model list of another release is read again. `agy.update` (on by default) runs agy's own updater at most once a day when Pi starts in its terminal UI, so every machine follows Google's releases, and `/agy status` names the installed release and processes still on an earlier one.
- **Faster first turn.** A carrier warmed at session start now boots AGY's backend (sign-in, token refresh, model list) with `session/list`, which opens no conversation; the first turn used to wait for it, including the 5 s keyring timeout an isolated account hits when it signs in.
- **Every AGY step billed once, exactly.** A finished turn waits up to 3 s for its SQLite steps while they add up to less than AGY's own count of the turn. When AGY's count still has to be used, the steps it covered are recognised when SQLite shows them, instead of being billed again as out-of-turn usage. Print, JSON and RPC runs report what the agents of `/boost`, `/teamwork`, subagents and workflows did before the run ends.
- **Quota for Pi Metrics.** After AGY work the account's quota is read with `agy usage` (no model call, at most once a minute per account) and reported to Pi Metrics 0.0.26 and later, which shows what is left and what the session used. `/agy usage` shows the remaining quota to the precision AGY reports. `quota.track` turns this off.
- **Release notes after every update.** Pi shows Pi Antigravity's release notes at the first start after an update, like its own "What's New", also when the update pinned a new version; `/agy update` lists what changed since the installed release before it asks.

### Changed

- **Written for the latest agy only.** The carriers that held Pi's prompt themselves, one per prompt, for agy releases before 1.5.28 are gone, and so are the snake_case capability names AGY sends beside the ACP ones. An agy that cannot append Pi's prompt per session now fails the turn with a request to run `agy update` (never AGY's own prompt and tools), and the next turn uses the updated release. `/agy status` no longer tags "prompt per session", which every supported agy does.

### Notes

- AGY 1.5.31 and 1.5.32 advertise `/usage` over ACP on both profiles; `/agy usage` and `/agy context` already read the same counts without a conversation turn.
- New settings: `agy.update` and `quota.track` (environment: `PI_ANTIGRAVITY_AGY_UPDATE`, `PI_ANTIGRAVITY_QUOTA_TRACK`). New file: `~/.pi/agent/pi-antigravity/agy-update.json`, when `agy update` last ran and the releases it moved between.

## 0.0.15 — 2026-12-17

### Changed

- **No implicit bare `antigravity` provider; accounts number from `1`.** Pi Antigravity no longer registers the standalone `agy` CLI's `~/.gemini` sign-in as a permanent, unremovable `antigravity` provider. Every Pi account is managed uniformly through `/login` and `/logout` in its own isolated `HOME`, starting at `antigravity-1`, `antigravity-2`, and so on. Shared AGY customizations (`GEMINI.md`, `AGENTS.md`, `config`) are still linked from `~/.gemini`, and `/agy uninstall` still cleans up legacy `antigravity/*` model entries.

## 0.0.14 — 2026-12-17

### Changed

- **One slash command by default.** `commands.native` now defaults to off: Pi Antigravity registers only `/agy`, and AGY's commands run as `/agy swarm`, `/agy boost`, `/agy goal`, `/agy plan` and so on, with completion. `/agy set commands.native on` brings back `/swarm`, `/boost`, `/teamwork`, `/goal`, `/grill-me`, `/browser`, `/learn`, `/schedule`, `/plan`, `/btw`, `/diff`, `/artifact` and `/usage`.
- **A complete `/agy uninstall`.** It stops the package's processes first, then unregisters it and stops when Pi could not record that, so a failed settings write never leaves the package registered without its data, and npm never removes files that running workers use. It also moves a default model among the Antigravity models to the first other model in your scoped models, signs added accounts out of `auth.json` through Pi's own `pi auth logout`, asks before deleting added accounts' homes (their OAuth tokens and conversations), and deletes nothing when AGY's processes cannot be stopped.
- **One strip of panes beside Pi in Rex.** AGY's panes join the strip that Pi Background Task's and Pi Metrics' panes form instead of splitting Pi's pane again, and the three packages change the layout one at a time: together they used to leave Pi about a fifth of the window.

### Security

- Text from AGY (replies, tool output, titles, approval dialogs, Swarm titles and member names) reaches the terminal without escape sequences, and very long output keeps its first and last 16 KB.
- A permission request is never approved automatically because of its title, and a one-time approval is preferred over an "always" one.
- The Swarm web and metrics sidecars require a per-launch token that only the page Pi opens carries; before, any local process or web page that found the port could send messages to AGY conversations through them.
- The MCP bridge refuses tool calls from a conversation that no active turn runs (an `/agy btw` fork, a late call) instead of running them in another conversation's turn.
- The spill guard saves the real tool output and never follows a `[Full output: …]` path written inside the output.

### Fixed

- A steer with pasted attachments (Pi Rich Content's `[Image #1]` chips) goes to Pi's next turn instead of the running AGY turn, which got the bare chip text or left the attachments behind.
- Entries stored by 0.0.13 and earlier are drawn without AGY's terminal escape sequences, which could hide part of a command.
- The carrier warmed at session start gets the tools codemode brings, which Pi's MCP extension turns on after packages load.
- Pi no longer crashes when a model catalog refresh, a sign-in, the daily update check, a timer or the ACP stream fails, or finishes after `/new`, `/resume`, `/fork` or `/reload` (`This extension ctx is stale…`).
- Replies that arrive between turns, and held UI entries, go to the session they belong to, not the active one.
- A `/boost` or `/swarm` queued during another provider's turn, and the answer typed into AGY's question dialog, are sent once Pi is idle; Escape drops them.
- After `/tree` (or double Escape) the next AGY turn starts a new conversation from the active branch instead of continuing the abandoned one.
- Two Pi processes no longer lose or duplicate each other's AGY bindings, and pending usage is not lost between processes.
- Approval and question dialogs show AGY's text without terminal control sequences (a hidden part of a command can no longer be approved unseen), and a settings change with an unparsable `config.json` reports the problem instead of exiting Pi.
- After `pi update` from 0.0.13 and `/reload`, the earlier release's runtime is stopped before the new one starts, so the new one is not orphaned.
- After `pi remove` (or turning the package off) and `/reload`, AGY's processes, bridge and sidecars stop within 15 seconds instead of running until Pi exits; after `pi update` and `/reload` the new release starts a fresh runtime.
- An added account's standby session is no longer built with the default account's prompt and tools.
- A `session/prompt` answer of `null` ends the turn with an error instead of counting as a reply.
- tmux views target exact session names, never type into a screen that is not AGY's prompt, and a second Pi showing the same conversation no longer kills the first one's view.
- An unparsable AGY `settings.json` or Pi Antigravity `config.json` is never overwritten.
- `/agy btw` works; before, the side question was reachable only as the top-level `/btw`.
- AGY prompt commands under `/agy` keep your text verbatim instead of collapsing its line breaks and spaces.
- The update check reads npm 12's answer, uses Pi's `npmCommand` setting, runs from the agent directory and at most once a day.
- `/agy uninstall` also removes the per-model thinking levels of the Antigravity models; when AGY's processes cannot be stopped it changes nothing, so it can be run again after a restart.
- `/agy update` uses Pi's `npmCommand` setting, and an offline start no longer uses up the day's update check.
- On a fresh install the first AGY session binding is saved; before, every binding write failed until the data folder existed.
- Quitting or reloading after `/new`, `/resume` or `/fork` still closes AGY's panes and tmux views.
- An `/agy btw` side question can no longer run Pi tools, and a `session/prompt` answer with an unknown shape ends the turn with an error.
- A `/tree` made before the first AGY turn also starts the next AGY turn from the active branch, and `/agy swarm` keeps a task's line breaks.
- `/agy uninstall` asks about added accounts only for real account folders (a `.DS_Store` is none), leaves no empty folders behind, stops a runtime kept across `/reload` from writing again, moves the session off an AGY model to your default model, waits until Pi is idle, and changes nothing when `settings.json` is read-only.
- `compaction.modelOverrides` entries of the Antigravity models are removed by `/agy uninstall` too.
- Quitting and `/agy uninstall` also stop the tmux views whose pane was closed by hand, so no detached `agy` keeps running.
- Usage of a step AGY is still writing is billed once it is final: billing no longer reads past such a step and so never loses its later tokens.
- Cache writes an earlier message of the turn already counted as input are not billed a second time by the turn's last message.
- A reply records the thinking effort AGY applied (a lower supported tier, or none for an Orchestrator), not the one asked for.
- An account whose home (sign-in) or agy binary changed gets new ACP processes instead of reusing ones started for the previous identity.
- A turn that ends with a stop reason this release does not know ends with an error naming it instead of counting as a complete reply.
- One AGY event keeps at most 128 KB of text in the session file.
- `/new`, `/resume` and `/fork` stop the previous session's Swarm web and metrics sidecars.
- A `/btw` fork's late tool call, and a call that names no conversation while a fork runs, are refused instead of running in the main turn.
- Transcript entries of one-off turns are written with their session's turn; held entries are bounded.
- The upstream `pi-antigravity-bridge`'s folder is left alone while that package is installed, and `/agy uninstall` notes that AGY keeps its own orchestrator settings.
- `/agy` offers fewer subcommands: `/agy panes close` replaces `close-panes`, `/agy accounts login|logout` replaces `login|logout`, and `/agy set acp.profile|acp.mode` (or `/agy settings`) replaces `profile|mode`; the earlier names still work.

## 0.0.13 — 2026-12-17

### Changed

- **Add and sign in Antigravity accounts through Pi's own `/login`.** `/login` → **Sign in with an account** lists **Antigravity (AGY) · add account**: it runs `agy login` for a new account in its own `HOME` and shows agy's Google URL and code prompt in Pi's login dialog. The account is saved under its email, its models appear in `/model` at once, and the next **add account** entry follows. Added accounts sign in and out with `/login` and `/logout`, are listed as `Antigravity (AGY) · <name>`, and appear in `/model` only while signed in. `/agy login` and `/agy logout` keep serving the default `antigravity` account and point added accounts to `/login` and `/logout`.

### Fixed

- Pi Antigravity no longer fails when Pi replaced the session whose UI it was about to use, for example while it shuts down after a reload.

## 0.0.12 — 2026-12-16

### Added

- **Multiple local Antigravity accounts & simultaneous ACP.** `/agy accounts [list|add|rename|remove|login|logout]`, `/agy login [id] [--browser]` and `/agy logout [id]` let you add and sign into multiple local Antigravity accounts (`antigravity`, `antigravity-2`, `antigravity-<slug>`) side by side. Each additional account gets its own isolated `HOME` under `~/.pi/agent/pi-antigravity/accounts/<id>/` (with global directory overrides and desktop keyring env vars stripped so OAuth tokens stay private to that account), its own Pi provider in `/model` (registered and removed immediately without `/reload`), and its own simultaneous warm strict and orchestration `agy acp` processes, staged strict homes, logs, SQLite telemetry readers and session bindings.
- **Multi-account quota check.** `/usage all` (and `/agy usage all`) checks quota buckets across all configured accounts in parallel, and `/usage <id>` inspects a specific account.
- **Seamless mid-session account switching.** Switching between `antigravity/*` and `antigravity-2/*` within one Pi session keeps each account's AGY conversation intact, automatically hands off prior Pi context to the new account, and attributes Pi Metrics usage (`orbitUsage.parts`, out-of-turn and child observations) and Rex panes to the active account.
- **The same AGY under every account.** Added accounts share the default account's `GEMINI.md`, `AGENTS.md` and `config` (skills, plugins, MCP servers, hooks, permission grants) through links, never its sign-in, and AGY's own tools keep using your real git, gh, npm, Docker, Rust, Go, GnuPG, kubectl and AWS CLI settings although each account has its own `HOME`.
- **Safe account removal.** `--purge` deletes only homes Pi Antigravity created under `~/.pi/agent/pi-antigravity/accounts/`, never a `home` set in `config.json`; removing the account the session uses switches to the same model on `antigravity`; and a turn for an account removed in another Pi window fails with a message instead of running on the default account.

### Fixed

- Strict carriers that start at the same time, such as the carriers of two accounts or of two prompts, no longer delete each other's staged AGY home while they start. Before, a carrier could run without its strict agent and Pi bridge configuration, and an added account's carrier lost its sign-in. A carrier that exits late also no longer removes the home its replacement already uses.

## 0.0.11 — 2026-12-13

### Added

- Usage of the agents AGY starts in Boost, Teamwork, subagent (`invoke_subagent`) and workflow (`run_workflow`) runs reaches Pi Metrics: each child conversation's steps, down to the agents those agents start, are reported once as observations with the agent's role, its parent agent and the mode of the command that started it. A Pi reply bills only its own conversation, so before, a `/boost` or `/teamwork` run showed a fraction of its cost.
- `/agy status` names the account's plan as AGY reports it (for example Google AI Ultra) and shows when the carrier gets Pi's prompt per session.
- `/agy tasks` and `/agy subagents` open AGY's live `/tasks` and `/agents` views of the session's conversation in a Rex pane, read-only through tmux when it is installed.

### Changed

- With AGY 1.5.28 or later, the codemode-only carrier no longer holds Pi's system prompt: AGY appends it to each session (`_meta.antigravity.systemPrompt.append`), so one warm carrier serves every Pi session, a compaction summary or a second session no longer starts a carrier of its own, and a changed prompt is set on the running AGY conversation instead of starting a new one with Pi's whole transcript. Older AGY releases keep one carrier per prompt.
- With tmux installed, the Swarm board pane shows AGY's own board from a detached tmux session attached read-only (`tmux attach -r`), so keystrokes in the pane never reach the coordinator conversation. Without tmux the pane runs AGY directly as before.

### Fixed

- AGY usage reported while another Pi session is active (a reply between turns, a child agent still working) is held and sent when its own session is active again, anchored at that session's live leaf. It is kept on disk too (one bounded file per session in `~/.pi/agent/pi-antigravity/pending-usage/`, removed once sent or after 14 days unopened), so it still arrives after Pi restarts, and what Pi Metrics already saved in the session is not sent again. Before, it was dropped, because Pi Metrics accepts observations only for its active session.
- A reply whose steps ran more than one model, such as an Orchestrator turn's planner and executor, splits its usage into one part per model and role (`orbitUsage.parts`, which Pi Metrics reads), so each model keeps its own per-model row while the reply counts once. Before, every step was shown under the model of the turn's last step.
- A tool call whose first notification already carries its output shows a failing exit code the way later tool updates do (`[exit code N]`).

## 0.0.10 — 2026-12-12

### Added

- The title AGY generates for a conversation names its Pi session, unless the session already has a name.
- Every Antigravity reply carries Pi Metrics' usage marker: billed usage is marked exact, and a reply parked on a Pi tool call before AGY has reported the step carries AGY's context occupancy marked synthetic, so Pi's context meter keeps working and Pi Metrics does not bill the estimate.

### Changed

- `/agy orchestrator planner|executor` offers and accepts the models of the live AGY catalog instead of a fixed list, which named a model (`gemini-4-argon`) AGY does not offer.
- The session store writes `sessions.json` at most once per burst of changes, skips changes that alter nothing, and drops bindings unused for 30 days.
- Settings are stored in `~/.pi/agent/pi-antigravity/config.json` under the same `<group>.<name>` keys that `/agy set` uses, nested by group, and only values that differ from their defaults are kept. A config file in the old flat format, including the `defaultThinking` key removed in 0.0.7, is converted the first time it is read.
- An invalid setting value is reported at start-up and in `/agy status` instead of being replaced by its default silently. The `ORBIT_AGY_*` environment variables apply again when the `PI_ANTIGRAVITY_*` name is unset.
- `/agy strict-codemode`, `/agy auto-swarm-pane` and `/agy steer` still work but are no longer offered by completion or help; `/agy set tools.codemodeOnly|rex.swarmPane|steer.mode <value>` is the one way to change these settings.
- `/btw <question>` now asks in a fork of the AGY conversation and shows the answer in Pi without adding the question or the answer to the conversation. Before, AGY 1.5.29 did not offer `/btw` over ACP, so the question went into the main orchestration conversation as plain text.
- Swarm usage reaches Pi Metrics on the channel Pi Metrics announces through its capabilities handshake (Pi Metrics 0.0.22 and later), instead of a guess from Pi Metrics' installed source files; releases that do not announce get v1 observations. Swarm observations now use `<conversation>:<step>` request ids.

### Fixed

- Starting Pi with `PI_OFFLINE` set no longer runs `agy models` to refresh the model list.
- Pressing Esc while Antigravity is still opening its session now aborts the turn instead of failing with “Cannot access 'turn' before initialization”.
- A message sent to steer a turn that is already being cancelled no longer starts a new AGY prompt that nothing displays.
- A change to a session's AGY binding made while `sessions.json` was being written was lost on disk, so after a restart a resumed session could reuse a stale AGY conversation or resend history. Each write now takes its own snapshot of the pending changes.
- When Antigravity's codemode-only carrier cannot start, the turn now fails with the reason instead of silently running with AGY's own system prompt and tools. The new setting `acp.strictFallback` (off by default) allows that fallback, and Pi shows a notice whenever it is used.
- In print, JSON and RPC modes (and Pi subagents), where no one can answer a permission prompt, `acp.mode accept-edits` no longer approves every action AGY escalates, shell commands included. Without a UI, accept-edits and auto approve only edits and read-only tools; every other escalation is rejected.
- `/agy uninstall` removes `antigravity/` models only from your global `enabledModels`. Inside a trusted project with its own `.pi/settings.json` list, it used to write the project's list over the global one; it now leaves the project list alone and says how many entries remain there.
- Text that Antigravity writes before and after one of AGY's own tool calls, or in different AGY steps, now appears as separate blocks instead of running together mid-sentence (AGY 1.5.28 `messageId` marks the steps).
- AGY's own tool calls, plans and notices are added to the transcript when the turn ends, one card per tool call with its final state. They were added while the reply was still streaming, so after a resume they sorted above the reply they belong to and showed each tool's intermediate states as separate cards. The activity widget above the editor still shows running tools live.
- Replies AGY writes after a turn has ended, such as a Swarm coordinator answering once its workers finish or a `/schedule` timer firing, now appear in the Pi transcript in order instead of being dropped. Each burst becomes one “AGY replied between turns” message; AGY is never sent it again, and other models see it when you switch providers.
- A turn whose system prompt or tool list differs from the running one, such as Pi's compaction summary, no longer stops the codemode-only carrier another turn is using. Up to three carriers stay warm, one per prompt; idle ones beyond that stop, least recently used first, and `/agy status` shows how many run.
- Antigravity closes the AGY sessions a Pi session leaves behind when you switch sessions (`/new`, `/resume`, `/fork`) or run `/agy unbind`, and closes the one-off AGY sessions of Pi's compaction summaries, so the warm AGY process no longer keeps every conversation loaded. Closed conversations stay on disk; resuming reopens them. One-off requests also no longer share the bridge tools or the running turn of the session they summarize, and a request sent with prompt caching off can now continue after a tool call instead of waiting on it until the tool timeout.
- Reading AGY usage no longer slows down as a conversation grows. Each conversation database stays open and only rows written since the last read are decoded; an unchanged database is not queried at all, and the Swarm board and roster are read again only when they change. Before, every read decoded the whole conversation, up to a dozen times per turn and every two seconds for each Swarm worker.
- AGY commands such as `/boost` or `/swarm` are checked against the commands the installed AGY advertises over ACP and refused with a hint when it does not offer them, instead of reaching the model as plain text.
- `/agy compact` in the codemode-only conversation now runs Pi's compaction, after which the next AGY turn starts from the summary; in an orchestration conversation it runs AGY's `/compact`. Before, it sent `/compact` as text to a carrier that has no such command and added a fake user message to the transcript.
- Compacting a Pi session closes the AGY conversations it replaces.
- `/usage` shows quota buckets that AGY 1.5.28 and later report as a remaining count (`N left`), and says "quota info unavailable" for a bucket without data instead of hiding it or showing 0%.
- A native AGY tool that runs longer than `acp.inactivityTimeoutMin`, such as a long build or a Swarm wait, no longer fails the turn for inactivity; the limit applies again once the tool reports that it finished.
- In Rex and with other extensions that add to the system prompt before each turn, the first turn of a session no longer starts a second codemode-only carrier next to the prewarmed one and leaves an empty AGY conversation behind. Until a turn has run, a session start warms only the AGY process; afterwards it prewarms with the prompt the turns actually use, and a prewarmed carrier no turn could use is stopped.
- Forking a Pi session from an earlier message (`/fork`) now branches the AGY conversation after the last AGY reply before that message (AGY 1.5.28+), so AGY no longer remembers the turns you forked away from and the branch is not sent to AGY a second time. Replies from before this release carry no AGY step id; a fork from them starts a new AGY conversation from Pi's transcript.
- The Swarm board pane opens with AGY's `/swarm board` command instead of the Alt+S shortcut, which AGY lets users rebind; a dropped command is sent once more.
- Codemode calls AGY makes in parallel now reach Pi as one assistant message with several tool calls, so Pi runs them together instead of one Pi turn per call.
- AGY usage that no Antigravity reply carries now reaches Pi Metrics as out-of-turn observations (Pi Metrics 0.0.22 and later): steps of replies AGY sends between turns, steps of a turn you aborted, and AGY's own context compactions. Before, these steps were skipped and never counted.

### Upgrading from 0.0.9

- Run `pi install npm:@orbit-labs-ai/pi-antigravity@0.0.10`, then `/reload`. Settings in the old flat format convert on the first start.
- When the codemode-only carrier cannot start, turns now fail with the reason instead of falling back to AGY's own prompt and tools; `/agy set acp.strictFallback on` allows the fallback again.
- Out-of-turn usage and the capabilities handshake need Pi Metrics 0.0.22 or later; earlier releases keep receiving v1 Swarm observations.
- Swarm request ids changed format: a Swarm that is still running while you upgrade may have steps it already reported counted once more. Let running Swarms finish before upgrading to avoid this.

## 0.0.9 — 2026-12-11

### Fixed

- Fixed a crash when starting a session in 0.0.8.
- Pi picks up model list changes after the plugin loads and reconnects to saved AGY conversations when you resume or fork a session.

## 0.0.8 — 2026-12-11

Cuts Pi startup latency and idle resource usage with a thin lazy entrypoint, on-demand loopback MCP bridge, and 6-hour model catalog caching.

### Changed

- Load ACP pool, MCP bridge, provider runtime, telemetry, Rex pane manager, and `/agy` command modules lazily on demand from a thin root entrypoint, sharply reducing cold startup latency when sessions use non-Antigravity models.
- Defer binding the loopback MCP bridge HTTP server until an `antigravity/*` model or AGY command is actually active.
- The model list stays cached for 6 hours instead of 5 minutes, so Pi no longer runs `agy models` at every startup. You can still force a refresh.

## 0.0.7 — 2026-12-10

Adapts Pi Antigravity to Pi 1.9.0 and AGY 1.5.27 with exact thinking tiers matching official OAuth, eager MCP loading, multimodal prompts, and bug fixes.

### Added

- **AGY 1.5.26–1.5.27 ACP parity**:
  - Eager MCP tool loading opt-in via per-tool `_meta["antigravity/alwaysLoad"]: true` in `pi-bridge` `tools/list` and `_meta.antigravity.eagerMcpServers` on `session/{new,resume,load,fork}`, preventing AGY 1.5.26+ from demoting `pi-bridge/codemode` to lazy `call_mcp_tool` discovery in Profile B.
  - Per-session `x-pi-session-id` HTTP MCP header on Profile B `mcpServers` entries (leveraging AGY 1.5.26+ single-process HTTP MCP header isolation without persisting tokens into saved conversations).
  - Multimodal prompt pass-through for inline `audio/*` blocks and embedded `audio/*`, `video/*`, and `application/pdf` resources advertised by AGY 1.5.27 `promptCapabilities.audio`.
  - Parsed `_meta.antigravity.autoReview` on `tool_call` notifications, stamped `providerThinkingLevel` on emitted assistant messages for Pi Metrics, and surfaced live AGY server version & capabilities in `/agy status`.
- **Pi 1.9.0 model catalog parity**: Orchestrator presets carry `label: "orchestrator"` and `rank: 1` for `/model`, `/scoped-models`, `--list-models`, and fuzzy `--model`; chat models declare cache-safe `inputLimits` matching Pi's built-in Gemini and Claude catalogs; `refreshModels` honors `RefreshModelsContext` (`signal`, `allowNetwork`, `force`). Added pricing rules for `gemini-3.5-flash-lite` and `gemini-3.5-flash`.

### Changed

- **Exact thinking tiers matching official OAuth**: `thinkingLevelMapFor()` now exposes only the effort tiers AGY actually supports (`low/medium/high/xhigh` with `max: null` for Gemini 4 Neon/Hydrogen; `low/medium/high` with `xhigh: null, max: null` for Gemini 4 Carbon and Claude 5.5) instead of fabricating a synthetic `max` mapping that converted behind the scenes. Pi's native clamping (`/thinking`, `Shift+Tab`, `defaultThinkingLevel`) now handles clamping identically to `google-ai-ultra` and `google` API channels.
- Removed the duplicate, unused `model.thinking` setting from `/agy settings` so Pi natively owns thinking-level selection (legacy `defaultThinking` fields in existing `config.json` files remain silently accepted).
- Standardized Pi package catalog metadata (`homepage`, `bugs`, and `keywords` in `package.json`) and added package badges to both READMEs.

### Fixed

- `/usage` (`agy usage --json`) now honors `disabled: true` quota buckets without a `reset_time` (AGY 1.5.27), showing `disabled` instead of a misleading `100%` full bar.
- `AcpPool` now recovers cleanly when AGY 1.5.26+ returns JSON-RPC `-32002` (unknown/evicted/foreign session) from `session/set_config_option`, dropping the stale held session and opening a fresh session with a full Pi continuity digest.
- Non-scope HTTP 403 / permission-denied responses are no longer misclassified as missing-sign-in `AcpAuthError`s (matching AGY 1.5.27).

### Upgrading from 0.0.6

- Run `pi update npm:@orbit-labs-ai/pi-antigravity` or `/agy update`, then `/reload`.

## 0.0.6 — 2026-12-08

No user-visible changes from 0.0.5.

### Upgrading from 0.0.5

- Run `pi update npm:@orbit-labs-ai/pi-antigravity` or `/agy update`, then `/reload`.

## 0.0.5 — 2026-12-07

After `/agy uninstall`, the Antigravity models leave `/model` at once.

### Fixed

- Pi keeps a provider registered until it restarts, so after `/agy uninstall` the `antigravity/*` models stayed in `/model` (and failed when chosen), and refreshing the model list still ran `agy models`. Uninstall now unregisters the `antigravity` provider once its processes have stopped.

## 0.0.4 — 2026-12-07

Uninstalling leaves nothing behind, even right after Pi starts.

### Fixed

- `/agy uninstall` could leave `~/.pi/agent/pi-antigravity/models-cache.json` behind: a model catalog refresh still running from the last start wrote it after the directory was deleted. Uninstall now stops every later write of the plugin first, including ACP logs and the staging of ACP homes.
- The uninstall confirmation lists each directory once and shows which models will be removed.
- `/agy status` is shown as information. When AGY's `toolPermission` is `always-proceed`, that notice follows as a warning of its own instead of turning the whole status into a warning.

## 0.0.3 — 2026-12-07

Pi Antigravity now uses an ACP provider.

### Added

- An ACP provider for Antigravity with a **codemode-only carrier**: normal turns run `agy acp` with a staged, minimal AGY home and a loopback MCP bridge that exposes only Pi's `codemode` tool, so AGY's default prompt and tools stay out of the request.
- **Native AGY orchestration** from Pi: `/swarm`, `/boost`, `/teamwork`, `/goal`, `/grill-me`, `/btw`, `/browser`, `/learn`, `/schedule` and `/plan` hand the conversation to a second, warm `agy acp` process; Orchestrator models (`gemini-pro-orchestrator*`) and `/agy orchestrator` presets and planner/executor models.
- **Live mid-turn steering**, `concurrent` (default) or `interrupt`.
- **Exact per-step telemetry for Pi Metrics** from AGY's conversation database (read-only `node:sqlite`): tokens with reasoning split out, cache reads, TTFT and stream time, compaction limits and the model of each step; Swarm workers as agent observations.
- **Rex side panes** for the Swarm board, `/swarm web`, `/diff`, `/artifact` and `/agy metrics`, with fallbacks outside Rex.
- Zero-token views: `/usage`, `/agy credits`, `/agy models`, `/agy context`, and inspection of AGY's MCP servers, plugins, hooks, permissions, skills, agents and changelog.
- **One settings model**: `/agy settings` (Pi's settings list), `/agy set <key> <value>` and `/agy reset <key>|all` with keys `acp.profile`, `acp.mode`, `acp.sessionTimeoutMs`, `acp.turnTimeoutMin`, `acp.inactivityTimeoutMin`, `model.default`, `model.thinking`, `tools.codemodeOnly`, `steer.mode`, `rex.swarmPane`, `commands.native`, `agy.binary` and `update.check`. `/agy status` lists them by key.
- **Package lifecycle**: `/agy update` updates in place and reloads; `update.check` looks for a release once a day; `/agy uninstall` stops every ACP process, pane and sidecar, deletes the plugin's state (including that of earlier releases), removes `antigravity/` models from `enabledModels`, unregisters the package and reloads. `/agy help` lists every subcommand, and completion covers subcommands, keys and values.

### Changed

- The provider ID is `antigravity`, the API is `antigravity-acp`, and state lives in `~/.pi/agent/pi-antigravity/`. On first launch, this release removed the old data folders from 0.0.1 and 0.0.2. Older transcript entries still display.
- `/agy` is the single command hub. AGY's own commands stay top-level unless `commands.native` is off, and `/agy reset` is now `/agy unbind`.
- Environment overrides are `PI_ANTIGRAVITY_*`; `AGY_BIN` is unchanged.
- `package.json` names `"Orbit Labs AI"` as the author.

### Removed

- The fork of `@estebanforge/pi-antigravity-bridge` that 0.0.1 and 0.0.2 shipped, with its `/agy doctor` and `/agy patch-cleanup` commands.

### Upgrading

- From 0.0.2: `pi update npm:@orbit-labs-ai/pi-antigravity`, then `/reload` and pick an `antigravity/*` model with `/model`.

## 0.0.2 — 2026-12-02

### Added

- `npm run link-host-types` lets editors and language servers resolve the Pi SDK through `tsconfig.json`.

## 0.0.1 — 2026-12-02

Initial Orbit Labs release of `@orbit-labs-ai/pi-antigravity`, forked from `@estebanforge/pi-antigravity-bridge@1.17.2` (commit `28b0a52`).

### Added

- Real-time mid-turn steering delivery: injects Pi steering prompts (text and attached images) directly into resolving MCP bridge tool results while a parked `agy` turn is live, so the model pivots immediately and produces one unified final response.
- Pending mid-turn steering channel for escalated tool polls (`bridge_poll_result`) and bridge-local tool responses (`bridge_tool_info`, `activate_skill`, `escalated-ack`), with lossless post-outcome fallback for approval-only parks.
- Race-free, non-destructive one-shot migration (atomic temp copy + hard-link create) and read-only fallback from legacy `~/.pi/agent/antigravity-bridge/` to `~/.pi/agent/pi-antigravity/`, plus legacy backup discovery in `/agy patch-cleanup`.
- The MCP server and `/agy doctor` report the installed package version. The interface uses the Pi Antigravity name, logs have their own directory (`extensions-data/orbit-labs-ai/pi-antigravity`), and the guide is available in English and Simplified Chinese.

### Fixed

- Deduplicated dead-turn continuations that carry both stranded escalated results and trailing steered user messages.
- Cleared `steerCursors` on session compaction and dropped stale cursors after transcript shrinks (`/tree`, `/fork`, `/compact`).
- Concurrent writes by the same process no longer overwrite each other's temporary files. Model cache updates are atomic too.
