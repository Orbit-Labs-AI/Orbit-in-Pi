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

## 安装

```sh
pi install npm:@orbit-labs-ai/orbit-in-pi
```

也可以从 GitHub 安装，内容一样：

```sh
pi install git:github.com/Orbit-Labs-AI/Orbit-in-Pi
```

装好后在 Pi 里运行 `/reload`。不想要其中某个插件，用 `pi config` 关掉它。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/overview.zh-CN.dark.svg">
  <img alt="一个 Pi 窗口，标出每个插件起作用的位置：附件标签、公式、表格和文件查看器属于 Pi Rich Content，中文提示词译成英文属于 Translator，页脚的速度和花费属于 Pi Metrics，侧栏里的任务属于 Pi Background Task，它下面的 Swarm 属于 Pi Antigravity，页脚里的账号属于 Pi Models，右上角的通知属于 Pi Notify" src="./assets/overview.zh-CN.light.svg" width="840">
</picture>

## 插件

点名字看使用指南。

| 插件 | 做什么 | 除了 Pi 还需要 |
| --- | --- | --- |
| [Pi Rich Content](Pi/pi-rich-content/README.zh-CN.md) | 单击 `[PDF #1]` 就在对话旁边打开文件：PDF、Word、Excel、PowerPoint、网页、图片都行。终端里直接显示排好版的公式、图表和表格，模型还能给你看可以操作的页面 | 看文件和图片要 Chrome，以及 Ghostty、Kitty 或 Rex 终端 |
| [Pi Metrics](Pi/pi-metrics/README.zh-CN.md) | 每一轮等了多久、模型出字多快、缓存省了多少钱、上下文还剩多少，子代理的花费也算在内 | |
| [Pi Background Task](Pi/pi-background-task/README.zh-CN.md) | 构建、测试和开发服务在后台跑，Pi 继续干别的，结束时收到通知 | `tmux` |
| [Pi Antigravity](Pi/pi-antigravity/README.zh-CN.md) | 在 Pi 里使用 Google Antigravity 的模型和多代理工作流，多个 Google 账号互不影响 | `agy` 和 Google 账号 |
| [Pi Models](Pi/pi-models/README.zh-CN.md) | 同一家服务商登录多个账号，在 `/model` 里按名字选；工具输出里的登录凭据会被遮住 | |
| [Pi Notify](Pi/pi-notify/README.zh-CN.md) | Pi 答完、等你输入时，发一条 macOS 通知 | macOS |
| [Translator](Pi/translator/README.zh-CN.md) | 用中文写提示词，发给模型的是英文；回答也可以翻成中文看 | |

## 只装一个

每个插件都是单独的 npm 包，自带全部功能，不需要装别的：

```sh
pi install npm:@orbit-labs-ai/pi-rich-content
pi install npm:@orbit-labs-ai/pi-metrics
pi install npm:@orbit-labs-ai/pi-background-task
pi install npm:@orbit-labs-ai/pi-antigravity
pi install npm:@orbit-labs-ai/pi-models
pi install npm:@orbit-labs-ai/pi-notify
pi install npm:@orbit-labs-ai/translator
```

同样的安装包也附在 [Releases](https://github.com/Orbit-Labs-AI/Orbit-in-Pi/releases) 里，可以直接从 GitHub 装某一个：

```sh
pi install "npm:@orbit-labs-ai/pi-metrics@https://github.com/Orbit-Labs-AI/Orbit-in-Pi/releases/download/pi-metrics-v0.1.0/orbit-labs-ai-pi-metrics-0.1.0.tgz"
```

全部安装和单独安装选一种就好；两种都有时，单独安装的那个生效。

## 更新和卸载

```sh
pi update --extensions
pi remove npm:@orbit-labs-ai/orbit-in-pi
```

移除之前，可以先用插件自己的命令清掉它的设置和数据，例如 `/rich uninstall`、`/metrics uninstall`。

## 开发

七个插件都在 `Pi/` 里。六个 `pi-*` 共用一套核心 `Pi/kit`：设置、命令、更新和卸载、Rex 侧栏。核心只在这里共用；发布时，每个包会带上它用到的那部分，所以单独安装也是完整的。

```sh
git clone https://github.com/Orbit-Labs-AI/Orbit-in-Pi.git
cd Orbit-in-Pi && npm ci
cd Pi/pi-notify && npm test
```

测试用的是你装好的 Pi 和本机的假模型，不会产生费用。结构、测试和文档的约定见 [CONTRIBUTING.md](CONTRIBUTING.md)（英文）。问题和建议请提 [issue](https://github.com/Orbit-Labs-AI/Orbit-in-Pi/issues)。

## 许可证

[MIT](LICENSE) © 2026 Orbit Labs。

Orbit in Pi 是独立项目，与 Pi 的开发者 [Earendil](https://github.com/earendil-works/pi) 没有隶属或合作关系，也未经其认可。Pi 的名称和标志属于 Earendil，Orbit 的名称和标志属于 Orbit Labs，都不在 MIT 许可证范围内。
