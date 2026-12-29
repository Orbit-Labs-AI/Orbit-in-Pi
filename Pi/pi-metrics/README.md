# Pi Metrics

English | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-metrics?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-metrics)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-metrics)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

See in Pi's footer and a live dashboard how fast the model answers, what the prompt cache saves, how much context is left, and what your session and all its agents cost together.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="Pi Metrics Overview with cost, speed, remaining context and running agents above the details, among them what the main session and its subagent spent, and the live footer" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-metrics
```

## Install

Run `/reload` (or restart Pi) after installing. The metrics footer replaces Pi's default footer. Press `⌃⇧B` on macOS or `Alt+Shift+M` on Linux, or run `/metrics pane open`, to open the dashboard.

- **Requirements:** Node.js 22.19+ on macOS or Linux. Rex is optional and docks the dashboard beside Pi; outside Rex, it opens as a live overlay over Pi.
- **Update:** `/metrics update` installs the newest version and reloads Pi; your settings stay. If Pi Metrics came with Orbit in Pi, this updates the whole bundle. For long release notes, choose **All notes** (`v`) to read beyond the highlights before you agree. Other Pi windows keep the old version until you run `/reload` there.

## Features

### Speed counts the model's time, not that of your tools

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/timing.en.dark.svg">
  <img alt="One turn on a time line: 0.4 seconds until the first token, 3.0 seconds in which the model writes 420 tokens, 1.2 seconds in which a tool runs. Only the middle part counts, so the footer shows 140 tokens per second." src="./assets/timing.en.light.svg" width="840">
</picture>

- **Read the speed figures:** the footer's `TTFT` counts up until the current request receives its first token, then shows the wait for that request. `Speed` (`EFF TPS` or `TPS` in the footer) estimates how many tokens the model decodes per second, and Overview adds the milliseconds per token. Neither includes tool runs or silent reasoning before streaming.
- **Read a partial result:** `so far` covers the measurable replies of the current activity, even after a failed request. Until one qualifies, `last` marks the previous available rate. A dash means there is no reliable estimate.
- **See when a model is thinking:** replaces Pi's static `Working` spinner with a pulsing indicator and changing status words (`thinking.indicator`), even for models that withhold reasoning summaries until thinking ends. Customize words with `thinking.words`.
- **What the cache saves:** compares the cost of your prompts with and without the cache, and shows what you saved, the hit rate, and how many requests missed the cache and why.

### Read the dashboard in a pane, over Pi or on a phone

After a Rex restart, resume the same Pi session in its original pane. An open dashboard returns where you left it, without taking the keyboard. Pi does not reopen a pane you closed or replace a shell you have started using.

Open `/metrics pane`. It works from 32 columns by 10 rows up: what you open appears beside the list, below it or in its place, and you keep your place when you drag the divider or turn the phone. Tap a row or press `Enter` to open it. Tap **More** in the tab bar or the bottom row for the tabs or actions that do not fit. When your terminal does not forward taps, use the keys:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/phone.dark.png">
  <img alt="The dashboard in three windows as narrow as a phone. Overview has the key figures one below the other, Trajectory a bar for the prompt of each step with new and cached tokens, and Inspector one turn opened to read. The footer keeps the wait, the rate, the context and the cost." src="./assets/phone.light.png" width="840">
</picture>

- `1` **Overview:** scroll the figures with `↑`/`↓` or `PgUp`/`PgDn`. Press `a` to switch between the main session and all agents.
- `2` **Agents** and `3` **Context:** `Space` folds or unfolds a group. Open an agent for its requests, or a text for its contents. A turn of the main session counts one reply.
- `4` **Inspector:** starts at the latest turn and follows new ones until you move away or open a turn. Press `f` to filter, `/` to search the current page, `x` to unfold thinking and tools, or `w` to switch line wrapping. With little space the model name and token counts follow the text.
- `5` **Trajectory:** `←`/`→` move between steps. Press `Enter` to read a step or `e` to open the events.
- `6` **Codemode:** `[` and `]` change scripts, `+` and `-` zoom the timeline. Open the first row for the script, or a call for its arguments and result.

Use `Tab` to change tabs, `?` for help, `t` for light or dark, `r` to refresh, `Esc` to go back and `q` to close. Move past the edge of a list for older pages. `Home` and `End` go to the two ends.

**In the footer**, tap **More** or run `/metrics details` for a report with every figure, the statuses of extensions and the quota readings. The arrow button folds the footer to one line; below 20 rows it folds by itself. On narrow screens `◫` is context used, `◷` the wait for the first token, `↯` the effective rate and `*` a rate from an earlier activity. A warning can shrink to `!`.

### Roll up main turns and child agents into one Grand Total

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/rollups.en.dark.svg">
  <img alt="Bars for the main session, subagents, background pi -p runs and an AGY Swarm, each starting where the one before ends, add up to a Grand Total of $0.183; the plan covers the Swarm" src="./assets/rollups.en.light.svg" width="840">
</picture>

- **Follow child costs:** without a plan, the footer shows the main session and the extra cost of its agents as `$main (+$children)`. With a plan, it groups both by how you pay. `/metrics details` shows them separately. The Agents tab lists subagents, shell-started `pi -p` runs, the agents of a Pi Antigravity Swarm and the translations of Translator. If reports may overlap, `overlap?` marks the uncertainty and the total excludes the disputed amount.
- **See who pays:** the footer marks a model you use through a subscription with `(sub)`. With Radius it follows the last answer: `(sub)` for your membership, `(payg)` for pay-as-you-go.
- **Read `COST $0.147 · PLAN ≈$0.036`:** $0.147 is the cost of metered usage. Your plan covers work that would cost about $0.036 at API rates. The dashboard includes both in **Usage value** ($0.183). In **Agents**, `on plan` means the plan covers that whole amount. A price reported by the provider takes precedence, including zero.
- **Watch context and quota:** Overview shows the remaining context. Open Context for the breakdown and space before compaction. `≈` marks estimates before a reply supplies a count. The footer shows available quota readings for the current model, such as Pi Antigravity's 5-hour and weekly limits.
- **Summaries without the interface:** turn on `summary.print` (or pass `--metrics-summary` on a single run) to write a compact summary to `stderr` in `pi -p` / JSON runs without touching `stdout`. Pass `--metrics-no-footer` to hide the footer for one run.

## Commands and settings

### Commands

`/metrics` completes subcommands, pane/footer actions, and setting keys. Default shortcuts: `⌃⇧M` (`Alt+M`) folds the footer, `⌃⇧B` (`Alt+Shift+M`) toggles the dashboard.

| Command | Action |
| --- | --- |
| `/metrics`, `/metrics summary` | Show request timing and cache figures for the active branch, plus token and cost totals across all branches. |
| `/metrics details` | Show full footer figures, agent usage, quota readings and extension statuses, including items that do not fit in the footer. |
| `/metrics pane [open\|close\|toggle\|focus\|ratio <20-70>\|side <right\|left\|below>]` | Open, close, or position the live 6-tab dashboard (Rex side pane or overlay). |
| `/metrics footer on\|off\|collapse\|expand\|toggle` | Show, hide, or fold the footer. |
| `/metrics accounts` | Say where several accounts of one provider are set up: in [Pi Models](https://github.com/Orbit-Labs-AI/Orbit-in-Pi/blob/main/Pi/pi-models/README.md). |
| `/metrics settings` | Open the settings panel in the terminal, or list the current values in other modes. |
| `/metrics set <key> <value>`, `/metrics reset <key>\|all` | Change a setting or restore defaults. |
| `/metrics update`, `/metrics uninstall`, `/metrics help` | Update the installed package, remove or disable Pi Metrics and delete its data, or list every subcommand. |

### Settings

Pi Metrics saves non-default settings in `~/.pi/agent/pi-metrics/config.json`. Run `/reload` after changing shortcuts. `pane.side` applies when you next open a pane; `pane.ratio` also resizes an open Rex pane.

| Key | Values | Default | Effect |
| --- | --- | --- | --- |
| `footer.enabled` | `on`, `off` | `on` | Show the live metrics footer (`--metrics-no-footer` overrides for one run). |
| `footer.collapsed` | `on`, `off` | `off` | Start with the compact 1-line footer; toggle anytime with `keys.footer`. |
| `thinking.indicator` | `on`, `off` | `on` | Show a pulsing glyph and rotating words while the model thinks. |
| `thinking.words` | comma-separated words, `none` | `none` | Custom words for the thinking indicator; `none` uses the built-in progression. |
| `pane.side` | `right`, `left`, `below` | `right` | Where `/metrics pane` opens the dashboard inside Rex. |
| `pane.ratio` | `20`–`70` | `42` | Percentage of Pi's space taken by the Rex dashboard pane. |
| `keys.footer` | shortcut, `none` | `⌃⇧M · Alt+M` | Collapse or expand the footer. |
| `keys.dashboard` | shortcut, `none` | `⌃⇧B · Alt+Shift+M` | Open or close the dashboard. |
| `recording.samples` | `on`, `off` | `off` | Save 250 ms output-rate samples in the session (~25–35 KB per minute of streaming). |
| `summary.print` | `on`, `off` | `off` | Print a short summary to `stderr` at the end of `-p` / JSON runs (`--metrics-summary` for one run). |
| `update.check` | `on`, `off` | `off` | Check npm at startup at most once a day. In the Orbit in Pi bundle, this looks for a newer bundle. |

## How it works

Pi Metrics reads finished turns from the session store without changing the messages Pi sends to the model. This lets Pi keep the prompt cache warm. The dashboard draws in Pi itself or, in Rex, receives what changed over a Unix socket on this machine.

To avoid measuring a provider's initial burst, Metrics ignores the first 100 ms of output and estimates the remaining tokens from the length of the text, counting a Chinese, Japanese or Korean character as one token and four other characters as one. It needs at least 500 ms after the burst. When the provider reports its own stream duration, that clock needs no adjustment. Reports that do not say when the text arrived need at least two seconds of streaming.

Extensions can report child requests through `src/agent-bridge.ts`. See [the integration contracts](https://github.com/Orbit-Labs-AI/Orbit-in-Pi/blob/main/Pi/pi-metrics/docs/contracts.md) for the event formats and how to link a child's usage to its tool call.

## Files, network and privacy

| Path | Contents | Lifetime |
| --- | --- | --- |
| `~/.pi/agent/pi-metrics/rex/*.json` | Dashboard pane ID | Until Pi confirms the pane is gone, or it has been unused for 30 days |
| `~/.pi/agent/pi-metrics/config.json` | Non-default settings | Until `reset` or uninstall |
| `~/.pi/agent/pi-metrics/state.json` | Installed version and update-check timestamp | Until uninstall |
| `~/.pi/agent/pi-metrics/children/` | Local reports from shell-started Pi runs | A later child run removes folders untouched for two weeks; uninstall removes the rest. |
| Session `.jsonl` custom entries | Request and script timing, child usage and quota readings | Kept with the session, including after uninstall. |

- **Network:** used only for `/metrics update` and `update.check` (npm registry). All measurements and dashboard traffic stay local.
- **Privacy:** the Inspector reads messages and tool output locally. Metrics records identifiers, timings and counts, not the conversation text. A child report can include its session file path.

Each recorded turn adds one timing entry (`orbit.pi-metrics.v3`), including any codemode scripts. Each activity adds one summary (`orbit.pi-metrics.activity.v3`). The original reply and tool results supply model, usage and subagent details. After a crash, earlier recorded turns still count and an activity without a summary appears as interrupted.

Other entries are `orbit.pi-metrics.trace.v2` (HTTP errors, how long compactions took and optional samples), `orbit.pi-metrics.child.v1` (nested tool results), `orbit.pi-metrics.linked.v1` (shell runs), `orbit.pi-metrics.agent.v1` and `orbit.pi-metrics.agent.v2` (agent reports), and `orbit.pi-metrics.quota.v1` (quota readings). In sessions of earlier versions, Metrics also reads `orbit.pi-metrics.v1`, `orbit.pi-metrics.v2`, `orbit.pi-metrics.run.v2` and `orbit.pi-metrics.delegation.v1`, and leaves them as they are.

## Limits

- **Missing prices:** without a provider price or an applicable catalog rate, the model still shows tokens and timing. A displayed `$0` does not prove a request was free.
- **Replies without a speed:** a reply that is too short, or whose reasoning the provider holds back until the end, shows a dash instead of a guess.

## Uninstall

Run `/metrics uninstall` while Pi is idle. It lists what it will delete and asks first. Then it closes the dashboard, removes the package and `~/.pi/agent/pi-metrics/`, and reloads Pi. In Orbit in Pi it switches off only Pi Metrics. If you have Pi Metrics on its own as well, it removes only the copy in use and keeps the data for the other.

By hand, run `pi remove npm:@orbit-labs-ai/pi-metrics` and delete `~/.pi/agent/pi-metrics/`.

Licensed under the [MIT](./LICENSE) license. Copyright © 2026 Orbit Labs.
