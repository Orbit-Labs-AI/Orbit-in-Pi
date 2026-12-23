# Pi Antigravity

[English](./README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-antigravity?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-antigravity)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-antigravity)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

在 Pi 中直接使用 Google Antigravity CLI（`agy`）模型，同时保留 Pi 自己的工具体系、实时插话、多个 Google 账号独立登录、额度追踪，以及 AGY 的 Swarm、Boost、Teamwork、Goal 等多代理工作流。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="使用模拟数据的 Pi 示例会话：/agy usage all 显示两个 Antigravity 账号的 5 小时与每周额度进度条" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-antigravity
```

## 安装

安装后在 Pi 中运行 `/reload`（或重启 Pi），通过 `/login` → **Sign in with an account** → **Antigravity (AGY) · add account** 登录第一个账号（`antigravity-1`），再用 `/model` 选择模型即可。

- **运行要求：** Node.js 22.19+（使用内置 `node:sqlite`）与最新版 Antigravity CLI（`agy`）。Rex（可选）用于侧边栏视图，`tmux`（可选）用于只读看板与任务视图。
- 用 npm 安装后，可运行 `/agy update` 升级插件并重载 Pi，账号和设置不变。自动检查 npm 新版本（`update.check`）默认关闭。用整合包 Orbit in Pi 安装时，更新会更新整个整合包，卸载只停用这一个插件。
- 即使还没添加账号，插件加载时也可能运行 `agy models` 刷新模型列表；用 `PI_OFFLINE=1 pi` 离线启动 Pi 可跳过这次检查。
- 默认情况下，即使关闭了 npm 更新检查，Pi 在交互模式下也会每天最多运行一次 `agy update`，不经确认直接更新命令行工具；运行 `/agy set agy.update off` 可关闭自动更新。
- 默认情况下，Pi 在交互模式下会运行 `agy usage`，为 Pi Metrics 跟踪各账号的额度；运行 `/agy set quota.track off` 可关闭自动查询。

## 功能

### 日常用 Pi 工具，需要时调用 AGY 多代理编排

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/processes.zh-CN.dark.svg">
  <img alt="日常对话由一个只带 Pi 工具的 agy 进程处理，/agy swarm 和 /agy boost 交给另一个带 AGY 自己工具的进程，并在 Rex 里显示看板" src="./assets/processes.zh-CN.light.svg" width="840">
</picture>

- **日常轮次保持 Pi 工具体系：** AGY 通过 Pi 的 `codemode`（以及 `artifact` 等脚本无法直接调用的工具）访问文件与终端，权限和工具行为都与 Pi 保持一致。
- **按需使用 AGY 工作流：** 运行 `/agy swarm`、`/agy boost`、`/agy teamwork`、`/agy goal`、`/agy grill-me`、`/agy browser`、`/agy learn`、`/agy schedule` 或 `/agy plan`。默认情况下，Swarm 运行时的消息会发给协调器，结束后日常对话重新使用 Pi 的工具。
- **运行中随时插话或旁路提问：** 输出过程中直接发消息即可引导方向（`concurrent` 追加，`interrupt` 中断重来），按 `Esc` 立刻停止；用 `/agy btw <问题>` 在分叉里提个旁路问题，不会污染主对话。
- **查看长结果：** 工具结果为纯文本时，最多直接发送 48 kB；带图片时，最多直接发送 10 kB 文本。超限时，插件把全文保存在本机，并发送开头、结尾和文件路径。交接时若需缩短对话历史，插件也会在本机保存全文。
- **在 Pi 旁查看进展：** 在 Rex 中，有 `tmux` 时，Swarm 看板、`/agy tasks` 和 `/agy subagents` 的面板为只读。`/agy diff` 打开可交互的差异视图。`/agy artifact` 在面板中显示文本文件，其他文件则用外部应用打开。
- **在 Pi Metrics 中查看用量：** 插件从 AGY 本地数据库只读获取每步的 Token 数、缓存命中、耗时和子代理用量。步骤记录不全时，用 AGY 上报的本轮总数补足。额度来自 `agy usage`，无需额外调用模型。

### 使用多个 Google 账号

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/accounts.zh-CN.dark.svg">
  <img alt="两个 Antigravity 账号 antigravity-1 和 antigravity-2，各有自己的登录、对话和额度进度条；用 /model 切换，两者都链接到 ~/.gemini 里的规则与技能" src="./assets/accounts.zh-CN.light.svg" width="840">
</picture>

- **按需添加任意数量账号：** 每次运行 `/login` → **Antigravity (AGY) · add account** 都会在 `~/.pi/agent/pi-antigravity/accounts/<id>/` 创建独立主目录，不会更改你单独使用 `agy` 时保存在 `~/.gemini` 下的 Google 登录信息。
- **对话中途随时切换账号：** 从 `antigravity-1/gemini-4-neon` 切到 `antigravity-2/gemini-4-neon` 时会自动交接上下文，切回原账号也能接着原来的对话继续。
- **共用规则：** 文件存在且系统支持链接时，每个账号通过链接使用 `~/.gemini` 中的 `GEMINI.md`、`AGENTS.md` 和 `config/`，共用规则、技能、插件、MCP 服务器和钩子。各账号的 Google 登录信息和对话分开保存，但命令行工具可以共用你平时的设置。
- **不耗 token 并行查额度：** 运行 `/agy usage all` 一次查看所有账号的 5 小时和每周额度余量。
- **退出登录或移除账号：** `/agy accounts login <id>` 和 `/agy accounts logout <id>` 会告诉你在 `/login` 或 `/logout` 中应选哪一项。退出登录会删除托管账号在本机的 Google 登录信息，但保留对话。`/agy accounts remove <id>` 会另行询问是否删除账号目录；加上 `--purge` 表示同意删除，不再二次确认。自定义目录始终保留。

## 命令与设置

### 命令

默认只注册一个 `/agy` 命令，支持子命令、账号 ID、设置键和可选值补全。开启 `commands.native` 后，AGY 工作流命令以及 `/btw`、`/diff`、`/artifact`、`/usage` 也会同步注册为顶层命令。 要查看账号补全，请输入 `/agy accounts login` 后按空格。简写 `/agy login` 仍可使用。

| 命令 | 说明 |
| --- | --- |
| `/agy`、`/agy status` | 查看账号列表、ACP 进程、本地桥接、面板与核心设置状态。 |
| `/agy accounts [list\|add\|remove\|rename\|login\|logout]` | 管理 Antigravity 账号（`antigravity-1`、`antigravity-2` 等）。 |
| `/agy usage [all\|<account>]` | 查看 5 小时和每周额度进度条，不消耗 Token。 |
| `/agy swarm [<task>\|board\|web\|status\|close]` | 启动 AGY Swarm 并打开或控制其看板面板。 |
| `/agy boost <task>`、`/agy teamwork <task>`、`/agy goal <goal>` | 运行 AGY 多代理编排工作流。 |
| `/agy grill-me [topic]`、`/agy browser <task>`、`/agy learn [topic]`、`/agy schedule <spec>`、`/agy plan [task]` | 运行对应的 AGY 工作流。 |
| `/agy btw <question>` | 在分叉中提出旁路问题，问答不进入主对话。 |
| `/agy orchestrator [<preset>\|planner <model>\|executor <model>]` | 切换 Orchestrator 预设或指定规划/执行模型。 |
| `/agy models`、`/agy context [<conversation>]`、`/agy credits` | 查看已发现模型、精确上下文占用或预付额度。 |
| `/agy diff`、`/agy tasks`、`/agy subagents`、`/agy artifact [<path>]` | 在 Pi 旁打开 AGY 差异视图、任务、子代理或 artifact 文件。 |
| `/agy metrics`、`/agy panes [close]` | 打开 AGY 指标页面，或查看并关闭已跟踪的面板。 |
| `/agy compact [--dry-run\|--yes\|--undo]`、`/agy conversations [list\|clean\|compact]` | 压缩当前会话，或管理磁盘上保存的 AGY 会话。 |
| `/agy unbind [all]` | 解除当前会话（或全部会话）与 AGY 会话的绑定。 |
| `/agy mcp`、`/agy plugins`、`/agy hooks`、`/agy permissions`、`/agy skills`、`/agy agents`、`/agy changelog`、`/agy commands` | 查看 AGY 自身配置，不消耗 Token。 |
| `/agy remote-control [status\|start\|stop]` | 管理 AGY 远程控制守护进程。 |
| `/agy settings` | 在 Pi 设置列表中打开全部选项。 |
| `/agy set <key> <value>`、`/agy reset <key>\|all` | 修改单项设置或恢复默认值。 |
| `/agy update`、`/agy uninstall`、`/agy help` | 原地升级、卸载插件并清理数据，或列出全部子命令。 |

### 设置

Pi 把改过的设置与账号列表保存在 `~/.pi/agent/pi-antigravity/config.json`。`/agy reset all` 只重置设置，不移除账号。支持环境变量的选项可通过 `PI_ANTIGRAVITY_*` 临时覆盖文件值，部分选项也兼容旧名 `ORBIT_AGY_*`。`AGY_BIN` 优先于 `agy.binary`。 下表列出未连接终端时的默认值；连接终端时，只有 `acp.turnTimeoutMin` 的默认值不同。

| 键 | 可选值 | 默认值 | 效果 |
| --- | --- | --- | --- |
| `acp.profile` | `auto`、`strict`、`orchestration` | `auto` | 选择普通消息使用的模式。`auto` 在没有运行中的 Swarm 时使用 Pi 的工具。AGY 工作流命令始终使用 `orchestration`。 |
| `acp.mode` | `default`、`accept-edits`、`auto`、`plan` | `accept-edits` | 下一轮使用的 AGY 权限模式。 |
| `acp.sessionTimeoutMs` | `1000`–`300000` | `20000` | 单次 ACP 会话请求的超时时间（毫秒）。 |
| `acp.turnTimeoutMin` | `0`–`1440` | `20` | 非终端环境下的单轮时限，单位为分钟。在终端中默认为 `0`（不限时）。显式设置 `0` 可在两种环境下都取消时限。 |
| `acp.inactivityTimeoutMin` | `0`–`1440` | `5` | 连续无事件达到该分钟数后中止本轮；`0` 表示关闭。 |
| `acp.strictFallback` | `on`、`off` | `off` | `strict` 进程起不来时，改用 AGY 自己的提示词和工具继续。 |
| `model.default` | 模型标识 | `gemini-4-neon` | 未选中 `antigravity-*` 模型时运行 AGY 命令的回退模型。 |
| `tools.codemodeOnly` | `on`、`off` | `on` | `strict` 模式下只提供 `codemode` 和仅限模型调用的工具。关闭后，AGY 可直接调用 Pi 当前启用的所有工具。 |
| `steer.mode` | `concurrent`、`interrupt` | `concurrent` | 运行中发消息时追加到当前轮次，还是取消后重跑。 |
| `rex.swarmPane` | `on`、`off` | `on` | 启动 Swarm 时自动在 Rex 侧栏打开看板。 |
| `commands.native` | `on`、`off` | `off` | 将 AGY 工作流命令及 `/btw`、`/diff`、`/artifact`、`/usage` 注册为顶层命令；`/reload` 后生效。 |
| `agy.binary` | 绝对路径或 `none` | `none` | 未指定路径时先查找 `~/.local/bin/agy`，再搜索 `PATH`。`AGY_BIN` 优先。 |
| `agy.update` | `on`、`off` | `on` | TUI 启动时每天最多运行一次 `agy update`，空闲进程自动切到新版。 |
| `quota.track` | `on`、`off` | `on` | 交互模式下，通过 `agy usage` 为 Pi Metrics 刷新额度，每个账号每分钟最多一次。 |
| `update.check` | `on`、`off` | `off` | 交互模式启动时检查 npm 新版本，每天最多一次。 |

## 工作原理

Pi 为每个账号分别复用 `agy acp` 进程。`strict` 使用 Pi 的提示词和工具，不同的工具组合可能需要不同的进程。`orchestration` 在独立进程中使用 AGY 自带的工具。调用 Pi 工具时，请求会通过监听 `127.0.0.1` 的本地 MCP 服务，用随机令牌验证，并遵循 Pi 的权限规则。

为复用提示词缓存，`strict` 对话通常会在多轮交互和重启后沿用最初的系统提示词。改动随下一条消息发送；改动超过 50 kB 时，Pi 改用新的系统提示词。

交互模式下，AGY 请求授权时，Pi 会展示完整命令，并转义不可见字符和方向控制字符。长请求可选 **Read on** 翻页。对于文件修改，修改前后各显示最多 200 行，并标明省略的行数。

## 文件、网络与隐私

| 路径 | 内容 | 保留期限 |
| --- | --- | --- |
| `~/.pi/agent/pi-antigravity/config.json` | 设置与账号列表 | 重置只清除设置，卸载才移除文件 |
| `~/.pi/agent/pi-antigravity/sessions.json` | Pi 会话与 AGY 对话的绑定关系 | `/agy unbind`、卸载，或连续 30 天未更新后清理 |
| `~/.pi/agent/pi-antigravity/accounts/<id>/` | 托管账号主目录，含 Google 登录信息、历史记录和共享链接 | 默认保留，移除账号或卸载时经你确认才删除 |
| `~/.pi/agent/pi-antigravity/acp-homes/` | `strict` 进程的临时主目录 | 进程结束时删除；意外退出后的残留目录在后续启动时清理 |
| `~/.pi/agent/pi-antigravity/logs/` | `agy` 自身的 ACP 进程日志（超 2 MB 轮转） | 随账号移除或卸载清理 |
| `~/.pi/agent/pi-antigravity/spill/` | 超长请求、工具结果或对话历史的全文 | 桥接服务启动或关闭时清理超过一天的文件 |
| `~/.pi/agent/pi-antigravity/pending-usage/` | 非活动 Pi 会话待接收的用量记录 | 送达后删除，或满 14 天后清理 |
| `~/.pi/agent/pi-antigravity/adding-accounts.json` | 正在登录的账号预留的 ID | 登录流程结束后释放 ID |
| `~/.pi/agent/pi-antigravity/models-cache.json`、`~/.pi/agent/pi-antigravity/state.json`、`~/.pi/agent/pi-antigravity/agy-update.json` | 模型缓存与更新记录 | 直到卸载 |

- **网络：** `agy` 会向 Google 发送请求。若尚未添加账号，`agy models` 可能会使用你在 Pi 之外登录 `agy` 的账号。`quota.track` 调用 `agy usage`，`agy.update` 调用 `agy update`。仅 `/agy update` 与 `update.check` 访问 npm registry。
- **共用设置：** 无论切换到哪个账号，AGY 调用的命令行工具都可以使用你平时的 Git、GitHub、npm、Docker、Rust、Go、GPG、Kubernetes 和 AWS 设置及凭据。
- **提示词调整：** 为避免 Google 返回 HTTP 429，插件将 Pi 提示词里的 “inside pi, a coding agent harness” 改为 “inside the pi coding agent harness”，并略去以 `- When asked about: extensions (docs/` 开头的一行。引用相同文字的工具说明也会做这些调整。
- **本地安全：** MCP 桥接仅监听 `127.0.0.1` 并校验随机令牌，AGY SQLite 数据库均以只读方式打开。`logs/` 下的进程日志由 `agy` 自行写入，插件不会改写其内容。

## 限制

- **需要最新版 `agy`：** 不支持按会话传入 Pi 提示词的旧版 `agy` 会被拒绝，需先运行 `agy update`。
- **授权请求：** 在 `pi -p`、JSON 或 RPC 模式下，`accept-edits` 和 `auto` 只批准 AGY 的读取、编辑、搜索和思考请求，`default` 和 `plan` 则全部拒绝。此规则只适用于 AGY 发给 Pi 的授权请求；AGY 的 `always-proceed` 设置会关闭授权提示。Pi 工具仍遵循自身规则。
- **历史图片交接上限：** 切换模型或压缩后将历史交给新 AGY 会话时，最多附带最近的 10 张图片（总计 10 MB），更早的图片以文字说明代替。

## 卸载

在 Pi 中运行 `/agy uninstall`。插件会停止相关进程、关闭面板、移除包注册，清理插件设置、模型引用和 Pi 登录记录，然后重载 Pi。删除列出的账号目录前会单独询问；选择 **No** 即可保留其中的 Google 登录信息和对话。自定义目录和独立的 `~/.gemini` 安装不受影响，AGY 自己的 Orchestrator 设置也会保留。

在终端运行 `pi remove npm:@orbit-labs-ai/pi-antigravity` 只移除包，不清理数据。只有在确定要丢弃所有托管账号的登录信息和对话时，才手动删除 `~/.pi/agent/pi-antigravity/`。

基于 [MIT](./LICENSE) 协议开源。版权所有 © 2026 Orbit Labs。
