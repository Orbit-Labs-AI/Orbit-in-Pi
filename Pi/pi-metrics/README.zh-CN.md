# Pi Metrics

[English](./README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-metrics?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-metrics)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-metrics)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

在 Pi 的页脚和实时仪表盘里，随时看到首字延迟、生成速度、缓存省下的钱、上下文还剩多少，以及主会话和所有子代理一共花了多少。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="Pi Metrics 的 Overview 页签：上方显示费用、速度、剩余上下文和运行中的代理，下方是明细，包括主会话和子代理各自的花费，底部为实时页脚" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-metrics
```

## 安装

安装后在 Pi 中运行 `/reload`（或重启 Pi），实时指标页脚会替换默认页脚。按 `⌃⇧B`（macOS）或 `Alt+Shift+M`（Linux），或运行 `/metrics pane open`，即可打开仪表盘。

- **运行要求：** macOS 或 Linux，Node.js 22.19+。Rex 不是必需的：在 Rex 里，仪表盘开在 Pi 旁边的窗格中；在其他终端里，它以浮层显示在 Pi 之上。
- **更新：** `/metrics update` 会安装最新版本并重载 Pi，设置保持不变。如果 Pi Metrics 是随 Orbit in Pi 安装的，更新的是整个整合包。更新说明较长时，除了摘要，还可以点 **All notes** 或按 `v` 阅读全文，再决定是否更新。其他已打开的 Pi 窗口仍用旧版本，请在那里运行 `/reload`。

## 功能

### 速度只算模型的时间，工具耗时不算在内

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/timing.zh-CN.dark.svg">
  <img alt="一轮对话的时间线：等到第一个 token 用 0.4 秒，模型用 3.0 秒输出 420 个 token，工具执行 1.2 秒。只有中间一段计入速度，页脚显示每秒 140 个 token。" src="./assets/timing.zh-CN.light.svg" width="840">
</picture>

- **读懂速度指标：** 页脚的 `TTFT` 在当前请求等待首个 token 时计时，首个 token 到达后保留这次请求的等待时长。`Speed`（页脚中的 `EFF TPS` 或 `TPS`）估算模型每秒解码多少个 token，Overview 还会给出每个 token 所需的毫秒数。两者都不计入工具执行时间和开始输出前的静默思考时间。
- **读懂阶段性结果：** `so far` 表示本次活动中已能测速的回复。某次请求失败不会抹去这些数据。本次活动还没有可用的测速结果时，`last` 标出此前最近一次可用的速度。横线表示暂无可靠估算。
- **看得出模型在思考：** 模型思考时，会动的图标和轮换的短语代替 Pi 固定不变的 `Working`（`thinking.indicator`），短语可以用 `thinking.words` 自己定。
- **缓存省了多少钱：** 把同一段对话有缓存和没有缓存的提示词费用放在一起比，显示省下的金额、命中率，以及有多少次请求没有命中、原因是什么。

### 在窗格、Pi 浮层或手机上查看仪表盘

Rex 重启后，在原窗格恢复同一个 Pi 会话，之前打开的仪表盘就会回到原位，不会抢走键盘焦点。你已关闭的窗格不会重开，正在使用的 shell 也会原样保留。

运行 `/metrics pane`。从 32 列 × 10 行起都能完整使用：打开的内容会按空间大小显示在列表旁边、下方或原位，拖动分隔线或旋转手机后仍停在原处。点一行或按 `Enter` 打开它。放不下的页签和操作，点页签栏或底部的 **More** 就能找到。终端不转发点按时，可以用下面的按键：

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/phone.dark.png">
  <img alt="仪表盘显示在三个手机宽度的窗口里：Overview 把主要指标上下排列；Trajectory 用柱形表示每一步的提示词，区分新增和缓存的 token；Inspector 打开了一轮对话供阅读。页脚保留等待时间、速率、上下文和费用。" src="./assets/phone.light.png" width="840">
</picture>

- `1` **Overview：** 用 `↑`/`↓` 或 `PgUp`/`PgDn` 滚动查看指标。按 `a` 切换到仅看主会话或查看所有代理。
- `2` **Agents** 和 `3` **Context：** 按 `Space` 折叠或展开分组。打开代理查看它发出的请求，打开文本查看原文。主会话每次回复计一轮。
- `4` **Inspector：** 打开时定位到最新一轮，并跟随新回复，直到你移到别处或打开某一轮。按 `f` 筛选，`/` 搜索当前页，`x` 展开思考和工具调用，`w` 切换自动换行。空间不足时，模型名称和 token 数放在正文之后。
- `5` **Trajectory：** 用 `←`/`→` 切换步骤。按 `Enter` 阅读该步内容，按 `e` 查看事件。
- `6` **Codemode：** 用 `[` 和 `]` 切换脚本，`+` 和 `-` 缩放时间线。打开首行查看脚本，打开某次调用查看参数和结果。

按 `Tab` 切换页签，`?` 查看帮助，`t` 切换深浅主题，`r` 刷新，`Esc` 返回上层，`q` 关闭。移过列表边界可翻页查看较早的记录，`Home` 和 `End` 分别前往两端。

**在页脚**点 **More** 或运行 `/metrics details`，会打开一份报告，列出全部指标、扩展状态和配额读数。点箭头按钮可把页脚折叠成一行，窗口不足 20 行时会自动折叠。窄屏上的 `◫` 表示上下文占用，`◷` 表示首个 token 的等待时间，`↯` 表示有效速度，`*` 表示沿用了此前活动的速度。警告可能缩成 `!`。

### 主会话与所有子代理汇成一个总计

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/rollups.zh-CN.dark.svg">
  <img alt="主会话、子代理、后台 pi -p 任务和 AGY Swarm 的费用条首尾相接，合计 $0.183；Swarm 的用量在订阅内" src="./assets/rollups.zh-CN.light.svg" width="840">
</picture>

- **查看子代理费用：** 没有订阅用量时，页脚以 `$主会话 (+$子运行)` 显示主会话与子代理额外产生的费用。有订阅用量时，页脚改按计费方式汇总两者。运行 `/metrics details` 可以分开查看。Agents 页签列出子代理、从 shell 启动的 `pi -p`、Pi Antigravity Swarm 的各个代理，以及 Translator 的翻译。若多份报告可能重复计费，页脚会显示 `overlap?`，总额不再加上有疑问的部分。
- **看清由谁付费：** 通过订阅使用的模型，页脚在模型名后标出 `(sub)`。使用 Radius 时以最近一次回答为准：会员额度标 `(sub)`，按量付费标 `(payg)`。
- **读懂 `COST $0.147 · PLAN ≈$0.036`：** 按量计费的部分是 $0.147。订阅内的用量按 API 价格折合约 $0.036，不另收费。仪表盘的 **Usage value** 是两者之和（$0.183）。**Agents** 页中，金额旁的 `on plan` 表示这笔用量全部在订阅内。服务商明确报告的费用优先，即使为零也一样。
- **查看上下文与配额：** Overview 显示剩余上下文，打开 Context 可查看各项占用和距离压缩还剩多少空间。回复尚未提供计数时，估算值带有 `≈` 标记。页脚显示当前模型可用的配额读数，例如 Pi Antigravity 的 5 小时与每周额度。
- **无界面运行也能看摘要：** 开启 `summary.print`（或单次传入 `--metrics-summary`）即可在 `pi -p` / JSON 运行结束时向 `stderr` 输出简短统计，不污染 `stdout`；传入 `--metrics-no-footer` 可单次隐藏页脚。

## 命令与设置

### 命令

输入 `/metrics` 时可以补全子命令、窗格和页脚的操作以及设置项。默认快捷键：`⌃⇧M`（`Alt+M`）折叠页脚，`⌃⇧B`（`Alt+Shift+M`）开关仪表盘。

| 命令 | 说明 |
| --- | --- |
| `/metrics`、`/metrics summary` | 显示当前分支的请求耗时和缓存统计，以及所有分支的 token 与费用总计。 |
| `/metrics details` | 查看页脚完整数据、代理用量、配额读数和扩展状态，包括页脚空间不足时省略的项目。 |
| `/metrics pane [open\|close\|toggle\|focus\|ratio <20-70>\|side <right\|left\|below>]` | 打开、关闭或调整六个页签的实时仪表盘（Rex 窗格或浮层）。 |
| `/metrics footer on\|off\|collapse\|expand\|toggle` | 显示、隐藏或折叠指标页脚。 |
| `/metrics accounts` | 说明同一服务商的多个账号在哪里设置：在 [Pi Models](https://github.com/Orbit-Labs-AI/Orbit-in-Pi/blob/main/Pi/pi-models/README.zh-CN.md) 里。 |
| `/metrics settings` | 在交互式终端中打开设置面板，其他模式下列出各项当前值。 |
| `/metrics set <key> <value>`、`/metrics reset <key>\|all` | 修改单项设置或恢复默认值。 |
| `/metrics update`、`/metrics uninstall`、`/metrics help` | 更新所安装的包、卸载或停用 Pi Metrics 并清理其数据，或列出全部子命令。 |

### 设置

Pi Metrics 将非默认设置保存到 `~/.pi/agent/pi-metrics/config.json`。改动快捷键后请运行 `/reload`。`pane.side` 在下次打开窗格时生效，`pane.ratio` 还会调整已打开的 Rex 窗格。

| 键 | 可选值 | 默认值 | 效果 |
| --- | --- | --- | --- |
| `footer.enabled` | `on`、`off` | `on` | 显示实时指标页脚（`--metrics-no-footer` 可单次关闭）。 |
| `footer.collapsed` | `on`、`off` | `off` | 启动时先显示单行折叠页脚，随时按 `keys.footer` 展开。 |
| `thinking.indicator` | `on`、`off` | `on` | 模型思考时显示律动图标与轮换提示词。 |
| `thinking.words` | 逗号分隔词表或 `none` | `none` | 自定义思考提示词；`none` 使用内置阶段词表。 |
| `pane.side` | `right`、`left`、`below` | `right` | 在 Rex 中打开仪表盘窗格的位置。 |
| `pane.ratio` | `20`–`70` | `42` | Rex 仪表盘窗格占 Pi 可用空间的百分比。 |
| `keys.footer` | 快捷键或 `none` | `⌃⇧M · Alt+M` | 折叠或展开页脚。 |
| `keys.dashboard` | 快捷键或 `none` | `⌃⇧B · Alt+Shift+M` | 打开或关闭仪表盘。 |
| `recording.samples` | `on`、`off` | `off` | 每 250 ms 在会话中保存一次输出速率采样（连续输出每分钟约 25–35 KB）。 |
| `summary.print` | `on`、`off` | `off` | `-p` / JSON 运行结束时向 `stderr` 打印摘要（`--metrics-summary` 单次生效）。 |
| `update.check` | `on`、`off` | `off` | 启动时每天最多检查一次 npm 新版本。用 Orbit in Pi 整合包时，检查的是整合包的新版本。 |

## 工作原理

Pi Metrics 从会话记录中读取已完成的轮次，不改动 Pi 发给模型的消息，因此 Pi 仍能在空闲时为提示缓存续热。仪表盘直接在 Pi 中显示；在 Rex 中，则通过本机的 Unix 套接字接收有变化的部分。

为避免把服务商集中发出的首批内容当作解码速度，Metrics 会略过输出开始后的前 100 毫秒，再按文本长度估算剩余的 token 数：一个中文、日文或韩文字符算一个 token，其他字符每四个算一个。略过首批内容后，至少还要有 500 毫秒才能测速。服务商自己报告的流式输出时长无需这项调整。没有注明文本何时到达的报告，至少要有两秒的流式输出。

扩展可通过 `src/agent-bridge.ts` 上报子代理请求。事件格式以及如何将子代理用量关联到工具调用，见[扩展契约](https://github.com/Orbit-Labs-AI/Orbit-in-Pi/blob/main/Pi/pi-metrics/docs/contracts.md)。

## 文件、网络与隐私

| 路径 | 内容 | 保留期限 |
| --- | --- | --- |
| `~/.pi/agent/pi-metrics/rex/*.json` | 仪表盘窗格 ID | 直到 Pi 确认窗格已关闭或闲置 30 天 |
| `~/.pi/agent/pi-metrics/config.json` | 改过的设置 | 直到 `reset` 或卸载 |
| `~/.pi/agent/pi-metrics/state.json` | 已安装版本与更新检查时间戳 | 直到卸载 |
| `~/.pi/agent/pi-metrics/children/` | 从 shell 启动的 Pi 运行在本机写入的报告 | 后续子运行会清理两周未改动的目录；卸载时删除其余记录。 |
| 会话 `.jsonl` 自定义条目 | 请求和脚本的计时、子代理用量及配额读数 | 随会话保留，卸载插件后仍在。 |

- **网络：** 仅 `/metrics update` 与 `update.check` 访问 npm registry；全部指标统计与仪表盘通信均在本机完成。
- **隐私：** Inspector 在本机读取消息和工具输出。Metrics 保存标识符、计时和计数，不保存对话正文。子运行报告可能包含其会话文件路径。

每轮回复写入一条计时记录（`orbit.pi-metrics.v3`），其中包含该轮运行的 codemode 脚本。每次活动写入一条汇总记录（`orbit.pi-metrics.activity.v3`）。模型、用量和子代理明细直接从原始回复和工具结果读取。即使 Pi 意外退出，此前已记录的轮次仍计入统计，缺少汇总记录的活动显示为已中断。

其他条目包括 `orbit.pi-metrics.trace.v2`（HTTP 错误、压缩用时和可选采样）、`orbit.pi-metrics.child.v1`（嵌套调用的工具结果）、`orbit.pi-metrics.linked.v1`（从 shell 启动的子运行）、`orbit.pi-metrics.agent.v1` 和 `orbit.pi-metrics.agent.v2`（代理报告），以及 `orbit.pi-metrics.quota.v1`（配额读数）。对于早期版本留下的会话，Metrics 还会读取 `orbit.pi-metrics.v1`、`orbit.pi-metrics.v2`、`orbit.pi-metrics.run.v2` 和 `orbit.pi-metrics.delegation.v1`，不会改写它们。

## 限制

- **价格缺失：** 没有服务商报价或适用的目录单价时，仍会显示 token 和耗时。费用显示为 `$0` 不代表请求一定免费。
- **没有速度的回复：** 回复太短，或服务商把思考内容攒到最后才发出时，会显示横线，不会给出猜测的数字。

## 卸载

在 Pi 空闲时运行 `/metrics uninstall`。它会先列出要删除的内容，请你确认，然后关闭仪表盘，移除插件和 `~/.pi/agent/pi-metrics/`，再重载 Pi。如果用的是 Orbit in Pi 整合包，只停用 Pi Metrics。如果还单独装了一份 Pi Metrics，只移除正在使用的那份，数据留给另一份。

也可以手动运行 `pi remove npm:@orbit-labs-ai/pi-metrics`，再删除 `~/.pi/agent/pi-metrics/`。

基于 [MIT](./LICENSE) 协议开源。版权所有 © 2026 Orbit Labs。
