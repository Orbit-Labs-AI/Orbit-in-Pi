# Translator

[English](./README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/translator?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/translator)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/translator)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

你用中文提问，Translator 把英文译文发给 Pi 或 Claude Code。开启 **Output** 后，每条英文回答下方还会显示简体中文译文。原回答留在对话里，译文只给你看。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="Pi 依次显示英文问题、中文原文、只运行一个测试文件的命令和中文说明" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/translator
```

## 安装

### Pi

执行上面的命令，再在 Pi 里运行 `/reload` 和 `/translator status`。需要 macOS 或 Linux、Node.js 22.19 或更高版本，以及已配置可用模型的 Pi 1.8.0 或更高版本。Orbit in Pi 整合包已包含 Translator，请勿重复加载。

更新时，在终端运行 `pi update npm:@orbit-labs-ai/translator`，再在每个已打开的 Pi 窗口里运行 `/reload`，设置和历史记录保持不变。如果 Translator 是随 Orbit in Pi 安装的，请更新整合包：`pi update npm:@orbit-labs-ai/orbit-in-pi`。Pi 会跳过锁定了版本的包。这时改用 `pi install npm:@orbit-labs-ai/translator@VERSION`，把 `VERSION` 换成新版本号（整合包用 `orbit-in-pi`，装在项目里时加上 `--local`）。

### Claude Code

Claude Code 2.1.334 或更高版本可以直接用当前会话模型翻译，无需安装 Pi。

```sh
npm install -g @orbit-labs-ai/translator@latest
translator install --agent claude
```

重启 Claude Code，运行 `/translator status`。这样会安装 Claude 插件和终端命令，不会在 Pi 里重复注册。更新时，再执行一次第一行命令，然后重启。源码安装、自定义目录和旧数据迁移见[其他安装方式](./docs/installation.md)（英文）。

## 使用

1. 输入“如何只运行 `parser.test.mjs`？”。主模型收到的是“How can I run just `parser.test.mjs`?”，你仍能看到中文原文，文件名保持不变。
2. 运行 `/translator output on`，以后的英文回答下方就会显示中文，如截图所示。如果你想让主模型直接用中文回答，运行 `/translator instruction on`。
3. 按上方向键调出原问题。再次发送完全相同的问题时，即使换了会话，也可以复用译文。改动文字后，Translator 会当作另一个问题处理。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/conversation.zh-CN.dark.svg">
  <img alt="左边是你的屏幕，右边是主模型读到的内容。两边都有英文问题和英文回答，Translator 的两张中文卡片只在你的屏幕上。" src="./assets/conversation.zh-CN.light.svg" width="840">
</picture>

可以点全屏 Pi 输入框下方的三个开关，或 Claude Code 输入框上方的三个开关。在 Claude Code 里也可以依次按 Ctrl+X、Tab、Enter。在 Pi 里按 Ctrl+O 展开翻译卡片。

要取消翻译，在 Pi 里按 `⌃⇧K`（macOS）或 `Ctrl+Alt+C`（其他平台）。在 Claude Code 里选择 **Cancel translation**，或在设置面板里按 `4`。取消输入翻译会阻止问题进入主对话，但翻译服务商可能已经收到文本并计费，本地也可能已留下记录。取消输出翻译后，原回答照常保留。两种操作都不改变开关状态。

## 命令与设置

`/translator` 打开设置面板。改动只对当前 Pi 分支或 Claude Code 会话生效，恢复会话后依然有效，不会切换主模型。下表前三个命令不带参数时切换开关，也可指定 `on`、`off`、`toggle` 或 `status`。

| 命令 | Pi 快捷键（macOS · 其他平台） | 作用 |
| --- | --- | --- |
| `/translator input` | `⌃⇧N · Ctrl+Alt+T` | 把中文问题翻成英文再发送。关闭时直接发送原文。 |
| `/translator instruction` | `⌃⇧L · Ctrl+Alt+L` | 只在翻译过的问题后面加一句话，请主模型用英文推理、用简体中文回答。 |
| `/translator output` | `⌃⇧Y · Ctrl+Alt+Y` | 把完整的英文回答翻成中文供你阅读，关闭 Input 后仍可使用。 |
| `/translator model follow` | — | 跟随会话模型。可把 `follow` 换成 Pi 的 `provider/model`，或 Claude 的模型别名或完整 ID。 |
| `/translator thinking medium` | — | 翻译时可选 `low`、`medium`、`high`、`xhigh` 或 `max`。Pi 会按模型支持的档位调整。 |
| `/translator status`、`/translator help` | — | 查看当前设置或命令帮助。 |
| `/translator usage` | — | 分类查看已计入 Pi 总量的翻译 token 用量和费用。 |

### 新会话的默认值

通过 npm 安装后，可创建或编辑 `~/.agents/translator/config.json`。只写 `{"outputEnabled": true}` 即可默认开启输出翻译，也可参考[完整示例](./config.example.json)。会话设置优先于 `hosts.pi` 或 `hosts.claude`，后两者优先于下面的通用设置。

| 键 | 默认值 | 作用 |
| --- | --- | --- |
| `enabled` | `true` | 翻译中文输入。 |
| `appendLanguageInstruction` | `false` | 给新翻译或复用译文的问题追加语言要求。 |
| `outputEnabled` | `false` | 显示回答的中文译文。 |
| `cacheEnabled` | `true` | 复用完全相同的输入译文。关闭不会删除旧记录。 |
| `provider` | `null` | Pi 中的服务商。与 `model` 一同设置或清空。 |
| `model` | `null` | Pi 翻译模型。两项均为 null 时跟随当前会话，在 Pi 外则用 Pi 的默认模型。 |
| `claudeBackend` | `native` | 直接用 Claude Code 翻译，或填 `pi` 另起 Pi 进程翻译。 |
| `claudeModel` | `null` | Claude 原生模型别名或 ID。为 null 时跟随当前会话。 |
| `thinkingLevel` | `medium` | 翻译的思考强度，与主对话无关。 |
| `timeoutMs` | `null` | 默认不限时；也可将每次尝试的时限设为 1 至 120000 毫秒。 |

安装了全局命令后，运行 `translator --host pi output on` 可更改 Pi 的默认值。运行 `translator --host pi output inherit` 恢复沿用通用设置。这些命令都不会调用模型。

### Pi 快捷键

在配置文件顶层添加 `keys`，例如 `{"keys":{"input":"ctrl+shift+j","output":"none"}}`，然后运行 `/reload`。`none` 停用该快捷键。macOS 上无需把 Option 键设置为 Alt。如果终端将 Ctrl+Shift 和 Ctrl 发送为同一个按键，请改用终端能区分的组合键、开关或 `/translator` 命令。

| 键 | 默认值 | 作用 |
| --- | --- | --- |
| `keys.input` | `⌃⇧N · Ctrl+Alt+T` | 切换 Input。 |
| `keys.instruction` | `⌃⇧L · Ctrl+Alt+L` | 切换 Instruction。 |
| `keys.output` | `⌃⇧Y · Ctrl+Alt+Y` | 切换 Output。 |
| `keys.cancel` | `⌃⇧K · Ctrl+Alt+C` | 取消等待中的翻译。 |

## 工作原理

Translator 先在本地检查文字。纯英文问题，或只有代码里含中文的问题，不需要翻译。遇到新的中文问题，它会单独发送需要翻译的正文，不附带对话历史或附件。主模型收到英文译文和原有附件。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/literals.zh-CN.dark.svg">
  <img alt="四个步骤：你输入带有 src/parser.ts 的中文；翻译请求里换成占位符 __PT_f7a1b02c_0__；占位符原样返回；主模型收到带文件名的英文。" src="./assets/literals.zh-CN.light.svg" width="840">
</picture>

粘贴的代码、日志等不含中文正文的行不会发给翻译模型。连续多行只用一个占位符。行内需要原样保留的文字请用反引号括起来。Translator 把识别出的代码、路径和链接替换为占位符，确认每个占位符都恰好返回一次后再还原。输入翻译失败时，问题会被拦下，不会悄悄发送原文。输出翻译失败不影响原回答。

## 文件、网络与隐私

翻译请求会发给所选模型的服务商，可能产生额外费用。**仅供显示**指的是译文不会进入主模型的上下文，不代表离线翻译。不要依靠占位符隐藏机密信息。

| 位置 | 以明文保存的内容 |
| --- | --- |
| `config.json` 所在目录 | `history/input.jsonl` 保存可复用的原文和译文，`claude-sessions/` 保存 Claude 翻译记录。 |
| Pi 会话目录 | 会话条目保存卡片、设置和用量。`prompt-translations/` 和 `output-translations/` 另存翻译记录。 |
| Claude Code | 对话记录中有通知，插件存储区保存会话设置，输入历史中可能含有原文。 |

`TRANSLATOR_CONFIG` 可同时更改配置文件和同目录数据的存放位置。要让翻译记录只留在内存中，在 Pi 中用 `--no-session`；在 Claude Code 中同时用 `TRANSLATOR_NO_PERSIST=1` 和 `--no-session-persistence`。宿主自身的历史记录规则仍然有效。删除会话或卸载插件不会清除独立日志和缓存。

## 限制

- 语言判断可能出错。有歧义的名称和必须照抄的界面文字请用反引号括起来。即使翻译完整，也可能遗漏细微含义。
- 服务商临时出错时，Pi 按 `retry` 设置重试。每次尝试和长回答的每个分段都可能计费。Pi 的页脚和 Pi Metrics 对已上报的用量只计一次。缺少用量数据不代表请求免费。
- 命令、工具和子代理消息经过的钩子不同。具体支持范围见 [Pi](./pi/README.zh-CN.md)、[Claude Code](./claude-code/README.zh-CN.md) 和[架构说明](./docs/architecture.md)（英文）。
- `TRANSLATOR_DISABLE=1` 强制关闭 Input，不影响 Output。如果自动运行的 Pi 进程不需要任何 Translator 钩子或记录，请用 `TRANSLATOR_PI_BYPASS=1`。

## 卸载

单独安装的 Pi 插件可用 `pi remove npm:@orbit-labs-ai/translator` 移除，再运行 `/reload`。如果安装的是 Orbit in Pi 整合包，用 `pi config` 停用这个扩展即可，不要移除整合包。

在 Claude Code 中只移除 `~/.claude/skills/translator` 符号链接，然后重启。执行 `npm uninstall -g @orbit-labs-ai/translator` 前，请先[清理安装链接](./docs/installation.md#removing-a-linked-install)（英文）。如果其他宿主还在用共享文件，请保留它们。

[更新日志](./CHANGELOG.zh-CN.md) · [MIT 许可证](./LICENSE)
