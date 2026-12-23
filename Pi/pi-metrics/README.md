# Pi Metrics

English | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-metrics?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-metrics)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-metrics)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

See in Pi's footer and a live dashboard how fast the model answers, what the prompt cache saves, how much context is left, and what your session and all its agents cost together.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="Pi Metrics Overview with cost, speed, remaining context and cache hit rate above two columns of details and the live footer" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-metrics
```

## Install

Run `/reload` (or restart Pi) after installing. The metrics footer replaces Pi’s default footer. Press `⌃⇧B` on macOS or `Alt+Shift+M` on Linux, or run `/metrics pane open`, to open the dashboard.

- **Requirements:** Node.js 22.19+ on macOS or Linux. Rex is optional and docks the dashboard beside Pi; outside Rex, it opens as a live overlay over Pi.
- **Update:** if you installed Pi Metrics on its own, `/metrics update` updates just this plugin. If you installed the Orbit in Pi bundle from npm, the same command replaces the whole bundle. Both keep your settings and reload Pi. For a Git installation of the bundle, follow the command’s `pi update` and `/reload` instructions.
- **Account channels moved:** multi-account channels now live in [Pi Models](https://github.com/Orbit-Labs-AI/Orbit-in-Pi/blob/main/Pi/pi-models/README.md); installing Pi Models migrates any channels left in `~/.pi/agent/pi-metrics/config.json` automatically.

## Features

### Speed counts the model's time, not that of your tools

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/timing.en.dark.svg">
  <img alt="One turn on a time line: 0.4 seconds until the first token, 3.0 seconds in which the model writes 420 tokens, 1.2 seconds in which a tool runs. Only the middle part counts, so the footer shows 140 tokens per second." src="./assets/timing.en.light.svg" width="840">
</picture>

- **Read the speed figures:** `TTFT` measures the wait for the first token. `Speed` (`EFF TPS` in the footer) shows decoded tokens per second. `Per token` shows milliseconds per decoded token. Both exclude tool runs and silent reasoning before streaming.
- **See when a model is thinking:** replaces Pi's static `Working` spinner with a pulsing indicator and changing status words (`thinking.indicator`), even for models that withhold reasoning summaries until thinking ends. Customize words with `thinking.words`.
- **What the cache saves:** compares the cost of your prompts with and without the cache, and shows the net savings, the hit rate of the prefix, and the turns that had to write the cache anew.
- **Explore the six tabs:** open `/metrics pane` and press `1`–`6` for **Overview**, **Agents**, **Context**, **Inspector**, **Trajectory** or **Codemode**. Use `↑`/`↓` to move between groups or rows. In Overview, `a` switches between all agents and the main session. Press `t` to switch themes, `?` for help or `q` to close.

### Roll up main turns and child agents into one Grand Total

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/rollups.en.dark.svg">
  <img alt="Bars for the main session, subagents, background pi -p runs and an AGY Swarm, each starting where the one before ends, add up to a Grand Total of $0.183; the amount of the Swarm is marked API-eq" src="./assets/rollups.en.light.svg" width="840">
</picture>

- **Follow child costs:** the footer shows Pi’s own total plus reported child costs not already included: `$main (+$children)`. The Agents tab includes subagents, shell-started `pi -p` runs and Pi Antigravity Swarm workers. If reports may overlap, `overlap?` marks the uncertainty and the total excludes the disputed amount.
- **Distinguish billed spend from estimates:** `API-eq` marks an estimate at API rates, not a bill. A price explicitly reported by the provider takes precedence, including zero.
- **Watch context and quota:** Overview shows the remaining context. Open Context for the breakdown and space before compaction. The footer shows available quota readings for the current model, such as Pi Antigravity’s 5-hour and weekly limits.
- **Summaries without the interface:** turn on `summary.print` (or pass `--metrics-summary` on a single run) to write a compact summary to `stderr` in `pi -p` / JSON runs without touching `stdout`. Pass `--metrics-no-footer` to hide the footer for one run.

## Commands and settings

### Commands

`/metrics` completes subcommands, pane/footer actions, and setting keys. Default shortcuts: `⌃⇧M` (`Alt+M`) folds the footer, `⌃⇧B` (`Alt+Shift+M`) toggles the dashboard.

| Command | Action |
| --- | --- |
| `/metrics`, `/metrics summary` | Show request timing and cache figures for the active branch, plus token and cost totals across all branches. |
| `/metrics details` | Show full footer figures, agent usage, quota readings and extension statuses, including items that do not fit in the footer. |
| `/metrics pane [open\|close\|toggle\|focus\|ratio <20-70>\|side <right\|left\|below>]` | Open, close, or position the live 6-tab dashboard (Rex side pane or overlay). |
| `/metrics footer on\|off\|collapse\|expand\|toggle` | Show, hide, or fold the 3-row footer. |
| `/metrics accounts` | Explain the move of account channels to Pi Models. |
| `/metrics settings` | Open the settings panel in the terminal, or list the current values in other modes. |
| `/metrics set <key> <value>`, `/metrics reset <key>\|all` | Change a setting or restore defaults. |
| `/metrics update`, `/metrics uninstall`, `/metrics help` | Update the installed package, remove or disable Pi Metrics and delete its data, or list every subcommand. |

### Settings

Pi Metrics saves non-default settings in `~/.pi/agent/pi-metrics/config.json`. Run `/reload` after changing shortcuts. `pane.side` applies when you next open a pane; `pane.ratio` also resizes an open Rex pane.

| Key | Values | Default | Effect |
| --- | --- | --- | --- |
| `footer.enabled` | `on`, `off` | `on` | Show the live 3-row metrics footer (`--metrics-no-footer` overrides for one run). |
| `footer.collapsed` | `on`, `off` | `off` | Start with the compact 1-line footer; toggle anytime with `keys.footer`. |
| `thinking.indicator` | `on`, `off` | `on` | Show a pulsing glyph and rotating words while the model thinks. |
| `thinking.words` | comma-separated words, `none` | `none` | Custom words for the thinking indicator; `none` uses the built-in progression. |
| `pane.side` | `right`, `left`, `below` | `right` | Where `/metrics pane` opens the dashboard inside Rex. |
| `pane.ratio` | `20`–`70` | `42` | Percentage of Pi's space taken by the Rex dashboard pane. |
| `keys.footer` | shortcut, `none` | `⌃⇧M · Alt+M` | Collapse or expand the footer. |
| `keys.dashboard` | shortcut, `none` | `⌃⇧B · Alt+Shift+M` | Open or close the dashboard. |
| `recording.samples` | `on`, `off` | `off` | Save 250 ms output-rate samples in the session (~25–35 KB per minute of streaming). |
| `summary.print` | `on`, `off` | `off` | Print a short summary to `stderr` at the end of `-p` / JSON runs (`--metrics-summary` for one run). |
| `update.check` | `on`, `off` | `off` | Check npm at startup at most once a day. Pi Metrics skips this check when the Orbit in Pi bundle is registered. |

## How it works

Pi Metrics reads finished turns from the session store without changing the messages Pi sends to the model. This lets Pi keep the prompt cache warm. EFF TPS divides decoded output tokens by observed stream time in seconds. The dashboard draws in Pi or receives local updates over a Unix socket in Rex.

Extensions can report child requests through `src/agent-bridge.ts`. See [the integration contracts](https://github.com/Orbit-Labs-AI/Orbit-in-Pi/blob/main/Pi/pi-metrics/docs/contracts.md) for the event formats and how to link a child’s usage to its tool call.

## Files, network and privacy

| Path | Contents | Lifetime |
| --- | --- | --- |
| `~/.pi/agent/pi-metrics/config.json` | Non-default settings | Until `reset` or uninstall |
| `~/.pi/agent/pi-metrics/state.json` | Installed version and update-check timestamp | Until uninstall |
| `~/.pi/agent/pi-metrics/children/` | Local reports from shell-started Pi runs | A later child run removes folders untouched for two weeks; uninstall removes the rest. |
| Session `.jsonl` custom entries | Request timing, usage, child runs and quota readings | Kept with the session, including after uninstall. |

- **Network:** used only for `/metrics update` and `update.check` (npm registry). All measurements and dashboard traffic stay local.
- **Privacy:** the Inspector reads messages and tool output locally. Metrics records identifiers, timings and counts, not the conversation text. A child report can include its session file path.

The session’s custom entries are `orbit.pi-metrics.v2` (requests), `orbit.pi-metrics.run.v2` (activities), `orbit.pi-metrics.trace.v2` (events and optional samples), `orbit.pi-metrics.child.v1` and `orbit.pi-metrics.delegation.v1` (tool results), `orbit.pi-metrics.linked.v1` (shell runs), `orbit.pi-metrics.agent.v1` and `orbit.pi-metrics.agent.v2` (agent reports), and `orbit.pi-metrics.quota.v1` (quota readings).

## Limits

- **Missing prices:** without a provider price or an applicable catalog rate, the model still shows tokens and timing. A displayed `$0` does not prove a request was free.
- **Rate sampling off by default:** turn on `recording.samples` only when you want sub-second rate curves for offline analysis (~25–35 KB per minute of continuous streaming).
- **Dashboard side pane:** docking requires Rex. Other interactive terminals show a full-width overlay.

## Uninstall

If account channels remain in `config.json`, install Pi Models and start Pi once before uninstalling to keep them.

Run `/metrics uninstall` while Pi is idle. After confirmation, Pi closes the dashboard and deletes `~/.pi/agent/pi-metrics/`. A standalone installation is unregistered. In the Orbit in Pi bundle, this disables only Pi Metrics; the other plugins stay installed. Pi normally reloads automatically. If you see a notice, follow its reload or restart instructions.

For a standalone installation, you can instead run `pi remove npm:@orbit-labs-ai/pi-metrics` and delete `~/.pi/agent/pi-metrics/`.

Licensed under the [MIT](./LICENSE) license. Copyright © 2026 Orbit Labs.
