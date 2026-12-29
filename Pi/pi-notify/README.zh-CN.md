# Pi Notify

[English](./README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-notify?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-notify)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-notify)
[![macOS](https://img.shields.io/badge/macOS-only-000000?logo=apple&logoColor=white)](https://www.apple.com/macos/)

Pi 答完、停下来等你输入时，发一条 macOS 通知。自动重试、子代理和手动中止都不会打扰你。随包还有命令行工具 `pi-notify`，脚本里也能用。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/flow.zh-CN.dark.svg">
  <img alt="用一条线表示一次会话：自动重试、排队的消息、子代理结束和按 Esc 中止都不提醒，只有 Pi 做完并等你时才弹出 macOS 横幅" src="./assets/flow.zh-CN.light.svg" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-notify
```

## 安装

安装后在 Pi 中运行 `/reload`（或重启 Pi），再运行 `/notify test` 确认 macOS 能正常弹出横幅。

- **运行要求：** macOS、Node.js 22.19+，以及 `PATH` 中的 `python3`（用于运行随包附带的 `pi_notify.py`）。
- **首次允许通知：** 如果 `/notify test` 没有弹出横幅，请在 **系统设置 → 通知** 中允许 **脚本编辑器（Script Editor）** 发送通知，并检查专注模式 / 勿扰模式。
- **更新：** `/notify update` 会安装最新版本并重载 Pi，设置保持不变。如果 Pi Notify 是随 Orbit in Pi 安装的，更新的是整个整合包。更新说明较长时，除了摘要，还可以点 **All notes** 或按 `v` 阅读全文，再决定是否更新。其他已打开的 Pi 窗口仍用旧版本，请在那里运行 `/reload`。
- **如果用着 Pi 的示例扩展 `notify.ts`：** 请删除 `~/.pi/agent/extensions/notify.ts`，否则会收到两份通知。
- **在终端里独立使用命令行（可选）：** 运行 `npm install -g @orbit-labs-ai/pi-notify` 全局安装，或将 `pi_notify.py` 软链到 `PATH` 中命名为 `pi-notify`。

## 功能

### 只在 Pi 真正等你时提醒

- **等整轮真正结束再通知：** 等自动重试和排队消息都处理完，再向 macOS 请求一条标题为 `Pi · <目录名>` 的横幅通知。
- **没人在等时不出声：** 非交互式 `-p` 运行、Pi 和 Rex 的子代理以及你手动中止的任务都会自动跳过。
- **默认只用横幅：** 把 `alert.mode` 设成 `dialog` 或 `both`，才会在屏幕中央弹出窗口。
- **可选提示音与终端响铃：** 默认播放一次系统提示音 `Glass`，也可开启 `alert.bell` 触发终端响铃，让终端高亮标签页或在程序坞弹跳。

### 三种入口，同一套通知方式

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/surfaces.zh-CN.dark.svg">
  <img alt="命令行 pi-notify、Pi 和桌面应用，以及它们各自弹出的 macOS 横幅" src="./assets/surfaces.zh-CN.light.svg" width="840">
</picture>

- **Pi 插件：** 用 `pi install` 安装，自带 `pi_notify.py`，并提供 `/notify` 命令。
- **命令行（`pi-notify`）：** 可在构建脚本、测试或 Hook 里直接调用：

```sh
pi-notify "Build complete" --title "CI"
pi-notify "Needs approval" --mode dialog --timeout 30 --sound Hero
pi-notify "Done" --mode silent --bell
pi-notify "Check setup" --dry-run
```

- **桌面应用（`shared/notification.js`）：** `createNotifier()` 为宿主通知接口（如 Electron）提供统一封装，环境不支持时返回 `status: "unsupported"`。

## 命令与设置

### 命令

输入 `/notify` 时可以补全子命令、设置项和 macOS 提示音的名称。

| 命令 | 说明 |
| --- | --- |
| `/notify`、`/notify settings` | 打开全部设置，可用键盘、鼠标或触屏查看和修改。 |
| `/notify test` | 立刻发一条测试通知，确认 macOS 展示正常。 |
| `/notify on` | 重新开启等待提醒。 |
| `/notify off` | 暂时静音，直到再次开启。 |
| `/notify set <key> <value>` | 修改单项设置，例如 `/notify set alert.sound Ping`。 |
| `/notify reset <key>\|all` | 将单项或全部设置恢复默认。 |
| `/notify update` | 安装最新版本并重载 Pi。 |
| `/notify uninstall` | 移除插件及其设置，并重载 Pi。 |
| `/notify help` | 列出全部子命令。 |

### 设置

只保存改过的设置到 `~/.pi/agent/pi-notify/config.json`，修改后立刻生效。

| 键 | 可选值 | 默认值 | 效果 |
| --- | --- | --- | --- |
| `alert.enabled` | `on`、`off` | `on` | 交互式运行结束并等待输入时是否提醒。 |
| `alert.mode` | `banner`、`dialog`、`both`、`silent` | `banner` | 通知中心横幅、自动关闭的居中弹窗、两者同时，或仅提示音/响铃。 |
| `alert.sound` | `none`、`Glass`、`Ping`、`Hero` 等 | `Glass` | 播放一次 `/System/Library/Sounds` 下的系统音效（支持 `Basso`、`Blow`、`Bottle`、`Frog`、`Funk`、`Glass`、`Hero`、`Morse`、`Ping`、`Pop`、`Purr`、`Sosumi`、`Submarine`、`Tink`）。 |
| `alert.bell` | `on`、`off` | `off` | 在 TUI 模式下同时触发终端响铃。 |
| `dialog.seconds` | `1`–`300` | `15` | `dialog` 或 `both` 模式下弹窗自动关闭前的秒数。 |
| `update.check` | `on`、`off` | `off` | 启动时检查 npm 新版本（每天最多一次）。 |

### 命令行参数

| 参数 | 默认值 | 效果 |
| --- | --- | --- |
| `--title TITLE` | `pi-notify` | 通知标题。 |
| `--mode banner\|dialog\|both\|silent` | `banner` | 通知方式。 |
| `--timeout SECONDS` | `15` | `dialog` / `both` 自动关闭秒数（限制在 `1`–`300`）。 |
| `--sound [NAME]` | 传参默认 `Glass` | 播放一次 `/System/Library/Sounds` 中的音效。 |
| `--bell` | 关闭 | 触发终端响铃。 |
| `--dry-run` | 关闭 | 仅打印计划执行的动作，不调用 macOS。 |

## 工作原理

在交互会话（TUI 或 RPC）中，Pi 触发 `agent_settled` 后，插件会跳过被中止的任务和子代理，读取已保存的设置，包括其他 Pi 窗口中的修改。如果提醒已关闭或配置文件不可读，就不发提醒。否则，插件会在后台通过 `python3` 调用随包附带的 `pi_notify.py`，以当前目录名作标题（`Pi · <目录名>`），不阻塞你的下一条输入。

在本窗口开始新任务或关闭提醒，会取消仍在进行的自动提醒，不影响手动执行的 `/notify test`。已交给 macOS 的横幅无法撤回。

`pi_notify.py` 将标题和正文严格作为数据参数传给 `osascript`（不会拼进 Shell 或 AppleScript 源码），并通过 `afplay` 播放一次提示音。Pi 停止辅助程序时，它会先停止正在执行的命令，等命令结束再退出。若 macOS 调用失败或超时，Pi 只显示一行简短提示，不会反复重试。

## 文件、网络与隐私

| 路径 | 内容 | 保留期限 |
| --- | --- | --- |
| `~/.pi/agent/pi-notify/config.json` | 改过的设置 | 直到 `reset` 或卸载 |
| `~/.pi/agent/pi-notify/state.json` | 已安装版本与更新检查时间戳 | 直到卸载 |

- **网络：** 仅 `/notify update` 与 `update.check` 访问 npm registry；通知全程在本机完成。
- **隐私：** 发往 macOS 通知中心的只有目录名和简短状态文本（`"Ready for input"`），不包含对话内容、代码或凭据。

## 限制

- **仅支持 macOS：** 依赖 macOS 通知中心（`osascript`、`afplay`）与 `python3`。通过 Orbit in Pi 装到其他系统时，只有终端响铃（`alert.bell`）可用。
- **展示由系统决定：** 专注模式、勿扰模式或未授权脚本编辑器通知权限时，系统可能会隐藏横幅，插件无法强制显示。
- **弹窗超时范围：** `dialog.seconds` 仅作用于 `dialog` 与 `both` 模式，横幅停留时长由 macOS 控制。

## 卸载

在 Pi 空闲时运行 `/notify uninstall`。它会先列出要删除的内容，请你确认，然后移除插件和 `~/.pi/agent/pi-notify/`，再重载 Pi。如果用的是 Orbit in Pi 整合包，只停用 Pi Notify。如果还单独装了一份 Pi Notify，只移除正在使用的那份，设置留给另一份。

也可以手动运行 `pi remove npm:@orbit-labs-ai/pi-notify`，再删除 `~/.pi/agent/pi-notify/`。你自己链接到 `PATH` 的 `pi-notify` 需要手动删除。

基于 [MIT](./LICENSE) 协议开源。版权所有 © 2026 Orbit Labs。
