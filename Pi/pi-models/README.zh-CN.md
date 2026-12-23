# Pi Models

[English](./README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-models?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-models)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-models)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

在 Pi 自带的 `/login` 和 `/model` 里使用同一服务商的多个账号。多把 Gemini 密钥可以轮流为分类模型 `Gemini Decision 1` 服务。工具输出里如果出现登录凭据，会在写入会话和发给模型之前被遮住。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="Pi 在 /login 列表中展示同一服务商的多个已登录账号，并自动提供下一个待登录账号槽位" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-models
```

## 安装

安装后在 Pi 中运行 `/reload`（或重启 Pi）。首次交互启动会在 `~/.pi/agent/pi-models/state.json` 记录当前版本。

- **环境要求：** Node.js 22.19+，以及你要使用的服务商订阅或 API 密钥。若要使用 `Gemini Decision 1`，需准备至少一把 [Google AI Studio](https://aistudio.google.com/) 的 Gemini API 密钥。
- **更新：** 安装目标版本（`pi install npm:@orbit-labs-ai/pi-models@<version>`）后运行 `/reload`，已有账号和设置都会保留。把 `update.check` 设为 `true` 可每天启动检查一次更新。用整合包 Orbit in Pi 安装时，更新会更新整个整合包，卸载只停用这一个插件。
- **从 Pi Metrics 或独立扩展迁移：** 以前保存在 `~/.pi/agent/pi-metrics/config.json` 里的账号通道，会在 Pi Models 首次启动时自动迁过来且 ID 不变。如果扩展目录里还有旧的 `model-accounts.ts` 或 `google-decisions.ts`，Pi Models 会先让位并提示，删掉它们后 `/reload` 即可接管。

## 功能与用法

### 同一服务商登录多个账号

照常在 `/login` 里登录一个服务商，它的下一个账号入口就会自动出现在同一列表里（如 `Anthropic · account 2`、`Google AI Ultra plan · account 2` 或 `DeepSeek · API key 2`）。登录完第二个，第三个又会自动出现，不用学新命令，也不用 `/reload`。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/accounts.zh-CN.dark.svg">
  <img alt="左右两张列表：/login 把 Anthropic · account 3 作为下一个空位，登录之后，/model 里就有了 claude-opus · account 3" src="./assets/accounts.zh-CN.light.svg" width="840">
</picture>

- **在 `/model` 里按名字挑账号：** 每个新增账号的模型都会带上账号名称，并在搜索结果里依次排在前面账号之后。用 `/scoped-models` 决定哪些账号进入 `Ctrl+P` 快捷切换循环。
- **改名或彻底删除账号：** 在 `~/.pi/agent/pi-models/config.json` 里修改该账号的 `account` 名称后 `/reload` 即可。要彻底删除一个账号，先执行 `/logout` 登出它，再从 `config.json` 删除对应条目并 `/reload`。
- **覆盖主流内置服务商：** 除 Radius 外，支持所有带登录或 API 密钥的内置服务商。第二个 OpenAI ChatGPT 订阅会使用 `openai-chatgpt-sub-2`（Codex 继续使用 `openai-sub-2`）；新增 Amazon Bedrock 账号需要通过 `/login` 填入各自的 bearer token。

### Gemini Decision 1 密钥轮询池

`google-decisions/gemini-decision-1` 作为 Pi 原生分类模型注册，供 codemode 脚本里的 `models.classify()` 和扩展调用。它能基于 JSON 状态和图片做是非、单选和打分判断，并在你的多把 Gemini API 密钥之间轮询与自动容错。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/decisions-pool.zh-CN.dark.svg">
  <img alt="三个 Gemini 密钥在时间线上轮流使用。第一个返回 429 时，同一个请求立刻换到第二个密钥，第一个休息 60 秒，另外两个照常工作。" src="./assets/decisions-pool.zh-CN.light.svg" width="840">
</picture>

- **自动收集密钥：** 自动收集 `auth.json` 中匹配 `decisions.slots`（默认 `google, google-api-*`）以及 `google-decisions` 槽位里的 API 密钥，兜底读取 `GEMINI_API_KEY`。通过 `/login` 新增密钥后立即加入轮询。如果用 `!command` 提供密钥，Pi 可能在会话启动时就执行该命令，即使还没有发出分类请求。
- **出错后换用其他密钥：** 遇到可重试的错误，轮询池会尝试下一把密钥。冷却期间优先使用其他密钥，但仍可能尝试这把密钥。`429` 的冷却时间为 60 秒（若 `Retry-After` 要求更久，最长为 10 分钟），`401`、`403` 或密钥被拒时为 5 分钟，`5xx` 或超时为 15 秒。遇到 `400` 安全拦截时，请求立即停止。
- **在 codemode 中调用：**

```js
const model = await models.getModelOfType("classifier", "google-decisions", "gemini-decision-1");
const result = await models.classify(model, {
  state: { message: "The build passed and all tests are green." },
  questions: {
    success: { type: "bool", instructions: "Does the message report success?", criteria: { true: "Success", false: "Failure" } },
    kind: { type: "choice", instructions: "What kind of message is it?", criteria: { ci: "Build status", chat: "Chat", other: "Other" } },
  },
});
return result.answers;
```

### 凭据守卫

在 Pi 把任何工具结果写入会话或发给模型之前，Pi Models 会自动把 `~/.pi/agent/auth.json` 中识别到的登录令牌和密钥替换成 `[redacted: <slot> credential]`。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/credential-guard.zh-CN.dark.svg">
  <img alt="同一段工具输出的前后对照：经过守卫之前含有密钥，之后变成 [redacted: google credential]。只有后者会写入会话文件并发给模型。" src="./assets/credential-guard.zh-CN.light.svg" width="840">
</picture>

- **默认全程开启：** 覆盖 Pi 内置工具（`read`、`bash` 等）、扩展工具、MCP 工具以及 codemode 脚本内的每次嵌套调用。它没有开关，不需要设置。
- **只遮真正的密钥：** 16 字符及以上的密钥在任何位置都会被遮蔽；8–15 字符且同时含字母和数字的仅在独立出现时遮蔽；像 `ollama`、`none` 这类短占位符会保持可读。
- **实时跟踪刷新与轮换：** 监听 `auth.json` 变动，并在 `/reload` 后继续记住本次 Pi 进程里见过的旧密钥直到退出。

## 命令与设置

### Pi 原生命令

Pi Models 不新增任何斜杠命令，全部操作都直接用 Pi 自带命令完成：

| 命令 | 作用 |
| --- | --- |
| `/login` | 登录服务商，或点击列表里自动出现的下一个账号槽位。 |
| `/logout` | 登出指定账号（同时收回多余的未登录槽位）。 |
| `/model` | 选择模型；新增账号的模型都会带账号名显示。 |
| `/scoped-models` | 选择并排列 `Ctrl+P` 快速切换里的模型顺序。 |

### 设置

直接编辑 `~/.pi/agent/pi-models/config.json`（按前缀分组，例如 `{"decisions": {"timeoutSec": 60}}`）然后执行 `/reload`。非法值会在启动时警告并回退默认；若文件 JSON 语法损坏，插件不会覆盖原文件。

| 设置键 | 可选值 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `accounts.enabled` | `true`、`false` | `true` | 注册额外账号与 `/login` 中的下一账号入口。 |
| `decisions.enabled` | `true`、`false` | `true` | 注册 `google-decisions/gemini-decision-1` 分类模型。 |
| `decisions.slots` | 逗号分隔的槽位匹配（支持 `*` 通配） | `google, google-api-*` | 纳入 Gemini Decision 1 密钥轮询池的 `auth.json` 槽位。 |
| `decisions.timeoutSec` | `5–300` | `30` | 单把密钥的超时秒数，超时后切换下一把。 |
| `update.check` | `true`、`false` | `false` | 启动 Pi 时每天最多检查一次 npm 新版本。 |

## 工作原理

每个新增账号都会注册为独立 provider，复用内置服务商自身的请求与认证流程，但在 `~/.pi/agent/auth.json` 中占独立槽位。会话运行期间，Pi Models 监听 `auth.json` 的改动，因此新登录、令牌刷新或新增 API 密钥都会立即同步到账号列表、密钥轮询池与凭据守卫。每条 `tool_result` 在落盘和发给模型前只做一次线性扫描脱敏。

## 文件、网络与隐私

| 路径 | 内容 | 保留周期 |
| --- | --- | --- |
| `~/.pi/agent/pi-models/config.json` | 设置项、新增账号与 `/login` 显示名称 | 直到卸载 |
| `~/.pi/agent/pi-models/state.json` | 版本记录与更新检查时间 | 直到卸载 |
| `~/.pi/agent/auth.json` | Pi 登录凭据（Pi Models 只读，用于识别账号、取 Gemini 密钥与脱敏，从不写入） | 由 Pi 管理 |
| `~/.pi/agent/pi-metrics/config.json` | 首次启动时迁入其中遗留的账号通道，其余不动 | 由 Pi Metrics 管理 |

- **网络访问：** Pi Models 会访问你实际使用的模型服务商、`pi.dev` 公开模型目录缓存（不携带凭据；OpenRouter 账号还会用各自密钥请求 `/models/user` 获取可用模型与限额）、`generativelanguage.googleapis.com`（或你在 `models.json` 指定的最终 `baseUrl`，拒绝重定向），以及开启 `update.check` 时访问 npm。你配置的 Gemini 密钥获取命令也可能访问网络。

## 限制

- **订阅登录不能跨机复制：** 把 OAuth 刷新令牌拷到另一台机器会导致其中一台被踢下线，请在各机器分别 `/login`（API 密钥可以复制）。
- **工具流式实时输出：** 凭据守卫拦截已完成的工具结果；像 `bash` 运行中实时刷到终端或 RPC 客户端的流式过程会先于守卫显示（但 Pi 既不会存盘也不会把这段实时流发给模型）。经 base64 等编码变形的密钥或存在 `auth.json` 之外的秘密不会被识别。
- **凭据文件无法读取：** 首次读取 `auth.json` 失败或文件超过 16 MiB 时，Pi 会用错误提示替代每条受影响的工具结果，不会将结果排队等待。之后若读到只写了一部分的文件，凭据守卫仍可用上一次成功读取的内容检查结果。直接含有已保存凭据原文的图片也不会发出去。
- **进程内冷却与测试版接口：** 每个 Pi 进程分别记录 Gemini Decision 1 的密钥冷却时间。Google Decisions 接口目前为 `v1beta`。
- **未筛选的 `/model` 顺序：** Pi 的全量 `all` 视图按 provider ID 字母排序；请用搜索或 `/scoped-models` 排列常用账号顺序。

## 卸载

用 `pi --pi-models-uninstall` 启动 Pi（因为 Pi Models 没有斜杠命令）。确认后它会自动取消包注册、清理 `settings.json` 与 `models.json` 中的账号引用、登出新增账号并删除 `~/.pi/agent/pi-models/`，完成后重启 Pi 即可。

也可以在 Pi 关闭时手动移除：先执行 `pi remove npm:@orbit-labs-ai/pi-models`，从 `~/.pi/agent/models.json` 删掉新增账号对应的 provider，用 `pi auth logout <id>` 登出这些账号，清理 `~/.pi/agent/settings.json` 里的模型引用，最后删除 `~/.pi/agent/pi-models/`。

采用 [MIT](LICENSE) 许可证发布。
