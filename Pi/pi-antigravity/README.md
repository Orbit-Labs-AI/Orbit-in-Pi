# Pi Antigravity

English | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-antigravity?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-antigravity)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-antigravity)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

Use Google's Antigravity CLI (`agy`) models inside Pi with Pi's own tools, live steering, separate Google sign-ins, quota tracking, and AGY's Swarm, Boost, Teamwork, and Goal workflows.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="Example Pi session with simulated data: gemini-4-neon of the account antigravity-1 has answered a question, and /agy usage all shows 5-hour and weekly quota bars for two Antigravity accounts" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-antigravity
```

## Install

Run `/reload` (or restart Pi), sign in with `/login` → **Sign in with an account** → **Antigravity (AGY) · add account** (creates `antigravity-1`), and pick a model in `/model`.

- **Requirements:** Node.js 22.19+ (uses built-in `node:sqlite`) and the latest Antigravity CLI (`agy`). Rex is optional for side panes, and `tmux` is optional for read-only board/task/agent panes.
- **Update:** `/agy update` installs the newest version and reloads Pi; your accounts and settings stay. If Pi Antigravity came with Orbit in Pi, this updates the whole bundle. For long release notes, choose **All notes** (`v`) to read beyond the highlights before you agree. Other Pi windows keep the old version until you run `/reload` there.
- **What runs by itself:** when Pi loads the plugin, it may run `agy models` for the list of models, also before you have added an account; `PI_OFFLINE=1 pi` skips this. Interactive Pi runs `agy update` at most once a day without asking (`/agy set agy.update off` ends that) and `agy usage` to follow each account's quota for Pi Metrics (`/agy set quota.track off`).

## Features

### Run AGY models with Pi's tools or AGY's orchestration

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/processes.en.dark.svg">
  <img alt="Everyday turns run in an agy process that has only Pi's tools; /agy swarm and /agy boost run in a second one with AGY's own tools and show their board in Rex" src="./assets/processes.en.light.svg" width="840">
</picture>

- **Keep Pi's tools in normal turns:** AGY runs with Pi's own `codemode` tool (plus non-scriptable Pi tools such as `artifact`) so files, shells, and permissions stay under Pi's control.
- **Start AGY workflows on demand:** use `/agy swarm`, `/agy boost`, `/agy teamwork`, `/agy goal`, `/agy grill-me`, `/agy browser`, `/agy learn`, `/agy schedule`, or `/agy plan`. `/agy run <command>` starts anything else AGY offers in your folder, such as your own skills and those of plugins, and completes their names. With the default profile, messages sent while a Swarm is running go to its coordinator, and an answer goes to the workflow that asked, whether you choose or type it. After that, normal turns use Pi's tools again.
- **Queue a command:** Pi runs queued commands one at a time, on the account and model shown when each command joined the queue. A workflow can ask for your answer before the next command starts. `Esc` takes back what waits and says so.
- **Steer live or ask side questions:** send a message mid-turn (`concurrent` adds it, `interrupt` restarts with it), press `Esc` to stop immediately, or run `/agy btw <question>` to ask in a side fork that stays out of the main thread.
- **Change models while a tool runs:** use `/model` or `/thinking`. AGY continues with the completed result on the new model or thinking level, without running the tool again.
- **Read long results:** the bridge passes up to 48 kB of text inline, or 10 kB when images accompany it. For longer results it saves the text locally and sends the beginning, end, and file path. Pi also saves the full text of shortened conversation histories.
- **After a Rex restart:** when you resume the same Pi session in the original pane, an open Swarm board returns for the same account and conversation. This does not restart the agents. A shell you have started using stays yours.
- **Watch work beside Pi:** in Rex, answer AGY's setup questions in the pane once per account. AGY may also ask whether you trust the folder. Pi waits up to five minutes for you, then opens the requested view as soon as AGY is ready. With `tmux`, the Swarm board, `/agy tasks` and `/agy subagents` are read-only once open. `/agy diff` stays interactive. `/agy artifact` shows a text file in a pane or opens other files in a separate application.
- **Track usage in Pi Metrics:** the plugin reads tokens, cache hits, timing, and child-agent usage from AGY's local databases. If steps are missing, it uses the turn totals AGY reports. Quota comes from `agy usage`, not another model call. When AGY gives a quota reset time, Pi stops retrying. Transient rate limits still follow Pi's retry settings. API-equivalent costs use Pi's matching Google or Anthropic chat prices, with AGY's dated exceptions. They are estimates, not invoices.

### See which agent says what

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/swarm.dark.png">
  <img alt="Example Pi session with simulated data: messages between a Swarm's coordinator and its workers, each with sender, receiver, role, model and task; above the input field, what every agent does right now" src="./assets/swarm.light.png" width="840">
</picture>

A Swarm reads like a group chat, and so do the subagents that AGY starts by itself. The final card, `/agy activity` and `/agy swarm status` count the coordinator as done once it finishes its summary, even if it dismissed the workers first. Only agents interrupted at work are marked `stopped`.

- **Every message names who speaks to whom:** `coordinator → parser`, `parser → coordinator`, `you → coordinator`, or AGY itself, with the agent's role, model and task. A long message shows its beginning. A click opens it, and Pi's key for tool output (`Ctrl+O`) opens all of them. What an agent did before it spoke is one row, such as `12 calls: read_file ×9, edit_file ×2, grep`, which opens in the same way. After you reopen the session, the chat looks as it did live.
- **What happens right now stands above the input field:** who works, waits, needs approval, is done or has failed, what each agent does, and the newest message. Click an agent or the message to read more.
- **`/agy activity` has everything:** all agents, what each of them said and did, and every message, argument and result in full. `Enter` or a tap opens, `Esc` goes back, typing searches, and `m` shows only the messages. While you look at the newest entry, the list follows. `/agy activity @parser` leads to one agent, `/agy activity #12` to one message. A Swarm also has an entry in the row below the input field, beside background tasks and artifacts.
- **A Swarm that works is not cut off:** steps and messages of its agents count as activity, also while the coordinator says nothing. When nothing new comes from any of them, Pi warns you halfway through `acp.inactivityTimeoutMin`, and the turn ends only then.

