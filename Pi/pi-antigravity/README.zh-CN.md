# Pi Antigravity

[English](./README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-antigravity?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-antigravity)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-antigravity)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

在 Pi 中直接使用 Google Antigravity CLI（`agy`）模型，同时保留 Pi 自己的工具体系、实时插话、多个 Google 账号独立登录、额度追踪，以及 AGY 的 Swarm、Boost、Teamwork、Goal 等多代理工作流。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="使用模拟数据的 Pi 示例会话：账号 antigravity-1 的 gemini-4-neon 回答了一个问题，/agy usage all 显示两个 Antigravity 账号的 5 小时与每周额度进度条" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-antigravity
```

## 安装

安装后在 Pi 中运行 `/reload`（或重启 Pi），通过 `/login` → **Sign in with an account** → **Antigravity (AGY) · add account** 登录第一个账号（`antigravity-1`），再用 `/model` 选择模型即可。

- **运行要求：** Node.js 22.19+（使用内置的 `node:sqlite`）和最新版 Antigravity CLI（`agy`）。Rex 和 `tmux` 不是必需的：前者用来在 Pi 旁边开窗格，后者让看板、任务和代理的窗格只读。
- **更新：** `/agy update` 会安装最新版本并重载 Pi，账号和设置保持不变。如果 Pi Antigravity 是随 Orbit in Pi 安装的，更新的是整个整合包。更新说明较长时，除了摘要，还可以点 **All notes** 或按 `v` 阅读全文，再决定是否更新。其他已打开的 Pi 窗口仍用旧版本，请在那里运行 `/reload`。
- **会自动运行的命令：** 加载插件时，Pi 可能运行 `agy models` 获取模型列表，还没添加账号时也一样；用 `PI_OFFLINE=1 pi` 启动可以跳过。交互模式下，Pi 每天最多运行一次 `agy update`，不另行询问（用 `/agy set agy.update off` 关闭），还会运行 `agy usage`，为 Pi Metrics 跟踪各账号的额度（用 `/agy set quota.track off` 关闭）。

## 功能

### 日常用 Pi 工具，需要时调用 AGY 多代理编排

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/processes.zh-CN.dark.svg">
  <img alt="日常对话由一个只带 Pi 工具的 agy 进程处理，/agy swarm 和 /agy boost 交给另一个带 AGY 自己工具的进程，并在 Rex 里显示看板" src="./assets/processes.zh-CN.light.svg" width="840">
</picture>

- **日常轮次保持 Pi 工具体系：** AGY 通过 Pi 的 `codemode`（以及 `artifact` 等脚本无法直接调用的工具）访问文件与终端，权限和工具行为都与 Pi 保持一致。
- **按需使用 AGY 工作流：** 运行 `/agy swarm`、`/agy boost`、`/agy teamwork`、`/agy goal`、`/agy grill-me`、`/agy browser`、`/agy learn`、`/agy schedule` 或 `/agy plan`。AGY 在当前文件夹中提供的其他命令，例如你自己的技能和插件带来的技能，都可以用 `/agy run <command>` 启动，名称会自动补全。默认情况下，Swarm 运行时的消息会发给协调器；工作流向你提问时，无论你是选择答案还是自己输入，回答都会发给提问的工作流。此后日常对话重新使用 Pi 的工具。
- **让命令排队：** Pi 空闲后依次运行排队的命令，每条都使用排队时提示的账号和模型。工作流若有问题，你可以在下一条命令开始前回答。按 `Esc` 会撤回正在等待的命令，并告诉你撤回了哪些。
- **随时插话，或问个题外问题：** 输出过程中直接发消息即可引导方向（`concurrent` 追加，`interrupt` 中断重来），按 `Esc` 立刻停止；用 `/agy btw <问题>` 可以在分叉里问一个题外问题，不影响主对话。
- **工具运行时切换模型：** 用 `/model` 或 `/thinking` 切换。AGY 会把已完成的工具结果交给新模型或按新的思考强度继续，不重复执行工具。
- **查看长结果：** 工具结果为纯文本时，最多直接发送 48 kB；带图片时，最多直接发送 10 kB 文本。超限时，插件把全文保存在本机，并发送开头、结尾和文件路径。交接时若需缩短对话历史，插件也会在本机保存全文。
- **Rex 重启后：** 在原窗格恢复同一个 Pi 会话，之前打开的 Swarm 看板就会回到原位，仍用原来的账号和对话。代理不会因此重新启动。你已开始使用的 shell 会原样保留。
- **在 Pi 旁查看进展：** 在 Rex 的窗格里回答 AGY 的初始设置问题，每个账号一次。AGY 还可能问你是否信任当前文件夹。Pi 最多等你五分钟，AGY 就绪后会自动打开所选视图。装了 `tmux` 时，Swarm 看板、`/agy tasks` 和 `/agy subagents` 打开后为只读，`/agy diff` 仍可操作。`/agy artifact` 在窗格中显示文本文件，其他文件用外部应用打开。
- **在 Pi Metrics 中查看用量：** 插件从 AGY 本地数据库只读获取每步的 token 数、缓存命中、耗时和子代理用量。步骤记录不全时，用 AGY 上报的本轮总数补足。额度来自 `agy usage`，无需额外调用模型。AGY 给出额度重置时间时，Pi 停止重试；临时限流仍按 Pi 的设置重试。API 等价费用按 Pi 中对应的 Google 或 Anthropic 对话模型价格估算，AGY 有生效日期的特殊费率除外。估算值不代表实际账单。

### 看清每条消息来自哪个代理

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/swarm.dark.png">
  <img alt="使用模拟数据的 Pi 示例会话：Swarm 协调器与各个子代理之间的消息，每条都标明发送者、接收者、角色、模型和任务；输入框上方显示每个代理正在做什么" src="./assets/swarm.light.png" width="840">
</picture>

Swarm 的对话读起来像群聊，AGY 自己启动的子代理也一样。即使协调器先让子代理退出，再写总结，写完后对话末尾的卡片、`/agy activity` 和 `/agy swarm status` 也都把协调器计为已完成。只有工作中途被打断的代理才标为 `stopped`。

- **每条消息都写明谁对谁说：** `coordinator → parser`、`parser → coordinator`、`you → coordinator`，或 AGY 本身，并注明代理的角色、模型和任务。长消息先显示开头，点一下即可展开；按 Pi 展开工具输出的快捷键（`Ctrl+O`）会展开全部消息。代理发言之前做了什么，合并成一行，例如 `12 calls: read_file ×9, edit_file ×2, grep`，用同样的方式展开。重新打开会话后，对话与当时看到的一致。
- **输入框上方显示此刻的进展：** 谁在工作、等待、需要授权、已完成或已失败，各自正在做什么，以及最新一条消息。点一下代理或消息可以查看更多。
- **`/agy activity` 里有全部内容：** 所有代理、每个代理说过和做过的事，以及每条消息、每次调用的参数和结果全文。按 `Enter` 或点一下打开，按 `Esc` 返回，直接输入文字即可搜索，按 `m` 只看消息。停在最新一条时，列表会自动跟随。`/agy activity @parser` 直接打开一个代理，`/agy activity #12` 直接打开一条消息。输入框下方那一行里，Swarm 也有一个入口，与后台任务和 artifact 并列。
- **正在工作的 Swarm 不会被中止：** 即使协调器没有输出，子代理的步骤和消息也算活动。所有代理都没有新动静时，Pi 会在 `acp.inactivityTimeoutMin` 过半时先提醒你，时间到了才结束本轮。

