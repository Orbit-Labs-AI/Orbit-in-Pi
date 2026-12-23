# Pi Background Task

[English](./README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-background-task?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-background-task)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-background-task)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

让 Pi 在独立的 `tmux` 终端里跑构建、测试、开发服务和训练任务：任务在后台运行，Pi 继续做手头的工作，结束时自动收到通知。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="使用模拟数据的 Pi 示例会话：/bg 面板显示运行中的 dev-server、已结束的 unit-tests 和 Vite 输出" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-background-task
```

## 安装

安装完成后，在 Pi 里运行 `/reload`（或重启 Pi）即可使用。

- **环境要求：** macOS 或 Linux（Windows 请在 WSL 中运行）、Node.js 22.19+，以及 `PATH` 中可用的 `tmux`（`brew install tmux` 或 `sudo apt-get install tmux`）。使用 Rex 终端时会自动获得侧边实时任务面板。
- **更新：** 在 Pi 里运行 `/bg update` 即可就地升级并重载，原有设置不变。开启 `update.check` 后每天启动最多检查一次新版本。用整合包 Orbit in Pi 安装时，更新会更新整个整合包，卸载只停用这一个插件。
- **从上游 `pi-background-task` 迁移：** 安装本包前先运行 `pi remove npm:pi-background-task`，安装后运行 `/reload`。`.pi/background-tasks/` 中已有的记录仍可读取。

本包是 liming 的 [pi-background-task](https://github.com/ZKiteLM/pi-background-task)（MIT）的 Orbit Labs 分支。

## 功能与用法

### 启动、看日志、输入、等待和停止任务

- **长命令不占住 Pi：** Pi 调用 `task_start` 后立刻拿到 `bg_…` 任务编号，接着处理其他改动。
- **支持交互式程序：** 每个任务都在真实 `tmux` 终端里运行，REPL、调试器和 TUI 都能正常工作；需要回答提示或中断时，用 `task_send` 发文字、回车或 `Ctrl+C`、`Ctrl+D`、`Ctrl+Z`、`Escape` 与方向键。
- **按页看日志：** `task_logs` 每次最多返回 64 KiB，自动去掉控制字符，并把进度条折成最新状态。传负数 `offset`（如 `-4096`）可直接看末尾，传 `stripAnsi: false` 可读取保留控制序列的 UTF-8 文本。
- **一次等到结果：** `task_wait` 一次调用就能等待多达 50 个任务结束（`mode: "any"` 在任意一个完成时返回）。没人主动等待的任务结束后，会在 Pi 空闲时把结果汇总送回同一分支。
- **随时用 `/bg` 查看进度：** 打开实时面板查看当前分支的任务（`/bg tasks all` 查看整个项目的历史），按 `Enter` 展开实时日志，或用 `/bg attach <taskId>` 拿到在其他终端接管的 `tmux` 命令。
- **在 codemode 里直接拿结构化结果：** 六个工具都在按需加载的 `background_tasks` 命名空间中，在脚本里直接返回 `{ taskId, name, status, exitCode, durationMs }` 等对象。

| 工具 | 用途 |
| --- | --- |
| `task_start` | 启动后台命令（支持 `command`、可选 `name`、`cwd`、`timeoutSeconds`、`notifyOnCompletion`），立即返回 `bg_…` 编号。 |
| `task_status` | 查看最多 50 个任务（默认当前分支全部任务）的状态、名称与退出码。 |
| `task_logs` | 按 `offset` 分页读取日志（负数从末尾倒算），或抓取当前终端画面。 |
| `task_send` | 向运行中的任务发送文字、回车或允许的控制键。 |
| `task_wait` | 等待指定任务全部或任意完成；若不希望无限等待，可设置 `timeoutSeconds`。 |
| `task_kill` | 先发 `Ctrl+C`，必要时强制结束（`force: true` 立即结束）。 |

### Rex 侧边实时面板

在 Rex 终端里，新任务会自动在 Pi 旁打开一个实时面板（默认只读），任务结束自动关闭。它与 Pi Metrics、Pi Antigravity 共用一个侧栏，对话区不会越切越窄。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/panes.zh-CN.dark.svg">
  <img alt="Rex 窗口：左边是对话，右边一栏上下排列 dev-server 和 unit-tests 两个只读面板；/bg panes close 收起面板，/bg panes rw 让新面板接受输入" src="./assets/panes.zh-CN.light.svg" width="840">
</picture>

- **默认只读旁观，需要时再输入：** 防止误敲打断构建；想直接往新面板里打字时，运行 `/bg panes rw` 切换为交互模式。
- **关面板不停任务：** `/bg panes close` 只关闭侧栏窗口，命令照常在后台跑；随时用 `/bg panes open` 重新打开。

## 命令与设置

### 命令

默认只注册 `/bg` 一个斜杠命令，支持补全子命令、面板动作、设置键以及运行中的任务 ID。开启 `commands.aliases` 后还会额外注册 `/bg-tasks`、`/bg-attach`、`/bg-clear` 和 `/bg-panes`。

| 命令 | 作用 |
| --- | --- |
| `/bg`、`/bg tasks [all]` | 打开实时任务面板，查看当前分支任务（加 `all` 看整个项目历史）。 |
| `/bg attach <taskId>` | 打印用于从外部终端接入该运行任务的 `tmux` 命令。 |
| `/bg clear` | 确认后清理当前分支上已结束的任务记录与日志。 |
| `/bg panes [open\|close\|on\|off\|ro\|rw\|status]` | 打开、关闭、开关或查看 Rex 实时任务面板状态。 |
| `/bg status` | 查看版本、任务数、面板状态与各项设置的来源。 |
| `/bg settings` | 在 Pi 设置列表里查看并切换全部选项。 |
| `/bg set <key> <value>` | 修改单项设置，例如 `/bg set rex.attach interactive`。 |
| `/bg reset <key>\|all` | 将单项或全部设置恢复默认值。 |
| `/bg update` | 通过 Pi 包管理器就地升级并重载。 |
| `/bg uninstall` | 停止当前运行的任务、清理设置与包注册并重载。 |
| `/bg help` | 列出全部子命令。 |

### 设置

只保存改过的设置到 `~/.pi/agent/pi-background-task/config.json`。优先级为：配置文件 > 环境变量 > 默认值。

| 设置键 | 可选值 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `rex.panes` | `on`、`off` | `on` | 在 Rex 中为每个新任务自动打开侧边面板（环境变量 `PI_BACKGROUND_TASK_REX_PANES`）。 |
| `rex.attach` | `read-only`、`interactive` | `read-only` | 新面板默认只看输出，还是允许直接按键输入（环境变量 `PI_BACKGROUND_TASK_REX_ATTACH`）。 |
| `commands.aliases` | `on`、`off` | `off` | 同时注册 `/bg-tasks`、`/bg-attach`、`/bg-clear` 和 `/bg-panes`；需 `/reload` 生效。 |
| `update.check` | `on`、`off` | `off` | 启动 Pi 时每天最多检查一次 npm 新版本。 |

## 工作原理

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/lifecycle.zh-CN.dark.svg">
  <img alt="时间线：Pi 在 tmux 里启动两个任务后继续改代码；unit-tests 结束时对话里收到一条通知，dev-server 仍在运行" src="./assets/lifecycle.zh-CN.light.svg" width="840">
</picture>

调用 `task_start` 时，插件先在私有 `tmux` 会话里挂好日志捕获，再放行启动命令，因此跑得很快的命令也不会漏掉开头几行输出。任务运行期间，插件直接观察任务进程本身，不再每秒轮询 `tmux`。命令退出时，同一进程组里残留的子任务也会被一并清理（主动脱离进程组的后台进程除外）。

后台命令会继承 Pi 的会话环境变量（`PI_SESSION_ID`、`PI_SESSION_FILE`、`PI_PROVIDER`、`PI_MODEL`、`PI_REASONING_LEVEL`），因此在后台启动的 `pi -p` 子代理能自动把花费汇总到 Pi Metrics。

## 文件、网络与隐私

| 路径 | 内容 | 保留周期 |
| --- | --- | --- |
| `~/.pi/agent/pi-background-task/config.json` | 修改过的设置项 | 直到 `reset` 或卸载 |
| `~/.pi/agent/pi-background-task/state.json` | 已安装版本与更新检查时间 | 直到卸载 |
| `.pi/background-tasks/`（各项目目录内） | 任务元信息、日志与退出记录（自动加入 `.gitignore`） | 已退出 Pi 进程的历史记录在最后任务结束 14 天后清理 |

- **网络访问：** 仅 `/bg update` 与 `update.check` 会访问 npm 源，运行任务本身不发起额外网络请求。
- **权限与安全：** 命令以 Pi 的权限运行，不在沙箱内。请勿在命令或日志中写入密钥。插件会拒绝符号链接形式的任务记录。在支持 Unix 权限的文件系统上，插件还会检查其他用户能否修改项目目录或 `.pi` 文件夹。日志是否私密取决于文件系统的权限。请使用只有自己能访问的卷，尤其是在 exFAT 等不支持 Unix 权限的文件系统上。

## 限制

- **依赖 `tmux`：** 如果 `PATH` 里找不到 `tmux`，`task_start` 会直接报错说明原因。
- **归属与生命周期：** 可以查看其他 Pi 进程启动的任务，但只能控制当前 Pi 自己启动的任务。退出 Pi 会停止它名下的运行任务；`/reload`、`/resume`、`/fork` 和 `/new` 不会打断它们。
- **日志与面板上限：** 每个任务最多保存 50 MiB 日志，具体上限取决于 shell（`dash` 为 25 MiB）。若有输出被截断，日志末尾会注明。同时最多打开 8 个 Rex 面板；面板启动若超过 10 秒超时会跳过分屏，不影响任务继续跑。
- **常驻服务别直接无超时等待：** `task_wait` 默认没有超时上限；启动开发服务后，请设 `timeoutSeconds` 或用 `task_logs` 检查是否就绪。

## 卸载

在 Pi 中运行 `/bg uninstall`：它会先停掉当前 Pi 启动的任务、关掉面板，再取消包注册、删除 `~/.pi/agent/pi-background-task/` 并重载 Pi。如果有任务无法停止，卸载会中止并保留控制能力，方便你手动停掉后再试。

也可以在 Pi 关闭后手动运行 `pi remove npm:@orbit-labs-ai/pi-background-task` 并删除 `~/.pi/agent/pi-background-task/`。各项目下的 `.pi/background-tasks/` 历史记录不会自动删除，不需要时可自行清理。

采用 [MIT](./LICENSE) 许可证发布。Copyright © 2026 liming（原 pi-background-task）与 Orbit Labs。