These rows are for you alone. Pi stores them in the session, but no model is sent them.

### Answer questions and review permissions

Interactive Pi shows one request at a time, with the account, conversation and, when known, the worker's name. Waiting does not count as inactivity. An overall turn limit still applies if you set one. Stopping a turn, closing a session or losing the AGY process dismisses its requests. A dialog can open while you type: until your keys and clicks have paused for half a second, it takes only **Esc**.

- **Questions.** Choose a field with its number, the arrow keys or a tap. You can keep a default, pick one or several options, or write an answer where the form allows it. When the required fields are filled, choose **Review**, then **Edit** or **Submit**. Pi sends the answers directly to the conversation that asked. **Decline** refuses the form; **Esc** dismisses it. Don't enter secrets. Pi does not open sign-in links from forms. When AGY asks through chat instead, the answer goes in the next message.
- **Permissions.** Read the command, paths, edits and other arguments AGY sent after running its hooks. Invisible and directional characters are escaped. Use **Enter** to read on, then press the number beside an option or tap it. Only the scopes AGY sent are available. Pi enables approval only after it shows the last line. **Esc** refuses this request without saving a rule. In `accept-edits` and `auto`, the `autoReview` line shows why AGY asked, with any details AGY supplied. `default_fallback` means no rule, protection or hook matched. Pi's own tools need no permission here.

### Use multiple Google accounts

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/accounts.en.dark.svg">
  <img alt="Two Antigravity accounts, antigravity-1 and antigravity-2, each with its own sign-in, conversations and quota bars; /model switches between them, and both link to the rules and skills in ~/.gemini" src="./assets/accounts.en.light.svg" width="840">
</picture>

- **Sign in as many accounts as you need:** each `/login` → **Antigravity (AGY) · add account** creates a separate home under `~/.pi/agent/pi-antigravity/accounts/<id>/` and leaves your standalone Google sign-in in `~/.gemini` alone.
- **Switch accounts mid-conversation:** changing from `antigravity-1/gemini-4-neon` to `antigravity-2/gemini-4-neon` hands off prior context automatically and resumes the first account where it left off if you switch back.
- **Share rules:** where the files exist and the system supports links, each account links to `GEMINI.md`, `AGENTS.md`, and `config/` under `~/.gemini` for shared rules, skills, plugins, MCP servers, and hooks. Google sign-ins and conversations stay separate, but command-line tools can share your usual settings.
- **Check every quota without spending tokens:** run `/agy usage all` to check 5-hour and weekly buckets across all accounts in parallel.
- **Sign out or remove an account:** `/agy accounts login <id>` and `/agy accounts logout <id>` show which entry to pick in `/login` or `/logout`. Signing out removes the managed account's local Google sign-in, not its conversations. `/agy accounts remove <id>` asks separately about deleting the home. On a short screen, Enter pages through the question before it can confirm. Add `--purge` to request deletion without that second prompt. Custom homes are kept.