这些内容只给你看。Pi 把它们存进会话，但不会发给任何模型。

### 回答问题与审核授权请求

交互模式下，Pi 依次显示请求，注明账号和对话，能查到子代理名称时也会显示。等待答复的时间不计入空闲超时。若设置了整轮时限，该时限仍然有效。停止本轮、关闭会话或 AGY 进程退出时，对应的请求一起撤销。对话框可能在你打字时弹出：在按键和点击停顿半秒之前，它只响应 **Esc**。

- **问题。** 用数字键、方向键或点按选择字段。可以保留默认值、单选、多选，或在表单允许时自由填写。填完必填项后，选 **Review** 核对答案，再选 **Edit** 修改或 **Submit** 提交。Pi 会把答案直接交回提问的对话。选 **Decline** 拒绝填写，按 **Esc** 关闭表单。请勿填写敏感凭据。Pi 不会打开表单中的登录链接。如果 AGY 在聊天里提问，答案会作为下一条消息发送。
- **授权。** 可以查看 AGY 执行钩子后发来的命令、路径、文件修改和其他参数。不可见字符和方向控制字符会被转义。按 **Enter** 继续阅读，翻到末尾后才能批准。按选项旁的数字键或直接点按即可选择。Pi 只显示 AGY 提供的授权范围。按 **Esc** 拒绝本次请求，不会保存规则。在 `accept-edits` 和 `auto` 模式下，`autoReview` 一行显示 AGY 发来的询问原因和相关说明。`default_fallback` 表示没有命中任何规则、保护机制或钩子。Pi 自己的工具在这里不需要授权。

