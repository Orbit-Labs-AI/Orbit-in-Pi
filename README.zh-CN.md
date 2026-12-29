<div align="center">

<picture><source media="(prefers-color-scheme: dark)" srcset="./assets/pi.dark.svg"><img alt="Pi" src="./assets/pi.light.svg" width="104" align="middle"></picture><img alt="×" src="./assets/times.svg" width="88" align="middle"><picture><source media="(prefers-color-scheme: dark)" srcset="./assets/orbit.dark.svg"><img alt="Orbit" src="./assets/orbit.light.svg" width="104" align="middle"></picture>

# Orbit in Pi

**Orbit Labs 的全部 Pi 插件：一条命令装齐，也可以只装一个。**

[English](./README.md) | 简体中文

[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/orbit-in-pi?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/orbit-in-pi)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/orbit-in-pi)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="Pi 里的一天，七个插件都在，数据为模拟。对话里，Antigravity 的一个代理报告了它的发现；一条中文提示词译成英文发出，回答里有排版好的公式。模型为此做的网页开在对话旁边，其中一句话加了批注，正等在输入框里。输入框下方一行列出后台任务、Swarm 和这个网页；页脚写着同一服务商的第二个账号，以及速度、上下文和费用。窗口上方的 macOS 通知说明 Pi 在等你输入。" src="./assets/screen.light.png" width="840">
</picture>

## 安装

```sh
pi install npm:@orbit-labs-ai/orbit-in-pi
```

也可以从 GitHub 安装，内容一样：

```sh
pi install git:github.com/Orbit-Labs-AI/Orbit-in-Pi
```

装好后在 Pi 里运行 `/reload`。不想要其中某个插件，用 `pi config` 关掉它。

## 插件

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/overview.zh-CN.dark.svg">
  <img alt="一个 Pi 窗口，标出每个插件起作用的位置：附件标签、公式和带批注的文件查看器属于 Pi Rich Content，两个代理之间的消息属于 Pi Antigravity，中文提示词译成英文属于 Translator，输入框下方的任务属于 Pi Background Task，页脚里的账号属于 Pi Models，速度和花费属于 Pi Metrics，通知属于 Pi Notify" src="./assets/overview.zh-CN.light.svg" width="840">
</picture>

点名字看使用指南。

| 插件 | 做什么 | 除了 Pi 还需要 |
| --- | --- | --- |
| [Pi Rich Content](Pi/pi-rich-content/README.zh-CN.md) | 单击 `[PDF #1]` 就在对话旁边打开文件：PDF、Word、Excel、PowerPoint、网页、图片都行。选中文件或回答里的任何部分，就能写批注回复。终端里直接显示排好版的公式、图表和表格，模型还能给你看可以操作的页面 | 看文件和图片要 Chrome，以及 Ghostty、Kitty 或 Rex 终端 |
| [Pi Metrics](Pi/pi-metrics/README.zh-CN.md) | 每一轮等了多久、模型出字多快、缓存省了多少钱、上下文还剩多少，子代理的花费也算在内 | |
| [Pi Background Task](Pi/pi-background-task/README.zh-CN.md) | 构建、测试和开发服务在后台跑，Pi 继续干别的，结束时收到通知；在输入框下方点一下就能看输出 | `tmux` |
| [Pi Antigravity](Pi/pi-antigravity/README.zh-CN.md) | 在 Pi 里使用 Google Antigravity 的模型和多代理工作流，对话里看得出哪个代理在对谁说话；多个 Google 账号互不影响 | `agy` 和 Google 账号 |
| [Pi Models](Pi/pi-models/README.zh-CN.md) | 同一家服务商登录多个账号，在 `/model` 里按名字选；工具输出里的登录凭据会被遮住 | |
| [Pi Notify](Pi/pi-notify/README.zh-CN.md) | Pi 答完、等你输入时，发一条 macOS 通知 | macOS |
| [Translator](Pi/translator/README.zh-CN.md) | 用中文写提示词，发给模型的是英文；回答也可以翻成中文看 | |

Rex 重启后，在原窗格恢复同一个 Pi 会话，查看器、仪表盘和 Swarm 看板就会回来。任务仍在运行时，任务窗格才会重新连接。你已开始使用的 shell 会原样保留。

## 只装一个

每个插件都是独立的 npm 包，可以单独安装。它与整合包使用同一个版本号，任何一个包用过的号码都会跳过。

```sh
pi install npm:@orbit-labs-ai/pi-rich-content
pi install npm:@orbit-labs-ai/pi-metrics
pi install npm:@orbit-labs-ai/pi-background-task
pi install npm:@orbit-labs-ai/pi-antigravity
pi install npm:@orbit-labs-ai/pi-models
pi install npm:@orbit-labs-ai/pi-notify
pi install npm:@orbit-labs-ai/translator
```

也可以从 GitHub 直接安装。把 `VERSION` 设为 [Releases](https://github.com/Orbit-Labs-AI/Orbit-in-Pi/releases) 里选定的版本号（不含开头的 `v`），例如安装 Pi Metrics：

```sh
pi install "npm:@orbit-labs-ai/pi-metrics@https://github.com/Orbit-Labs-AI/Orbit-in-Pi/releases/download/pi-metrics-v${VERSION}/orbit-labs-ai-pi-metrics-${VERSION}.tgz"
```

全部安装和单独安装选一种就好；两种都有时，单独安装的那个生效。这时卸载它，设置和数据会留给整合包里的那一份。

## 更新和卸载

```sh
pi update --extensions
pi remove npm:@orbit-labs-ai/orbit-in-pi
```

Pi 会跳过锁定了具体版本号的 npm 包。整合包锁定了版本时，改用 `pi install npm:@orbit-labs-ai/orbit-in-pi@VERSION`，把 `VERSION` 换成新版本号。装在项目里时加上 `--local`。

用 `/metrics update` 等插件命令更新时，可以先看每个插件的主要变化，再决定是否更新。说明较长时，点 **All notes** 或按 `v` 阅读全文。

更新后，请在每个已经打开的 Pi 窗口里运行一次 `/reload`，在那之前它们仍用启动时的版本。之后第一个新会话会显示上个版本以来的变化。移除整合包之前，可以先用插件自己的命令清掉它的设置和数据，例如 `/rich uninstall`、`/metrics uninstall`。

## 开发

七个插件都在 `Pi/` 里。它们共用一套核心 `Pi/kit`：设置、命令、更新和卸载、Rex 侧栏。核心只在这里共用；发布时，每个包会带上它用到的那部分，所以单独安装也是完整的。

npm 包里的 JavaScript 已经编译好，Pi 启动和重载更快。从 Git 检出的代码可以直接运行，比如 `pi -e Pi/pi-metrics`，无需构建。

```sh
git clone https://github.com/Orbit-Labs-AI/Orbit-in-Pi.git
cd Orbit-in-Pi && npm ci
cd Pi/pi-notify && npm test
```

测试用的是你装好的 Pi 和本机的假模型，不会产生费用。结构、测试和文档的约定见 [CONTRIBUTING.md](CONTRIBUTING.md)（英文）。问题和建议请提 [issue](https://github.com/Orbit-Labs-AI/Orbit-in-Pi/issues)。

## 许可证

[MIT](LICENSE) © 2026 Orbit Labs。

Orbit in Pi 是独立项目，与 Pi 的开发者 [Earendil](https://github.com/earendil-works/pi) 没有隶属或合作关系，也未经其认可。Pi 的名称和标志属于 Earendil，Orbit 的名称和标志属于 Orbit Labs，都不在 MIT 许可证范围内。