## Commands and settings

### Commands

`/agy` is the only slash command by default and completes subcommands, account IDs, setting keys, and values. Turning on `commands.native` also registers AGY's workflow commands plus `/btw`, `/diff`, `/artifact`, and `/usage` at the top level. For account suggestions, type `/agy accounts login` followed by a space. In Pi's terminal, reports such as `/agy status` and long texts such as `/agy changelog` open in a panel that fits any width: scroll to the end, and press `Esc` to close it. Screens of AGY's own, such as `/config` or `/theme`, are in its terminal: run `agy` in a shell.

| Command | Action |
| --- | --- |
| `/agy`, `/agy status` | Show accounts, ACP processes, bridge, panes, key settings and the size of the active account's conversation databases. Preview cleanup with `/agy conversations clean`. |
| `/agy accounts [list\|add\|remove\|rename\|login\|logout]` | Manage Antigravity accounts (`antigravity-1`, `antigravity-2`, …). |
| `/agy usage [all\|<account>]` | Show 5-hour and weekly quota bars without spending tokens. |
| `/agy swarm [<task>\|board\|web\|status\|close]` | Run an AGY Swarm and open or control its board pane. |
| `/agy activity [@<agent>\|#<message>]` | See what AGY's agents say and do: all of them, one, or a message in full. |
| `/agy boost <task>`, `/agy teamwork <task>`, `/agy goal <goal>` | Run AGY multi-agent orchestration workflows. |
| `/agy grill-me [topic]`, `/agy browser <task>`, `/agy learn [topic]`, `/agy schedule <spec>`, `/agy plan [task]` | Run the corresponding AGY workflows. |
| `/agy run <command> [<task>]`, `/agy commands` | Run a command by its exact name, or pick one from the list. `/agy run usage` and `/agy run compact` act on AGY's workflow conversation. The quota of your accounts is `/agy usage`. |
| `/agy btw <question>` | Ask a side question in a fork without changing the conversation. |
| `/agy orchestrator [<preset>\|planner <model>\|executor <model>]` | Switch Orchestrator preset or choose planner and executor models. |
| `/agy models`, `/agy context [<conversation>]`, `/agy credits` | Inspect discovered models, exact context usage, or prepaid credits. |
| `/agy diff`, `/agy tasks`, `/agy subagents`, `/agy artifact [<path>]` | Open AGY's diff, live tasks, subagents, or conversation artifact beside Pi. |
| `/agy metrics`, `/agy panes [close]` | Open AGY's metrics page or list and close tracked panes. |
| `/agy compact [--dry-run\|--yes\|--undo]`, `/agy conversations [list\|clean\|compact]` | Compact the active session or manage saved AGY conversations on disk. |
| `/agy unbind [all]` | Forget this session's (or all sessions') AGY conversation bindings. |
| `/agy mcp`, `/agy plugins`, `/agy hooks`, `/agy permissions`, `/agy agents`, `/agy changelog` | Inspect AGY's own configuration without spending tokens. |
| `/agy remote-control [status\|start\|stop]` | Control AGY's remote-control daemon. |
| `/agy settings` | Open every setting, to read and to change by keys, mouse or touch. |
| `/agy set <key> <value>`, `/agy reset <key>\|all` | Change a setting or restore defaults. |
| `/agy update`, `/agy uninstall`, `/agy help` | Upgrade in place, remove the package and data, or list every subcommand. |

### Settings

Pi saves changed settings and the account list in `~/.pi/agent/pi-antigravity/config.json`. `/agy reset all` resets settings, not accounts. Where supported, `PI_ANTIGRAVITY_*` variables override the file for one run, with `ORBIT_AGY_*` as a legacy fallback. `AGY_BIN` overrides `agy.binary`. The table shows defaults without a terminal; only `acp.turnTimeoutMin` differs in a terminal.