### 使用多个 Google 账号

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/accounts.zh-CN.dark.svg">
  <img alt="两个 Antigravity 账号 antigravity-1 和 antigravity-2，各有自己的登录、对话和额度进度条；用 /model 切换，两者都链接到 ~/.gemini 里的规则与技能" src="./assets/accounts.zh-CN.light.svg" width="840">
</picture>

- **按需添加任意数量账号：** 每次运行 `/login` → **Antigravity (AGY) · add account** 都会在 `~/.pi/agent/pi-antigravity/accounts/<id>/` 创建独立主目录，不会更改你单独使用 `agy` 时保存在 `~/.gemini` 下的 Google 登录信息。
- **对话中途随时切换账号：** 从 `antigravity-1/gemini-4-neon` 切到 `antigravity-2/gemini-4-neon` 时会自动交接上下文，切回原账号也能接着原来的对话继续。
- **共用规则：** 文件存在且系统支持链接时，每个账号通过链接使用 `~/.gemini` 中的 `GEMINI.md`、`AGENTS.md` 和 `config/`，共用规则、技能、插件、MCP 服务器和钩子。各账号的 Google 登录信息和对话分开保存，但命令行工具可以共用你平时的设置。
- **不耗 token 并行查额度：** 运行 `/agy usage all` 一次查看所有账号的 5 小时和每周额度余量。
- **退出登录或移除账号：** `/agy accounts login <id>` 和 `/agy accounts logout <id>` 会告诉你在 `/login` 或 `/logout` 中应选哪一项。退出登录会删除托管账号在本机的 Google 登录信息，但保留对话。`/agy accounts remove <id>` 会另行询问是否删除账号目录。屏幕较矮时，按 Enter 先翻页，读到末尾才能确认。加上 `--purge` 表示同意删除，不再二次确认。自定义目录始终保留。

## 命令与设置

### 命令

默认只有 `/agy` 一个斜杠命令，子命令、账号 ID、设置项和可选值都能补全。开启 `commands.native` 后，AGY 的工作流命令以及 `/btw`、`/diff`、`/artifact`、`/usage` 也可以直接输入。想补全账号，请输入 `/agy accounts login` 再按空格。在 Pi 的终端中，`/agy status` 等报告和 `/agy changelog` 等长文本会在适应任意宽度的面板中打开，可以一直滚动到末尾，按 `Esc` 关闭。`/config`、`/theme` 等 AGY 自己的界面在它的终端里：请在 shell 中运行 `agy`。

