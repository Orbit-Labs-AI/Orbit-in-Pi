# Pi Antigravity

English | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-antigravity?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-antigravity)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-antigravity)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

Use Google's Antigravity CLI (`agy`) models inside Pi with Pi's own tools, live steering, separate Google sign-ins, quota tracking, and AGY's Swarm, Boost, Teamwork, and Goal workflows.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="Example Pi session with simulated data: /agy usage all shows 5-hour and weekly quota bars for two Antigravity accounts" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-antigravity
```

## Install

Run `/reload` (or restart Pi), sign in with `/login` → **Sign in with an account** → **Antigravity (AGY) · add account** (creates `antigravity-1`), and pick a model in `/model`.

- **Requirements:** Node.js 22.19+ (uses built-in `node:sqlite`) and the latest Antigravity CLI (`agy`). Rex is optional for side panes, and `tmux` is optional for read-only board/task/agent panes.
- `/agy update` upgrades the npm package and reloads Pi without resetting accounts or settings. Automatic npm checks (`update.check`) are off by default. Installed as part of Orbit in Pi, an update replaces the whole bundle, and an uninstall switches off only this plugin.
- On load, the plugin may run `agy models` to refresh the model list even if you haven't added an account; start Pi offline with `PI_OFFLINE=1 pi` to skip this check.
- By default, interactive Pi runs `agy update` without asking at most once a day, even when npm checks are off; use `/agy set agy.update off` to disable automatic CLI updates.
- By default, interactive Pi runs `agy usage` to track each account's quota for Pi Metrics; run `/agy set quota.track off` to stop automatic quota checks.

## Features

### Run AGY models with Pi's tools or AGY's orchestration

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/processes.en.dark.svg">
  <img alt="Everyday turns run in an agy process that has only Pi's tools; /agy swarm and /agy boost run in a second one with AGY's own tools and show their board in Rex" src="./assets/processes.en.light.svg" width="840">
</picture>

- **Keep Pi's tools in normal turns:** AGY runs with Pi's own `codemode` tool (plus non-scriptable Pi tools such as `artifact`) so files, shells, and permissions stay under Pi's control.
- **Start AGY workflows on demand:** use `/agy swarm`, `/agy boost`, `/agy teamwork`, `/agy goal`, `/agy grill-me`, `/agy browser`, `/agy learn`, `/agy schedule`, or `/agy plan`. With the default profile, messages sent while a Swarm is running go to its coordinator. Once it finishes, normal turns use Pi's tools again.
- **Steer live or ask side questions:** send a message mid-turn (`concurrent` adds it, `interrupt` restarts with it), press `Esc` to stop immediately, or run `/agy btw <question>` to ask in a side fork that stays out of the main thread.
- **Read long results:** the bridge passes up to 48 kB of text inline, or 10 kB when images accompany it. For longer results it saves the text locally and sends the beginning, end, and file path. Pi also saves the full text of shortened conversation histories.
- **Watch work beside Pi:** in Rex, `tmux` makes the Swarm board, `/agy tasks`, and `/agy subagents` panes read-only. `/agy diff` opens an interactive view. `/agy artifact` shows a text file in a pane or opens other files in a separate application.
- **Track usage in Pi Metrics:** the plugin reads tokens, cache hits, timing, and child-agent usage from AGY's local databases. If steps are missing, it uses the turn totals AGY reports. Quota comes from `agy usage`, not another model call.

### Use multiple Google accounts

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/accounts.en.dark.svg">
  <img alt="Two Antigravity accounts, antigravity-1 and antigravity-2, each with its own sign-in, conversations and quota bars; /model switches between them, and both link to the rules and skills in ~/.gemini" src="./assets/accounts.en.light.svg" width="840">
</picture>

- **Sign in as many accounts as you need:** each `/login` → **Antigravity (AGY) · add account** creates a separate home under `~/.pi/agent/pi-antigravity/accounts/<id>/` and leaves your standalone Google sign-in in `~/.gemini` alone.
- **Switch accounts mid-conversation:** changing from `antigravity-1/gemini-4-neon` to `antigravity-2/gemini-4-neon` hands off prior context automatically and resumes the first account where it left off if you switch back.
- **Share rules:** where the files exist and the system supports links, each account links to `GEMINI.md`, `AGENTS.md`, and `config/` under `~/.gemini` for shared rules, skills, plugins, MCP servers, and hooks. Google sign-ins and conversations stay separate, but command-line tools can share your usual settings.
- **Check every quota without spending tokens:** run `/agy usage all` to check 5-hour and weekly buckets across all accounts in parallel.
- **Sign out or remove an account:** `/agy accounts login <id>` and `/agy accounts logout <id>` show which entry to pick in `/login` or `/logout`. Signing out removes the managed account's local Google sign-in, not its conversations. `/agy accounts remove <id>` asks separately about deleting the home. Add `--purge` to request deletion without that second prompt. Custom homes are kept.

## Commands and settings

### Commands

`/agy` is the only slash command by default and completes subcommands, account IDs, setting keys, and values. Turning on `commands.native` also registers AGY's workflow commands plus `/btw`, `/diff`, `/artifact`, and `/usage` at the top level. For account suggestions, type `/agy accounts login` followed by a space. The shorter `/agy login` still works.

| Command | Action |
| --- | --- |
| `/agy`, `/agy status` | Show configured accounts, ACP processes, bridge, open panes, and key settings. |
| `/agy accounts [list\|add\|remove\|rename\|login\|logout]` | Manage Antigravity accounts (`antigravity-1`, `antigravity-2`, …). |
| `/agy usage [all\|<account>]` | Show 5-hour and weekly quota bars without spending tokens. |
| `/agy swarm [<task>\|board\|web\|status\|close]` | Run an AGY Swarm and open or control its board pane. |
| `/agy boost <task>`, `/agy teamwork <task>`, `/agy goal <goal>` | Run AGY multi-agent orchestration workflows. |
| `/agy grill-me [topic]`, `/agy browser <task>`, `/agy learn [topic]`, `/agy schedule <spec>`, `/agy plan [task]` | Run the corresponding AGY workflows. |
| `/agy btw <question>` | Ask a side question in a fork without changing the conversation. |
| `/agy orchestrator [<preset>\|planner <model>\|executor <model>]` | Switch Orchestrator preset or choose planner and executor models. |
| `/agy models`, `/agy context [<conversation>]`, `/agy credits` | Inspect discovered models, exact context usage, or prepaid credits. |
| `/agy diff`, `/agy tasks`, `/agy subagents`, `/agy artifact [<path>]` | Open AGY's diff, live tasks, subagents, or conversation artifact beside Pi. |
| `/agy metrics`, `/agy panes [close]` | Open AGY's metrics page or list and close tracked panes. |
| `/agy compact [--dry-run\|--yes\|--undo]`, `/agy conversations [list\|clean\|compact]` | Compact the active session or manage saved AGY conversations on disk. |
| `/agy unbind [all]` | Forget this session's (or all sessions') AGY conversation bindings. |
| `/agy mcp`, `/agy plugins`, `/agy hooks`, `/agy permissions`, `/agy skills`, `/agy agents`, `/agy changelog`, `/agy commands` | Inspect AGY's own configuration without spending tokens. |
| `/agy remote-control [status\|start\|stop]` | Control AGY's remote-control daemon. |
| `/agy settings` | Open every setting in Pi's settings list. |
| `/agy set <key> <value>`, `/agy reset <key>\|all` | Change a setting or restore defaults. |
| `/agy update`, `/agy uninstall`, `/agy help` | Upgrade in place, remove the package and data, or list every subcommand. |

### Settings

Pi saves changed settings and the account list in `~/.pi/agent/pi-antigravity/config.json`. `/agy reset all` resets settings, not accounts. Where supported, `PI_ANTIGRAVITY_*` variables override the file for one run, with `ORBIT_AGY_*` as a legacy fallback. `AGY_BIN` overrides `agy.binary`. The table shows defaults without a terminal; only `acp.turnTimeoutMin` differs in a terminal.

| Key | Values | Default | Effect |
| --- | --- | --- | --- |
| `acp.profile` | `auto`, `strict`, `orchestration` | `auto` | Choose the profile for normal messages. `auto` uses Pi's tools unless a Swarm is running. AGY workflow commands always use `orchestration`. |
| `acp.mode` | `default`, `accept-edits`, `auto`, `plan` | `accept-edits` | AGY permission mode for the next turn. |
| `acp.sessionTimeoutMs` | `1000`–`300000` | `20000` | Timeout in milliseconds for one ACP session request. |
| `acp.turnTimeoutMin` | `0`–`1440` | `20` | Overall turn limit in minutes without a terminal. In a terminal it defaults to `0` (no limit). Set `0` explicitly to disable the limit in both modes. |
| `acp.inactivityTimeoutMin` | `0`–`1440` | `5` | Abort a turn after this many minutes without events; `0` disables it. |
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

To reuse the prompt cache, a `strict` conversation normally keeps its original system prompt across turns and restarts. Changes go with the next message unless they exceed 50 kB, in which case Pi sends a new system prompt.

When AGY asks for permission in interactive Pi, the dialog shows the full command and escapes invisible or directional characters. Use **Read on** to page through a long request. For edits, the dialog shows up to 200 lines per side and states how many lines it left out.

## Files, network and privacy

| Path | Contents | Lifetime |
| --- | --- | --- |
| `~/.pi/agent/pi-antigravity/config.json` | Settings and account list | Reset clears settings only; uninstall removes the file |
| `~/.pi/agent/pi-antigravity/sessions.json` | Pi session and AGY conversation bindings | `/agy unbind`, uninstall, or cleanup after 30 days without changes |
| `~/.pi/agent/pi-antigravity/accounts/<id>/` | Managed account home with Google sign-in, history, and shared links | Kept unless you approve deletion on removal or uninstall |
| `~/.pi/agent/pi-antigravity/acp-homes/` | Temporary homes for `strict` processes | Removed when processes stop; a later startup cleans up after a crash |
| `~/.pi/agent/pi-antigravity/logs/` | `agy` ACP process logs (rotated at 2 MB) | Removed with account or uninstall |
| `~/.pi/agent/pi-antigravity/spill/` | Full text of oversized requests, tool results, or histories | Files older than a day are swept when the bridge starts or closes |
| `~/.pi/agent/pi-antigravity/pending-usage/` | Usage waiting for inactive Pi sessions | On delivery or cleanup after 14 days |
| `~/.pi/agent/pi-antigravity/adding-accounts.json` | Account IDs reserved by sign-ins in progress | Reservations released when sign-in ends |
| `~/.pi/agent/pi-antigravity/models-cache.json`, `~/.pi/agent/pi-antigravity/state.json`, `~/.pi/agent/pi-antigravity/agy-update.json` | Model catalog cache and update state | Until uninstall |

- **Network:** `agy` sends requests to Google. If you haven't added an account, `agy models` can use your standalone sign-in. `quota.track` runs `agy usage` and `agy.update` runs `agy update`. Only `/agy update` and `update.check` contact the npm registry.
- **Shared settings:** AGY's command-line tools can use your usual settings and credentials for Git, GitHub, npm, Docker, Rust, Go, GPG, Kubernetes, and AWS across accounts.
- **Prompt adjustments:** to avoid HTTP 429 responses from Google, the plugin rewrites “inside pi, a coding agent harness” as “inside the pi coding agent harness” and omits the line beginning `- When asked about: extensions (docs/` from Pi's prompt and tool descriptions that quote it.
- **Local security:** the MCP bridge listens only on `127.0.0.1` with a random token, and AGY's SQLite databases are opened read-only. `agy` writes its own process logs under `logs/`, which Pi Antigravity does not rewrite.

## Limits

- **Latest `agy` required:** older `agy` releases that cannot accept Pi's prompt per session are refused until you run `agy update`.
- **Permission requests:** in `pi -p`, JSON, or RPC mode, `accept-edits` and `auto` approve AGY requests only for reads, edits, searches, and thinking. `default` and `plan` decline all such requests. These rules cover only requests AGY sends to Pi: AGY's `always-proceed` setting suppresses prompts. Pi tools keep their own rules.
- **Image handoff cap:** when handing history to a fresh AGY conversation after a model switch or compaction, up to 10 newest images (10 MB total) are attached and older ones leave a note.

## Uninstall

Run `/agy uninstall` in Pi. It stops the plugin's processes and panes, removes the package registration, cleans up its settings, model references, and Pi sign-ins, then reloads Pi. It asks separately before deleting the listed account homes. Choose **No** to keep their Google sign-ins and conversations. It leaves custom homes and the standalone `~/.gemini` installation alone, including AGY's own Orchestrator settings.

Running `pi remove npm:@orbit-labs-ai/pi-antigravity` in a shell removes the package, not its data. Delete `~/.pi/agent/pi-antigravity/` manually only if you also want to discard all managed sign-ins and conversations.

Licensed under the [MIT](./LICENSE) license. Copyright © 2026 Orbit Labs.
