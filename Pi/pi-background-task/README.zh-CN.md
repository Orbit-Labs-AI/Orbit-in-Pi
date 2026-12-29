# Pi Background Task

[English](./README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-background-task?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-background-task)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-background-task)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

让 Pi 在独立的 `tmux` 终端里跑构建、测试、开发服务和训练任务：任务在后台运行，Pi 继续做手头的工作，结束时自动收到通知。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="使用模拟数据的 Pi 示例会话：一条通知说明 unit-tests 已完成，底部打开着 dev-server 的输出，下面一行列出这两个任务" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-background-task
```

## 安装

安装后在 Pi 里运行 `/reload`（或重启 Pi）。全新安装时，模型需要通过 `codemode` 或 `tool_search` 才能发现后台任务工具。可用 `pi --tools +codemode` 在本次会话中启用，再用 `/bg status` 查看当前启用了哪个工具。插件不会自行启用工具，也不会更改 Pi 的工具限制。

- **环境要求：** macOS 或 Linux（Windows 请在 WSL 中运行）、Node.js 22.19+，以及 `PATH` 中可用的 `tmux`（`brew install tmux` 或 `sudo apt-get install tmux`）。Rex 不是必需的：在 Rex 里，任务会在 Pi 旁边的窗格中实时显示。
- **更新：** `/bg update` 会安装最新版本并重载 Pi，设置保持不变，任务继续运行。如果 Pi Background Task 是随 Orbit in Pi 安装的，更新的是整个整合包。更新说明较长时，除了摘要，还可以点 **All notes** 或按 `v` 阅读全文，再决定是否更新。其他已打开的 Pi 窗口仍用旧版本，请在那里运行 `/reload`。
- **从上游 `pi-background-task` 迁移：** 安装本包前先运行 `pi remove npm:pi-background-task`，安装后运行 `/reload`。`.pi/background-tasks/` 中已有的记录仍可读取。

本包是 liming 的 [pi-background-task](https://github.com/ZKiteLM/pi-background-task)（MIT）的 Orbit Labs 分支。

## 功能

### 启动、看日志、输入、等待和停止任务

- **长命令不占住 Pi：** Pi 调用 `task_start` 后立刻拿到 `bg_…` 任务编号，接着处理其他改动。
- **支持交互式程序：** 每个任务都在真实 `tmux` 终端里运行，REPL、调试器和 TUI 都能正常工作；需要回答提示或中断时，用 `task_send` 发文字、回车或 `Ctrl+C`、`Ctrl+D`、`Ctrl+Z`、`Escape` 与方向键。
- **按页看日志：** `task_logs` 每次最多返回 64 KiB，自动去掉控制字符，并把进度条折成最新状态。传负数 `offset`（如 `-4096`）可直接看末尾，传 `stripAnsi: false` 可读取保留控制序列的 UTF-8 文本。
- **一次等到结果：** `task_wait` 一次最多等待 50 个任务结束（`mode: "any"` 在任意一个完成时返回）。其他任务的结果会在 Pi 空闲时汇总送回同一分支。设置 `notifyOnCompletion: false` 可关闭通知。在受信任的项目中，恢复分支时也会补报上次 Pi 退出或崩溃时结束的任务，不会因此向模型发送请求。
- **用 `/bg` 查看任务：** 按 `Enter` 或点按一行打开输出。按 `i` 查看完整名称、编号、命令、工作目录、日志路径，以及运行中任务的接入命令。再按 `i` 返回输出，按 `Enter` 返回列表，按 `Esc` 关闭。`/bg tasks all` 还会显示整个项目的历史记录；在 Rex 以外的终端里，`/bg attach <taskId>` 会打印接入所需的 `tmux` 命令。
- **查看先前的输出：** 用方向键、Page Up/Down、滚轮或正文下方的翻页按钮滚动。窄屏上可点按 More 查看收起的操作。向上滚动会暂停跟随新输出。日志较长时，按 `[` 和 `]` 切换到较早或较新的片段，按 Home（`g`）跳到开头，按 End（`G`）重新跟随最新输出。
- **在 codemode 里直接拿结构化结果：** 六个工具都在按需加载的 `background_tasks` 命名空间中，在脚本里直接返回 `{ taskId, name, status, exitCode, durationMs }` 等对象。

| 工具 | 用途 |
| --- | --- |
| `task_start` | 启动后台命令（支持 `command`、可选 `name`、`cwd`、`timeoutSeconds`、`notifyOnCompletion`），立即返回 `bg_…` 编号。 |
| `task_status` | 查看最多 50 个任务（默认当前分支全部任务）的状态、名称与退出码。 |
| `task_logs` | 按 `offset` 分页读取日志（负数从末尾倒算），或抓取当前终端画面。 |
| `task_send` | 向运行中的任务发送文字、回车或允许的控制键。 |
| `task_wait` | 等待指定任务全部或任意完成；若不希望无限等待，可设置 `timeoutSeconds`。 |
| `task_kill` | 先发 `Ctrl+C`，必要时强制结束（`force: true` 立即结束）。 |

### 从输入框下方打开任务

在全屏 Pi 的输入框右下方，点一下任务名就能打开或收起它的 Rex 窗格，不会停止命令。屏幕较小、没用 Rex、八个窗格都已占用，或任务已经结束时，点任务名会在 Pi 里显示输出。再点一次运行中的任务就会收起。点 `+8` 这样的数字可查看完整列表。

两种终端模式都能用键盘操作。输入框为空时按 `↓`，用 `←`、`→` 选择，按 `Enter` 打开，按 `Esc` 或 `↑` 返回。也可以用同一个快捷键打开和收起最新的任务：macOS 上按 `⌃⇧T`，其他平台按 `Ctrl+Alt+B`。

这一行显示本次 Pi 在当前项目里仍在运行的任务，最新的在最前，包括在 `/new` 之前或其他分支启动的任务。运行满一分钟后显示已运行多久，例如 `3m`、`2h` 或 `1d`。结束的任务排在后面，保留到你打开它或发送下一条消息。手动停止的任务立即消失。如果装了 Pi Rich Content 或 Pi Antigravity，最新的 artifact 和正在运行的 Swarm 也列在这一行。

### 在 Pi 旁边的 Rex 窗格里实时查看

在 Rex 里，新任务会自动在 Pi 旁边打开一个实时窗格（默认只读），任务结束时自动关闭。窗口不足 64 列或 20 行时，新任务只列在输入框下方那一行；仍想分屏，可以运行 `/bg panes open`。任务窗格与 Pi Metrics、Pi Antigravity 的窗格叠在同一栏里，对话区不会越切越窄。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/panes.zh-CN.dark.svg">
  <img alt="Rex 窗口：左边是对话，输入框下方一行列出 dev-server 和 unit-tests；右边一栏上下排列它们的只读窗格。指针停在 dev-server 上，它的窗格同时高亮。/bg panes close 关闭窗格，/bg panes rw 让新窗格接受输入。" src="./assets/panes.zh-CN.light.svg" width="840">
</picture>

- **Rex 重启后：** 在原窗格恢复同一个 Pi 会话，Pi 会重新连接仍在运行的任务。如果任务已经结束，就关闭它留下的空闲 shell，不会重跑命令。一个任务与页面上下共用一栏时，页面默认占三分之二的高度。拖动分隔线就能调整。
- **默认只读，需要时再输入：** 只读可以防止误按打断构建；想直接在新窗格里打字，运行 `/bg panes rw`。
- **关掉窗格，任务照常运行：** `/bg panes close` 关闭所有任务窗格，命令继续在后台跑；随时用 `/bg panes open` 重新打开。

## 命令与设置

### 命令

默认只有 `/bg` 一个斜杠命令，子命令、窗格操作、设置项和运行中的任务编号都能补全。开启 `commands.aliases` 后，还可以直接使用 `/bg-tasks`、`/bg-attach`、`/bg-clear` 和 `/bg-panes`。

| 命令 | 作用 |
| --- | --- |
| `/bg`、`/bg tasks [all]` | 打开实时任务面板，查看当前分支任务（加 `all` 看整个项目历史）。 |
| `/bg attach <taskId>` | 打印用于从外部终端接入该运行任务的 `tmux` 命令。 |
| `/bg clear` | 查看删除范围后，选 **Yes** 清理当前分支上已结束的任务记录与日志。 |
| `/bg panes [open\|close\|on\|off\|ro\|rw\|status]` | 打开、关闭、开关 Rex 任务窗格，或查看其状态。 |
| `/bg status` | 查看版本、任务数、模型能否找到后台任务工具、窗格状态与各项设置的来源。 |
| `/bg settings` | 打开全部设置，可用键盘、鼠标或触屏查看和修改。 |
| `/bg set <key> <value>` | 修改单项设置，例如 `/bg set rex.attach interactive`。 |
| `/bg reset <key>\|all` | 将单项或全部设置恢复默认值。 |
| `/bg update` | 安装最新版本并重载 Pi。 |
| `/bg uninstall` | 停止运行中的任务，移除插件及其设置，并重载 Pi。 |
| `/bg help` | 列出全部子命令。 |

### 设置

只保存改过的设置到 `~/.pi/agent/pi-background-task/config.json`。优先级为：配置文件 > 环境变量 > 默认值。

| 设置键 | 可选值 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `rex.panes` | `on`、`off` | `on` | 空间足够时，在 Rex 中为每个新任务自动打开窗格（环境变量 `PI_BACKGROUND_TASK_REX_PANES`）。 |
| `rex.attach` | `read-only`、`interactive` | `read-only` | 新窗格只显示输出，还是也接受按键输入（环境变量 `PI_BACKGROUND_TASK_REX_ATTACH`）。 |
| `keys.tasks` | 快捷键或留空 | `⌃⇧T · Ctrl+Alt+B` | 打开或收起最新的任务，没有任务时打开列表。设为 `none` 可停用，`/reload` 后生效。 |
| `commands.aliases` | `on`、`off` | `off` | 同时注册 `/bg-tasks`、`/bg-attach`、`/bg-clear` 和 `/bg-panes`；需 `/reload` 生效。 |
| `update.check` | `on`、`off` | `off` | 启动 Pi 时每天最多检查一次 npm 新版本。 |

## 工作原理

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/lifecycle.zh-CN.dark.svg">
  <img alt="时间线：Pi 在 tmux 里启动两个任务后继续改代码；unit-tests 结束时对话里收到一条通知，dev-server 仍在运行" src="./assets/lifecycle.zh-CN.light.svg" width="840">
</picture>

调用 `task_start` 时，插件先在私有 `tmux` 会话里挂好日志捕获，再放行启动命令，因此跑得很快的命令也不会漏掉开头几行输出。任务运行期间，插件直接观察任务进程本身，不再每秒轮询 `tmux`。命令退出时，同一进程组里残留的子任务也会被一并清理（主动脱离进程组的后台进程除外）。

后台命令与 Pi 的 `bash` 工具使用相同的 shell、命令前缀（`shellPath` 和 `shellCommandPrefix`）和环境变量，包括 `PATH` 和已激活的 Python 虚拟环境。tmux 低于 3.2 时，如果有任务正在运行，新任务拿不到此间改过的其他变量。终端仍可交互，但 Git、man 和 systemd 默认用 `cat` 输出，避免停在分页器里等按键。

后台命令会继承 Pi 的会话环境变量（`PI_SESSION_ID`、`PI_SESSION_FILE`、`PI_PROVIDER`、`PI_MODEL`、`PI_REASONING_LEVEL`），因此在后台启动的 `pi -p` 子代理能自动把花费汇总到 Pi Metrics。

## 文件、网络与隐私

| 路径 | 内容 | 保留周期 |
| --- | --- | --- |
| `~/.pi/agent/pi-background-task/rex/*.json` | 任务和窗格 ID | 直到 Pi 确认窗格已关闭或闲置 30 天 |
| `~/.pi/agent/pi-background-task/config.json` | 修改过的设置项 | 直到 `reset` 或卸载 |
| `~/.pi/agent/pi-background-task/state.json` | 已安装版本与更新检查时间 | 直到卸载 |
| `.pi/background-tasks/`（各项目目录内） | 任务元信息、日志与退出记录（自动加入 `.gitignore`） | 已退出 Pi 进程的历史记录在最后任务结束 14 天后清理 |

- **网络访问：** 仅 `/bg update` 与 `update.check` 会访问 npm 源，运行任务本身不发起额外网络请求。
- **权限与安全：** 命令以 Pi 的权限运行，不在沙箱内。请勿在命令或日志中写入密钥。插件会拒绝符号链接形式的任务记录。在支持 Unix 权限的文件系统上，插件还会检查其他用户能否修改项目目录或 `.pi` 文件夹。日志是否私密取决于文件系统的权限。请使用只有自己能访问的卷，尤其是在 exFAT 等不支持 Unix 权限的文件系统上。

## 限制

- **依赖 `tmux`：** 如果 `PATH` 里找不到 `tmux`，`task_start` 会直接报错说明原因。
- **归属与生命周期：** 可以查看其他 Pi 进程启动的任务，但只能控制当前 Pi 自己启动的任务。退出 Pi 会停止它名下的运行任务。来不及停止的任务，会由运行它的进程在 Pi 退出后几秒内关停。`/reload`、`/resume`、`/fork` 和 `/new` 不会打断任务。
- **日志与窗格上限：** 每份日志保留开头的 50 MiB，写满后读取时会注明。任务结束时再补上最后至多 64 KiB 的输出，在此之前仍可在任务的终端里看到最新输出。同时最多打开 8 个 Rex 窗格；如果窗格 10 秒内没有打开，就跳过它，任务照常运行。
- **常驻服务别直接无超时等待：** `task_wait` 默认没有超时上限；启动开发服务后，请设 `timeoutSeconds` 或用 `task_logs` 检查是否就绪。

## 卸载

在 Pi 空闲时运行 `/bg uninstall`。它会先列出要删除的内容，请你确认，然后停掉这个 Pi 启动的任务，关闭窗格，移除插件和 `~/.pi/agent/pi-background-task/`，再重载 Pi。如果有任务停不下来，就什么都不删，你可以先停掉它再试。如果用的是 Orbit in Pi 整合包，只停用 Pi Background Task。如果还单独装了一份 Pi Background Task，只移除正在使用的那份，数据留给另一份。

也可以手动运行 `pi remove npm:@orbit-labs-ai/pi-background-task`，再删除 `~/.pi/agent/pi-background-task/`。各项目里的 `.pi/background-tasks/` 历史记录会保留，不需要时可自行删除。

采用 [MIT](./LICENSE) 许可证发布。Copyright © 2026 liming（原 pi-background-task）与 Orbit Labs。