| 命令 | 说明 |
| --- | --- |
| `/agy`、`/agy status` | 查看账号、ACP 进程、本地桥接、窗格、主要设置和当前账号的对话数据库大小。用 `/agy conversations clean` 预览清理范围。 |
| `/agy accounts [list\|add\|remove\|rename\|login\|logout]` | 管理 Antigravity 账号（`antigravity-1`、`antigravity-2` 等）。 |
| `/agy usage [all\|<account>]` | 查看 5 小时和每周额度，不消耗 token。 |
| `/agy swarm [<task>\|board\|web\|status\|close]` | 启动 AGY Swarm，打开或控制它的看板窗格。 |
| `/agy activity [@<agent>\|#<message>]` | 查看 AGY 的代理说了什么、做了什么：全部、某一个，或某条消息的全文。 |
| `/agy boost <task>`、`/agy teamwork <task>`、`/agy goal <goal>` | 运行 AGY 多代理编排工作流。 |
| `/agy grill-me [topic]`、`/agy browser <task>`、`/agy learn [topic]`、`/agy schedule <spec>`、`/agy plan [task]` | 运行对应的 AGY 工作流。 |
| `/agy run <command> [<task>]`、`/agy commands` | 按原名运行命令，或从列表中选择。`/agy run usage` 和 `/agy run compact` 针对 AGY 的工作流对话。账号的额度用 `/agy usage` 查看。 |
| `/agy btw <question>` | 在分叉中问一个题外问题，主对话保持不变。 |
| `/agy orchestrator [<preset>\|planner <model>\|executor <model>]` | 切换 Orchestrator 预设或指定规划/执行模型。 |
| `/agy models`、`/agy context [<conversation>]`、`/agy credits` | 查看已发现模型、精确上下文占用或预付额度。 |
| `/agy diff`、`/agy tasks`、`/agy subagents`、`/agy artifact [<path>]` | 在 Pi 旁打开 AGY 差异视图、任务、子代理或 artifact 文件。 |
| `/agy metrics`、`/agy panes [close]` | 打开 AGY 的指标页面，或列出、关闭已打开的窗格。 |
| `/agy compact [--dry-run\|--yes\|--undo]`、`/agy conversations [list\|clean\|compact]` | 压缩当前会话，或管理磁盘上保存的 AGY 会话。 |
| `/agy unbind [all]` | 解除当前会话（或全部会话）与 AGY 会话的绑定。 |
| `/agy mcp`、`/agy plugins`、`/agy hooks`、`/agy permissions`、`/agy agents`、`/agy changelog` | 查看 AGY 自己的配置，不消耗 token。 |
| `/agy remote-control [status\|start\|stop]` | 管理 AGY 远程控制守护进程。 |
| `/agy settings` | 打开全部设置，可用键盘、鼠标或触屏查看和修改。 |
| `/agy set <key> <value>`、`/agy reset <key>\|all` | 修改单项设置或恢复默认值。 |
| `/agy update`、`/agy uninstall`、`/agy help` | 更新插件、卸载插件并清理数据，或列出全部子命令。 |

### 设置

Pi 把改过的设置与账号列表保存在 `~/.pi/agent/pi-antigravity/config.json`。`/agy reset all` 只重置设置，不移除账号。支持环境变量的选项可通过 `PI_ANTIGRAVITY_*` 临时覆盖文件值，部分选项也兼容旧名 `ORBIT_AGY_*`。`AGY_BIN` 优先于 `agy.binary`。下表列出未连接终端时的默认值；连接终端时，只有 `acp.turnTimeoutMin` 的默认值不同。

| 键 | 可选值 | 默认值 | 效果 |
| --- | --- | --- | --- |
| `acp.profile` | `auto`、`strict`、`orchestration` | `auto` | 选择普通消息使用的模式。`auto` 在没有运行中的 Swarm 时使用 Pi 的工具。AGY 工作流命令始终使用 `orchestration`。 |
| `acp.mode` | `default`、`accept-edits`、`auto`、`plan`、`always-proceed` | `accept-edits` | 下一轮使用的 AGY 权限模式；`always-proceed` 自动放行所有非计划模式的工具调用。 |
| `acp.sessionTimeoutMs` | `1000`–`300000` | `20000` | 单次 ACP 会话请求的超时时间（毫秒）。 |
| `acp.turnTimeoutMin` | `0`–`1440` | `20` | 非终端环境下的单轮时限，单位为分钟。在终端中默认为 `0`（不限时）。显式设置 `0` 可在两种环境下都取消时限。 |
| `acp.inactivityTimeoutMin` | `0`–`1440` | `5` | AGY 及其所有代理连续这么多分钟没有任何动静时中止本轮；`0` 表示关闭。 |
| `acp.strictFallback` | `on`、`off` | `off` | `strict` 进程起不来时，改用 AGY 自己的提示词和工具继续。 |
| `model.default` | 模型标识 | `gemini-4-neon` | 未选中 `antigravity-*` 模型时运行 AGY 命令的回退模型。 |
| `tools.codemodeOnly` | `on`、`off` | `on` | `strict` 模式下只提供 `codemode` 和仅限模型调用的工具。关闭后，AGY 可直接调用 Pi 当前启用的所有工具。 |
| `steer.mode` | `concurrent`、`interrupt` | `concurrent` | 运行中发消息时追加到当前轮次，还是取消后重跑。 |
| `rex.swarmPane` | `on`、`off` | `on` | 启动 Swarm 时自动在 Rex 窗格中打开看板。 |
| `commands.native` | `on`、`off` | `off` | 将 AGY 工作流命令及 `/btw`、`/diff`、`/artifact`、`/usage` 注册为顶层命令；`/reload` 后生效。 |
| `agy.binary` | 绝对路径或 `none` | `none` | 未指定路径时先查找 `~/.local/bin/agy`，再搜索 `PATH`。`AGY_BIN` 优先。 |
| `agy.update` | `on`、`off` | `on` | TUI 启动时每天最多运行一次 `agy update`，空闲进程自动切到新版。 |
| `quota.track` | `on`、`off` | `on` | 交互模式下，通过 `agy usage` 为 Pi Metrics 刷新额度，每个账号每分钟最多一次。 |
| `update.check` | `on`、`off` | `off` | 交互模式启动时检查 npm 新版本，每天最多一次。 |

