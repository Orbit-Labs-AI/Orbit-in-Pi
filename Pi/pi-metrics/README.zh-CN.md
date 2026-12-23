# Pi Metrics

[English](./README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-metrics?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-metrics)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-metrics)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

在 Pi 的页脚和实时仪表盘里，随时看到首字延迟、生成速度、缓存省下的钱、上下文还剩多少，以及主会话和所有子代理一共花了多少。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="Pi Metrics 的 Overview 页签：上方显示费用、速度、剩余上下文和缓存命中率，下方分两栏展示明细，底部为实时页脚" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-metrics
```

## 安装

安装后在 Pi 中运行 `/reload`（或重启 Pi），实时指标页脚会替换默认页脚。按 `⌃⇧B`（macOS）或 `Alt+Shift+M`（Linux），或运行 `/metrics pane open`，即可打开仪表盘。

- **运行要求：** macOS 或 Linux 上的 Node.js 22.19+。Rex（可选）可将仪表盘停靠在 Pi 旁；非 Rex 终端则以交互浮层直接展示。
- **更新：** 如果单独安装了 Pi Metrics，`/metrics update` 只更新这个插件。如果从 npm 安装了 Orbit in Pi 整合包，同一命令会替换整个整合包。两种方式都会保留设置并重载 Pi。如果通过 Git 安装了整合包，请按命令提示运行 `pi update` 和 `/reload`。
- **多账号通道已迁移：** 多账号管理现已移至 [Pi Models](https://github.com/Orbit-Labs-AI/Orbit-in-Pi/blob/main/Pi/pi-models/README.zh-CN.md)；安装 Pi Models 后首次启动会自动迁走 `~/.pi/agent/pi-metrics/config.json` 中残留的账号配置。

## 功能

### 速度只算模型的时间，工具耗时不算在内

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/timing.zh-CN.dark.svg">
  <img alt="一轮对话的时间线：等到第一个 token 用 0.4 秒，模型用 3.0 秒输出 420 个 token，工具执行 1.2 秒。只有中间一段计入速度，页脚显示每秒 140 个 token。" src="./assets/timing.zh-CN.light.svg" width="840">
</picture>

- **读懂速度指标：** `TTFT` 是等待首个 token 的时间。`Speed`（页脚中的 `EFF TPS`）是每秒解码的 token 数，`Per token` 是解码每个 token 所需的毫秒数。后两项都不计入工具执行时间和开始输出前的静默思考时间。
- **看得出模型在思考：** 模型思考时，会动的图标和轮换的短语代替 Pi 固定不变的 `Working`（`thinking.indicator`），短语可以用 `thinking.words` 自己定。
- **缓存省了多少钱：** 把同一段对话有缓存和没有缓存的提示词费用放在一起比，显示净省的金额和前缀命中率；哪一轮重新写了缓存也看得到。
- **浏览六个页签：** 打开 `/metrics pane`，按 `1`–`6` 可依次进入 **Overview**、**Agents**、**Context**、**Inspector**、**Trajectory** 或 **Codemode**。用 `↑`/`↓` 在组或行之间移动。在 Overview 中，按 `a` 可切换到所有代理或仅看主会话。按 `t` 切换主题，按 `?` 查看帮助，按 `q` 关闭。

### 主会话与所有子代理汇成一个总计

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/rollups.zh-CN.dark.svg">
  <img alt="主会话、子代理、后台 pi -p 任务和 AGY Swarm 的费用条首尾相接，合计 $0.183；Swarm 的金额标有 API-eq" src="./assets/rollups.zh-CN.light.svg" width="840">
</picture>

- **查看子代理费用：** 页脚显示 Pi 自身的总额和其中尚未包含的子代理费用，格式为 `$主会话 (+$子运行)`。Agents 页签列出子代理、从 shell 启动的 `pi -p` 和 Pi Antigravity Swarm 工作代理。若多份报告可能重复计费，页脚会显示 `overlap?`，总额不再加上有疑问的部分。
- **区分实付与估算：** `API-eq` 表示按 API 价格估算的费用，不是账单。服务商明确报告的费用优先，即使为零也一样。
- **查看上下文与配额：** Overview 显示剩余上下文，打开 Context 可查看各项占用和距离压缩还剩多少空间。页脚显示当前模型可用的配额读数，例如 Pi Antigravity 的 5 小时与每周额度。
- **无界面运行也能看摘要：** 开启 `summary.print`（或单次传入 `--metrics-summary`）即可在 `pi -p` / JSON 运行结束时向 `stderr` 输出简短统计，不污染 `stdout`；传入 `--metrics-no-footer` 可单次隐藏页脚。

## 命令与设置

### 命令

`/metrics` 支持子命令、面板/页脚动作与设置键补全。默认快捷键：`⌃⇧M`（`Alt+M`）折叠页脚，`⌃⇧B`（`Alt+Shift+M`）开关仪表盘。

| 命令 | 说明 |
| --- | --- |
| `/metrics`、`/metrics summary` | 显示当前分支的请求耗时和缓存统计，以及所有分支的 token 与费用总计。 |
| `/metrics details` | 查看页脚完整数据、代理用量、配额读数和扩展状态，包括页脚空间不足时省略的项目。 |
| `/metrics pane [open\|close\|toggle\|focus\|ratio <20-70>\|side <right\|left\|below>]` | 打开、关闭或调整 6 标签实时仪表盘（Rex 侧栏或浮层）。 |
| `/metrics footer on\|off\|collapse\|expand\|toggle` | 显示、隐藏或折叠 3 行指标页脚。 |
| `/metrics accounts` | 说明多账号通道已迁至 Pi Models。 |
| `/metrics settings` | 在交互式终端中打开设置面板，其他模式下列出各项当前值。 |
| `/metrics set <key> <value>`、`/metrics reset <key>\|all` | 修改单项设置或恢复默认值。 |
| `/metrics update`、`/metrics uninstall`、`/metrics help` | 更新所安装的包、卸载或停用 Pi Metrics 并清理其数据，或列出全部子命令。 |

### 设置

Pi Metrics 将非默认设置保存到 `~/.pi/agent/pi-metrics/config.json`。改动快捷键后请运行 `/reload`。`pane.side` 在下次打开面板时生效，`pane.ratio` 还会调整已打开的 Rex 面板。

| 键 | 可选值 | 默认值 | 效果 |
| --- | --- | --- | --- |
| `footer.enabled` | `on`、`off` | `on` | 显示 3 行实时指标页脚（`--metrics-no-footer` 可单次关闭）。 |
| `footer.collapsed` | `on`、`off` | `off` | 启动时先显示单行折叠页脚，随时按 `keys.footer` 展开。 |
| `thinking.indicator` | `on`、`off` | `on` | 模型思考时显示律动图标与轮换提示词。 |
| `thinking.words` | 逗号分隔词表或 `none` | `none` | 自定义思考提示词；`none` 使用内置阶段词表。 |
| `pane.side` | `right`、`left`、`below` | `right` | 在 Rex 中打开仪表盘面板的位置。 |
| `pane.ratio` | `20`–`70` | `42` | Rex 仪表盘面板占 Pi 可用空间的百分比。 |
| `keys.footer` | 快捷键或 `none` | `⌃⇧M · Alt+M` | 折叠或展开页脚。 |
| `keys.dashboard` | 快捷键或 `none` | `⌃⇧B · Alt+Shift+M` | 打开或关闭仪表盘。 |
| `recording.samples` | `on`、`off` | `off` | 每 250 ms 在会话中保存一次输出速率采样（连续输出每分钟约 25–35 KB）。 |
| `summary.print` | `on`、`off` | `off` | `-p` / JSON 运行结束时向 `stderr` 打印摘要（`--metrics-summary` 单次生效）。 |
| `update.check` | `on`、`off` | `off` | 启动时每天最多检查一次 npm 新版本。已注册 Orbit in Pi 整合包时，Pi Metrics 会跳过这项检查。 |

## 工作原理

Pi Metrics 从会话记录中读取已完成的轮次，不改动 Pi 发给模型的消息，因此 Pi 仍能在空闲时为提示缓存续热。EFF TPS 用解码输出的 token 数除以实际观测到的流式输出秒数。仪表盘直接在 Pi 中显示，或在 Rex 中通过本机 Unix 套接字接收更新。

扩展可通过 `src/agent-bridge.ts` 上报子代理请求。事件格式以及如何将子代理用量关联到工具调用，见[扩展契约](https://github.com/Orbit-Labs-AI/Orbit-in-Pi/blob/main/Pi/pi-metrics/docs/contracts.md)。

## 文件、网络与隐私

| 路径 | 内容 | 保留期限 |
| --- | --- | --- |
| `~/.pi/agent/pi-metrics/config.json` | 改过的设置 | 直到 `reset` 或卸载 |
| `~/.pi/agent/pi-metrics/state.json` | 已安装版本与更新检查时间戳 | 直到卸载 |
| `~/.pi/agent/pi-metrics/children/` | 从 shell 启动的 Pi 运行在本机写入的报告 | 后续子运行会清理两周未改动的目录；卸载时删除其余记录。 |
| 会话 `.jsonl` 自定义条目 | 请求计时、用量、子运行和配额读数 | 随会话保留，卸载插件后仍在。 |

- **网络：** 仅 `/metrics update` 与 `update.check` 访问 npm registry；全部指标统计与仪表盘通信均在本机完成。
- **隐私：** Inspector 在本机读取消息和工具输出。Metrics 保存标识符、计时和计数，不保存对话正文。子运行报告可能包含其会话文件路径。

会话中的自定义条目包括 `orbit.pi-metrics.v2`（请求）、`orbit.pi-metrics.run.v2`（活动）、`orbit.pi-metrics.trace.v2`（事件和可选采样）、`orbit.pi-metrics.child.v1` 和 `orbit.pi-metrics.delegation.v1`（工具结果）、`orbit.pi-metrics.linked.v1`（从 shell 启动的子运行）、`orbit.pi-metrics.agent.v1` 和 `orbit.pi-metrics.agent.v2`（代理报告），以及 `orbit.pi-metrics.quota.v1`（配额读数）。

## 限制

- **价格缺失：** 没有服务商报价或适用的目录单价时，仍会显示 token 和耗时。费用显示为 `$0` 不代表请求一定免费。
- **速率采样默认关闭：** 仅在需要离线分析毫秒级速率曲线时开启 `recording.samples`（连续流式输出每分钟约增加 25–35 KB 会话体积）。
- **侧栏停靠环境：** 需要 Rex 才能停靠仪表盘，其他交互式终端会显示全宽浮层。

## 卸载

若 `config.json` 中仍有账号通道，请先安装 Pi Models 并启动一次 Pi，再卸载，以免丢失通道。

在 Pi 空闲时运行 `/metrics uninstall`。确认后，Pi 会关闭仪表盘并删除 `~/.pi/agent/pi-metrics/`。单独安装的 Pi Metrics 会被取消注册。如果安装的是 Orbit in Pi 整合包，此命令只停用 Pi Metrics，其他插件仍保留。Pi 通常会自动重载；如有提示，请按提示重载或重启。

若单独安装了 Pi Metrics，也可在终端运行 `pi remove npm:@orbit-labs-ai/pi-metrics` 并删除 `~/.pi/agent/pi-metrics/`。

基于 [MIT](./LICENSE) 协议开源。版权所有 © 2026 Orbit Labs。