| Key | Values | Default | Effect |
| --- | --- | --- | --- |
| `acp.profile` | `auto`, `strict`, `orchestration` | `auto` | Choose the profile for normal messages. `auto` uses Pi's tools unless a Swarm is running. AGY workflow commands always use `orchestration`. |
| `acp.mode` | `default`, `accept-edits`, `auto`, `plan`, `always-proceed` | `accept-edits` | AGY permission mode for the next turn; `always-proceed` approves every non-plan tool call without asking. |
| `acp.sessionTimeoutMs` | `1000`–`300000` | `20000` | Timeout in milliseconds for one ACP session request. |
| `acp.turnTimeoutMin` | `0`–`1440` | `20` | Overall turn limit in minutes without a terminal. In a terminal it defaults to `0` (no limit). Set `0` explicitly to disable the limit in both modes. |
| `acp.inactivityTimeoutMin` | `0`–`1440` | `5` | Abort a turn after this many minutes in which neither AGY nor any of its agents did anything; `0` disables it. |
| `acp.strictFallback` | `on`, `off` | `off` | Go on with AGY's own prompt and tools if the `strict` process cannot start. |
| `model.default` | model slug | `gemini-4-neon` | Fallback model when an AGY command runs without an `antigravity-*` model selected. |
| `tools.codemodeOnly` | `on`, `off` | `on` | In `strict`, expose `codemode` and tools only the model can call. Turn off to expose all active Pi tools directly. |
| `steer.mode` | `concurrent`, `interrupt` | `concurrent` | Add a mid-turn message to the active run or cancel and restart with it. |
| `rex.swarmPane` | `on`, `off` | `on` | Automatically open the Swarm board in a Rex pane when a Swarm starts. |
| `commands.native` | `on`, `off` | `off` | Register AGY workflow commands, `/btw`, `/diff`, `/artifact`, and `/usage` at top level; applies after `/reload`. |
| `agy.binary` | absolute path, `none` | `none` | Look for `~/.local/bin/agy`, then search `PATH`, unless you specify a path. `AGY_BIN` takes precedence. |
| `agy.update` | `on`, `off` | `on` | Run `agy update` at most once a day in TUI mode; idle processes adopt the new release. |
| `quota.track` | `on`, `off` | `on` | In interactive Pi, refresh quota for Pi Metrics with `agy usage` at most once per minute per account. |
| `update.check` | `on`, `off` | `off` | Check npm for a newer release when interactive Pi starts, at most once a day. |

## How it works

Pi reuses `agy acp` processes separately for each account. The `strict` profile uses Pi's prompt and tools. Different tool sets can need different processes. The `orchestration` profile runs AGY's own tools in a separate process. A local MCP server on `127.0.0.1` uses a random token to accept calls to Pi tools, which follow Pi's permission rules.

To reuse the prompt cache, a `strict` conversation normally keeps its original system prompt across turns and restarts. Changes go with the next message unless they exceed 50 kB, in which case Pi sends a new system prompt. Changes during tool calls go with the last result, separate from your steering message. If they do not fit there, Pi continues with a new prompt.

After a stall or an unconfirmed cancellation, Pi checks that `agy` still responds before reusing it. An unresponsive process is replaced and the next turn resumes the conversation. No checks run while idle.

## Files, network and privacy

| Path | Contents | Lifetime |
| --- | --- | --- |
| `~/.pi/agent/pi-antigravity/rex/*.json` | Board pane, account and conversation IDs | Until Pi confirms the pane is gone, or it has been unused for 30 days |
| `~/.pi/agent/pi-antigravity/config.json` | Settings and account list | Reset clears settings only; uninstall removes the file |
| `~/.pi/agent/pi-antigravity/sessions.json` | Pi session and AGY conversation bindings | `/agy unbind`, uninstall, or cleanup after 30 days without changes |
| `~/.pi/agent/pi-antigravity/accounts/<id>/` | Managed account home with Google sign-in, history, and shared links | Kept unless you approve deletion on removal or uninstall |
| `~/.pi/agent/pi-antigravity/acp-homes/` | Temporary homes for `strict` processes | Removed when processes stop; a later startup cleans up after a crash |
| `~/.pi/agent/pi-antigravity/logs/` | `agy` ACP process logs (rotated at 2 MB) | Removed with account or uninstall |
| `~/.pi/agent/pi-antigravity/spill/` | Full text of oversized requests, tool results, histories, or reports | Files older than a day are swept when the bridge starts or closes |
| `~/.pi/agent/pi-antigravity/pending-usage/` | Pending usage, checked against the session and report format on resume | On delivery or cleanup after 14 days |
| `~/.pi/agent/pi-antigravity/adding-accounts.json` | Account IDs reserved by sign-ins in progress | Reservations released when sign-in ends |
| `~/.pi/agent/pi-antigravity/models-cache.json`, `~/.pi/agent/pi-antigravity/state.json`, `~/.pi/agent/pi-antigravity/agy-update.json` | Model catalog cache and update state | Until uninstall |