## 工作原理

Pi 为每个账号分别复用 `agy acp` 进程。`strict` 使用 Pi 的提示词和工具，不同的工具组合可能需要不同的进程。`orchestration` 在独立进程中使用 AGY 自带的工具。调用 Pi 工具时，请求会通过监听 `127.0.0.1` 的本地 MCP 服务，用随机令牌验证，并遵循 Pi 的权限规则。

为复用提示词缓存，`strict` 对话通常会在多轮交互和重启后沿用最初的系统提示词。改动随下一条消息发送；改动超过 50 kB 时，Pi 改用新的系统提示词。工具运行期间的改动随最后一个工具结果发送，与你的插话分开标注。放不下时，Pi 会另发一条消息继续。

一轮对话卡住或取消后未收到确认时，Pi 会先检查 `agy` 是否仍有响应。进程无响应时，Pi 会替换它，下一轮接着原对话继续。空闲时不轮询。

## 文件、网络与隐私

| 路径 | 内容 | 保留期限 |
| --- | --- | --- |
| `~/.pi/agent/pi-antigravity/rex/*.json` | 看板窗格、账号和对话 ID | 直到 Pi 确认窗格已关闭或闲置 30 天 |
| `~/.pi/agent/pi-antigravity/config.json` | 设置与账号列表 | 重置只清除设置，卸载才移除文件 |
| `~/.pi/agent/pi-antigravity/sessions.json` | Pi 会话与 AGY 对话的绑定关系 | `/agy unbind`、卸载，或连续 30 天未更新后清理 |
| `~/.pi/agent/pi-antigravity/accounts/<id>/` | 托管账号主目录，含 Google 登录信息、历史记录和共享链接 | 默认保留，移除账号或卸载时经你确认才删除 |
| `~/.pi/agent/pi-antigravity/acp-homes/` | `strict` 进程的临时主目录 | 进程结束时删除；意外退出后的残留目录在后续启动时清理 |
| `~/.pi/agent/pi-antigravity/logs/` | `agy` 自身的 ACP 进程日志（超 2 MB 轮转） | 随账号移除或卸载清理 |
| `~/.pi/agent/pi-antigravity/spill/` | 超长请求、工具结果、对话历史或报告的全文 | 桥接服务启动或关闭时清理超过一天的文件 |
| `~/.pi/agent/pi-antigravity/pending-usage/` | 待接收的用量记录；恢复会话时核对会话和记录格式 | 送达后删除，或满 14 天后清理 |
| `~/.pi/agent/pi-antigravity/adding-accounts.json` | 正在登录的账号预留的 ID | 登录流程结束后释放 ID |
| `~/.pi/agent/pi-antigravity/models-cache.json`、`~/.pi/agent/pi-antigravity/state.json`、`~/.pi/agent/pi-antigravity/agy-update.json` | 模型缓存与更新记录 | 直到卸载 |

- **网络：** `agy` 会向 Google 发送请求。若尚未添加账号，`agy models` 可能会使用你在 Pi 之外登录 `agy` 的账号。`quota.track` 调用 `agy usage`，`agy.update` 调用 `agy update`。仅 `/agy update` 与 `update.check` 访问 npm registry。
- **共用设置：** 无论切换到哪个账号，AGY 调用的命令行工具都可以使用你平时的 Git、GitHub、npm、Docker、Rust、Go、GPG、Kubernetes 和 AWS 设置及凭据。
- **提示词调整：** 为避免 Google 返回 HTTP 429，插件将 Pi 提示词里的 “inside pi, a coding agent harness” 改为 “inside the pi coding agent harness”，并略去以 `- When asked about: extensions (docs/` 开头的一行。引用相同文字的工具说明也会做这些调整。
- **本地安全：** MCP 桥接仅监听 `127.0.0.1` 并校验随机令牌，AGY SQLite 数据库均以只读方式打开。`logs/` 下的进程日志由 `agy` 自行写入，插件不会改写其内容。

## 限制

- **需要最新版 `agy`：** 不支持按会话传入 Pi 提示词的旧版 `agy` 会被拒绝，需先运行 `agy update`。
- **AGY 未提供的命令：** 并非每个账号都有全部命令，例如 `/agy teamwork`。如果命令不在 AGY 为该对话提供的列表中，Pi 会显示列表，不发送命令。如果 AGY 两秒内没有给出列表，命令会照常发出。正在运行的 AGY 可能不会发现你新添加的技能或插件，这时请重启 Pi。
- **授权请求：** 在 `pi -p`、JSON 或 RPC 模式下，Pi 按当前对话的权限模式处理请求。`accept-edits` 和 `auto` 只批准 AGY 自带工具的读取、编辑、搜索和思考请求；如果某条规则、保护机制或钩子要求确认该操作，Pi 也会拒绝。`default` 和 `plan` 则全部拒绝。`always-proceed` 会以 `--dangerously-skip-permissions` 启动编排进程，并在交互、无终端及后台 Swarm 子代理场景下自动放行所有非计划模式的工具授权请求。其他模式下调用外部 MCP 服务器的请求一律拒绝。Pi 不会自动批准需要记住决定的请求。此规则只适用于 AGY 发给 Pi 的授权请求；AGY 的 `always-proceed` 设置会关闭授权提示。Pi 自己的工具在所有模式下都会放行，并遵循自身规则。只有交互模式启用表单。表单支持平铺字段，不支持嵌套对象、跳转到网址的流程或自定义校验模式。
- **Swarm 随 AGY 进程结束：** 退出 Pi 时，它的代理也会停止，对话中会注明谁还没做完。Pi 把聊天卡片保存在会话里，特别长的消息只保存开头和结尾。只要 AGY 还保留着看板，就能用 `/agy activity #12` 阅读第 12 条消息的全文。删除对应的 AGY 对话后，子代理的工具调用结果也无法再查看。
- **离开会话后的 Swarm：** 你看不到它的子代理在那里提出的请求，因此 Pi 会拒绝这些授权和问题（除非将 `acp.mode` 设为 `always-proceed`，此时会自动放行非计划模式的权限请求，表单提问仍会取消）。可能需要你授权时，请留在它的会话里。
- **历史图片交接上限：** 切换模型或压缩后将历史交给新 AGY 会话时，最多附带最近的 10 张图片（总计 10 MB），更早的图片以文字说明代替。

## 卸载

在 Pi 空闲时运行 `/agy uninstall`。它会先列出要删除的内容，请你确认，然后停止相关进程，关闭窗格，移除插件及其设置、模型引用和 Pi 登录记录，再重载 Pi。如果用的是 Orbit in Pi 整合包，只停用 Pi Antigravity。如果还单独装了一份 Pi Antigravity，只移除正在使用的那份，数据留给另一份。

删除账号目录前会单独询问：选 **No** 可以保留其中的 Google 登录信息和对话。自定义目录和你自己的 `~/.gemini` 不受影响，AGY 的 Orchestrator 设置也会保留。

也可以手动运行 `pi remove npm:@orbit-labs-ai/pi-antigravity` 移除插件。只有在确定不再需要所有托管账号的登录信息和对话时，才删除 `~/.pi/agent/pi-antigravity/`。

基于 [MIT](./LICENSE) 协议开源。版权所有 © 2026 Orbit Labs。