- **Network:** `agy` sends requests to Google. If you haven't added an account, `agy models` can use your standalone sign-in. `quota.track` runs `agy usage` and `agy.update` runs `agy update`. Only `/agy update` and `update.check` contact the npm registry.
- **Shared settings:** AGY's command-line tools can use your usual settings and credentials for Git, GitHub, npm, Docker, Rust, Go, GPG, Kubernetes, and AWS across accounts.
- **Prompt adjustments:** to avoid HTTP 429 responses from Google, the plugin rewrites “inside pi, a coding agent harness” as “inside the pi coding agent harness” and omits the line beginning `- When asked about: extensions (docs/` from Pi's prompt and tool descriptions that quote it.
- **Local security:** the MCP bridge listens only on `127.0.0.1` with a random token, and AGY's SQLite databases are opened read-only. `agy` writes its own process logs under `logs/`, which Pi Antigravity does not rewrite.

## Limits

- **Latest `agy` required:** older `agy` releases that cannot accept Pi's prompt per session are refused until you run `agy update`.
- **Commands AGY does not offer:** not every account has every command, for example `/agy teamwork`. If a command is missing from AGY's list for this conversation, Pi shows the list and sends nothing. If AGY sends no list within two seconds, the command goes out as it is. A running AGY may not notice a skill or plugin that you add: restart Pi then.
- **Permission requests:** in `pi -p`, JSON, or RPC mode, Pi follows the conversation's current mode. `accept-edits` and `auto` approve only AGY's own reads, edits, searches and thinking, unless a rule, protection or hook singles the action out. `default` and `plan` decline all such requests. `always-proceed` starts orchestration with `--dangerously-skip-permissions` and approves non-plan requests automatically in both interactive and headless sessions (including background Swarm workers). Requests for other MCP servers are refused in other modes. Pi never grants a remembered permission automatically. These rules cover only requests AGY sends to Pi: AGY's `always-proceed` setting suppresses prompts. Pi's own tools pass in every mode and keep their own rules. Only interactive Pi offers forms. It accepts flat fields, not nested objects, URL flows or custom validation patterns.
- **A Swarm ends with its AGY process:** when you quit Pi, its agents stop. The chat then says who was still at work. Pi keeps the chat cards in the session. For very long posts it saves the beginning and end. Open `/agy activity #12` to read post 12 in full while AGY still has the board. Deleting the AGY conversation also removes access to the workers' tool results.
- **A Swarm in a session you have left:** you cannot see what its workers ask there, so Pi refuses their permissions and questions (unless `acp.mode` is `always-proceed`, which auto-approves non-plan permissions while still cancelling questions). Stay in its session while it may need your approval.
- **Image handoff cap:** when handing history to a fresh AGY conversation after a model switch or compaction, up to 10 newest images (10 MB total) are attached and older ones leave a note.

## Uninstall

Run `/agy uninstall` while Pi is idle. It lists what it will delete and asks first. Then it stops its processes, closes its panes, removes the package with its settings, model references and Pi sign-ins, and reloads Pi. In Orbit in Pi it switches off only Pi Antigravity. If you have Pi Antigravity on its own as well, it removes only the copy in use and keeps the data for the other.

It asks separately before it deletes the homes of your accounts: choose **No** to keep their Google sign-ins and conversations. Custom homes and your own `~/.gemini` stay as they are, including AGY's Orchestrator settings.

By hand, `pi remove npm:@orbit-labs-ai/pi-antigravity` removes the package. Delete `~/.pi/agent/pi-antigravity/` only if you want to lose all managed sign-ins and conversations too.

Licensed under the [MIT](./LICENSE) license. Copyright © 2026 Orbit Labs.
