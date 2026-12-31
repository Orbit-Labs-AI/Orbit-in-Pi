# 更新日志

[English](./CHANGELOG.md) | 简体中文

## 0.1.13 — 2027-01-01

- 仅更新版本号，与整合包保持一致。

## 0.1.12 — 2026-12-29

- 仅更新版本号，与整合包保持一致。

## 0.1.11 — 2026-12-29

### 账号

- **`/model` 会跟上其他 Pi 窗口里的登录变化。** 在一个窗口登录或退出已保存的账号后，其他窗口再次打开 `/model` 时，它的模型就会出现或消失，`auth.json` 是符号链接时也一样。令牌刷新后也不再重建整个账号列表。
- **两个窗口同时添加账号，不会再丢掉一次登录。** 后完成的窗口会提示你。以前它会不声不响地盖掉先完成的登录。
- 被 Pi 拒绝的模型列表，不会再出现在同一服务商的其他账号里。离线时，旧的 OpenRouter 列表里保存的图片模型与 Pi 自身的用法一致，可以正常使用。

### 凭据守卫

- **凭据更换后仍会遮住。** Pi Models 在两次工具调用之间读到的密钥和令牌，在工具结果里同样会被遮住，即使另一个 Pi 已经把它们换掉或删除。公开的令牌服务地址仍可阅读。
- 按 URL 或 JSON 写法转义的密钥和令牌（例如 `1%2F%2F…`）也能识别。
- `auth.json` 无法读取时，被拦下的结果会写明需要修复哪个文件。

### Gemini Decision 1

- **不可能的答案按错误处理，不再当作结果。** 包括超出范围的概率、置信度和分数，以及缺失或未知的选项。
- 由命令提供的密钥，多个请求同时用到时只查询一次；以前两次查询撞在一起，可能一把可用的密钥都不剩。删除后重新添加的密钥不再沿用原来的冷却时间。

### Orbit 插件共有的变化

- **更新。** 更新后的第一个新会话会显示上个版本以来的变化，只显示一次，无论你用的是 `pi update`，还是带版本号的 `pi install`。`update.check` 会提示用 `pi update` 更新 Pi Models 或它所在的整合包；已锁定版本时，提示改用带新版本号的 `pi install`。把多个插件锁定到同一新版本时，共有的更新说明只显示一次。
- **卸载。** 如果 Pi Models 既单独安装，又包含在 Orbit in Pi 里，卸载时只移除正在使用的那一份，账号、登录和设置留给另一份。从本地文件夹或用 `pi -e` 加载的副本，不会再误删同名的 npm 安装。确认期间重新登录过的账号会保持登录。窗口较矮时，可以先把确认内容翻到末尾，再按 Enter 同意。
- **启动更快。** npm 包里的代码已提前编译，Pi 启动和重载都更快，安装后的第一次启动最明显。

## 0.1.0 — 2026-12-24

### 变更

- Pi Models 在工具结果中查找和遮蔽凭据的速度更快了，即使令牌已刷新多次。
- pi.dev 没有响应时，`/model` 现在也会为新增账号给出提示（“Could not refresh …; showing cached models.”），每个 provider 只提示一次。这些账号的模型列表现在由 Pi 自己的代码获取。
- 在 `pi --pi-models-uninstall` 的确认框中选择 No 后，会话照常使用。过去，在下一次 `/reload` 之前，会话不会发现其他 Pi 窗口中的登录，也用不了由命令提供的 Gemini 密钥。
- 设置值无效而被忽略时，启动提示会说明该设置接受哪些值。

### 修复

- 来自设置文件的账号名称和 provider 名称不能再改变终端的显示格式。
- 会忽略缓存中损坏的模型条目。若 Pi 取消了模型列表写入，其他正在等待的账号仍可保存该共享列表。
- Pi Models 可读取最大 16 MiB 的 Pi JSON 文件。首次读取 `auth.json` 失败或文件过大时，Pi 会用错误提示替代受影响的工具结果。之后若读到只写了一部分的文件，凭据守卫仍可用上一次成功读取的内容检查结果。
- 若上一次模型列表请求的所有调用方均已取消，新的刷新操作会发起独立请求。
- 添加账号时会保留未识别的字段和跳过的条目。从旧版 Pi Metrics 迁移时，会先核对磁盘上的目标文件再清理来源；格式无效或版本较新的来源文件会原样保留。
- 若其他会话修改了账号、登录或待移除的 provider，卸载会在删除前重新核对并停止。无关的修改会保留，包括较大的 `models.json` 中的修改。
- 无效的账号配置不能再替换内置 provider 或 Google Decisions。卸载时也不会再将内置登录或账号不支持的登录方式视为本插件所有。
- Gemini Decision 1 会遮蔽错误信息中回显的密钥，忽略对密钥请求头的覆盖，并在接收响应期间响应取消操作。将请求体替换为 `null` 和使用默认服务地址的行为与原来一致。
- 若命令提供的 Gemini 密钥所在槽位已删除或其环境变量有变化，不再继续使用旧密钥。较早发起但较晚完成的查询也不会覆盖新结果。
- 凭据保护现在也检查工具结果中的元数据，固定动态字段的值。即使映射或集合里已有遮蔽标记，也不会保留同一凭据的原文。图片中若直接包含已保存的秘密，则不再转发该图片。
- **Gemini Decision 1 的错误信息可能完整显示已保存的密钥**：当密钥中含有换行时（例如一次粘贴了两个密钥）会出现这种情况。现在会跳过这样的密钥，不再显示其内容，并改用下一个密钥。
- 用新密钥替换被拒绝的 Gemini 密钥后，新密钥立即生效，不再受旧密钥最长 5 分钟的冷却时间影响。
- 如果保存的密钥前后带有空格，工具输出不带空格的密钥时，现在也会将其遮蔽。
- 如果 `config.json` 有笔误或其文件夹为只读，新账号将无法保存；现在它在 Pi 退出前仍可使用，启动提示会说明未保存的原因。
- `pi --pi-models-uninstall` 不再退出独立扩展 `model-accounts.ts` 或 `google-decisions.ts` 仍在使用的账号。如果 `models.json` 含有注释，该文件会保持原样，确认框会说明需要您自行从中删除哪些内容。
- 两个 Pi 窗口同时保存的账号现在都会保留。
- 在当前 Pi 窗口启动的瞬间，另一个窗口保存的登录现在也会在这里显示。过去在 macOS 上可能要到下一次登录时才会被发现。
- 登录凭据自带的环境变量为空时，现在会改用 Pi 的环境变量，与 Pi 的行为一致。

## 0.0.14 — 2026-12-22

### 安全

- **凭据保护现在也会检查保存在登录凭据自带环境变量中的密钥。** 如果密钥由模板拼接而成，会分别检查模板引用的已保存变量值和能在本地拼出的完整密钥。退出登录或更换密钥后，即使执行 `/reload`，之前识别到的密钥仍受保护，直到 Pi 退出。
- 工具结果中，长度达到 16 个字符的密钥等敏感值仍会在任何位置被遮蔽。较短的值只有在单独出现、长度至少为 8 个字符且同时包含字母和数字时才会被遮蔽。其他短值视为占位符：即使用 `ollama` 作为本地服务的密钥，`ollama list` 也会保留原样。
- **Gemini Decision 1 不再跟随重定向。** 此前，网关可能把 API 密钥、问题和图片一起转发到其他网站。如果网关会重定向请求，请直接配置最终地址。
- 新增的 Amazon Bedrock 账号原本可能绕过指定的 AWS 配置文件，改用内置账号的 Bearer 令牌。现在新增账号必须有自己的 Bearer 令牌。请用 `/login` 设置令牌；如需使用 AWS 配置文件，请用内置 provider。

### 修复

- **第二个 OpenAI 订阅账号登录后或重新加载后仍使用 OpenAI，不会再变成 Codex 账号。** 新增的 OpenAI 订阅账号使用 `openai-chatgpt-sub-2` 这类 ID，已有 Codex 账号仍使用 `openai-sub-2` 等原有 ID。
- 过去，在等待确认卸载时，另一个 Pi 会话对软件包或模型选择的修改可能被覆盖。现在这些修改会保留；如果要卸载的包本身的注册信息变了，Pi 会提示重试。
- 新增的 OpenRouter 账号过去显示的是通用模型列表。现在每个账号都按自己的密钥获取可用的聊天模型、用量上限和价格，离线时也各用自己的列表。
- 如果唯一的 Gemini 密钥由 `google-decisions` 中的命令提供，codemode 以前能调用 Gemini Decision 1，却在列表中找不到它。现在即使启动后才添加命令，首次请求前也能在列表中看到它。

## 0.0.13 — 2026-12-22

### 变更

- 凭据守卫现在对每条工具结果只扫描一次，不再为每个令牌各扫描一次。长会话中的检查更快，遮蔽的内容不变。

## 0.0.12 — 2026-12-18

### 修复

- 凭据保护会区分变量引用和字面美元符，检查 JSON 转义、对象键、集合与字节缓冲区，并处理循环引用和 UTF-8 BOM。
- 命令槽位变更后，决策模型会更新由 Pi 解析的密钥。新账号入口会跳过已占用的槽位，即使登录方式不同。
- 图片、分类和延迟请求保留正确的账号身份。卸载时可将会话切换至可用模型，迟到的启动通知不再干扰会话切换。

### 说明

- [凭据守卫](README.zh-CN.md#凭据守卫)的局限说明已补充：正在运行的工具的实时进度（例如 `bash` 输出的流式显示）会在凭据保护介入之前显示在 TUI 中，并发送给 JSON 和 RPC 客户端；Pi 既不保存它，也不把它发送给模型。

## 0.0.11 — 2026-12-17

### 新增

- **已存储的凭据不再进入工具结果。** 在 Pi 把工具结果写入会话文件或发送给模型之前，Pi Models 现在会把其中出现的、存储在 `~/.pi/agent/auth.json` 里的每个秘密（OAuth 令牌、API 密钥、凭据自带环境变量中的秘密值，以及私钥部分，例如 Google AI Ultra 登录的 DPoP 密钥）替换为 `[redacted: <槽位> credential]`。打印 `auth.json` 的工具或 codemode 脚本不会再把凭据带进会话或模型上下文。该功能始终开启；覆盖范围见[凭据守卫](README.zh-CN.md#凭据守卫)。

## 0.0.10 — 2026-12-17

### 变更

- **每次更新后显示更新说明。** 更新后首次启动时，Pi 会像显示自身的 “What's New” 一样显示 Pi Models 的更新说明。更新会钉住版本（`npm:…@<版本>`），此前 Pi 会把每个新钉住的版本当作全新安装，只记录而不显示任何内容。通过 `pi install npm:…@<版本>` 进行的更新，会在下次于新会话中启动时显示一次被跳过的说明。

## 0.0.9 — 2026-12-17

### 修复

- API 密钥账号通过其 provider 自身的认证方式登录和解析：Cloudflare AI Gateway 的账号 ID、网关 ID 及其网关请求头，Workers AI 的账号 ID，以及 Vertex 和 Bedrock 的免密钥方式，现在都适用于新增账号。只使用该账号自己保存的凭据，绝不使用内置 provider 的环境变量。
- 账号的请求会以其 provider 自身的 ID 交给该 provider 的代码处理，因此 provider 特有的处理（Copilot 的请求头、OpenAI 的工具调用 ID、xAI 的推理内容、OpenRouter 的缓存）对每个账号都有效，回复仍计入该账号。
- 保存的密钥按 Pi 的方式解析（`$VAR` 或 `!command` 绝不会被当作字面密钥发送），写到一半的 `auth.json` 也不再导致账号丢失。
- 你或其他 Pi 进程对 `config.json` 所做的修改会被保留；定时器随会话停止。
- 当 Google 以 HTTP 400 `API_KEY_INVALID` 拒绝一把 Gemini 密钥时，轮询池会尝试下一把密钥，并在冷却期间优先使用其他密钥。
- `/reload` 会撤下从 `config.json` 中删除的账号，以及已关闭的账号功能或决策功能所注册的 provider，不再保留到 Pi 退出。
- 账号编号有空缺时，下一个账号的 `/login` 条目按其编号命名，不再与现有账号重名。
- 内置 provider 已登录时，账号通道在 `/model` 中排在它之后，不再与它并列。
- 以 Claude 订阅登录的 Anthropic 账号（如 `anthropic-sub-1`）现在也会显示 Pi 的警告：第三方工具中的用量计入付费的额外用量，按 token 计费，而不是你的套餐额度。Pi 只对自己的 `anthropic` provider 显示此警告，因此这些账号此前从未显示；`/settings` 中的 `warnings.anthropicExtraUsage` 可同时关闭两者。
- `auth.json` 监视器改为随会话启动，因此不启动会话的运行（如 `pi --list-models`）不再让它一直打开。
- 更新检查能读取 npm 12 的输出，并使用 Pi 的 `npmCommand` 设置。
- [卸载说明](README.zh-CN.md#卸载)现已说明如何从 `models.json` 中移除新增的 provider。若保留这些条目，卸载后 `pi auth check` 可能会失败。
- 无法解析或不是设置对象的 `config.json` 绝不会被覆盖：新账号先保存在内存中，直到文件修好，本次会话也保留其设置。
- OpenAI 和 Azure 账号只重放自己回复中的加密推理内容；内置账号和其他账号的回复被视为外部回复，这是 OpenAI 跨组织时的要求。
- 会话中后加入的账号会立即被先前的账号视为同一 provider；`auth.json` 监视器出错也不再停止账号刷新。
- 决策密钥池解析保存的密钥时与 Pi 完全一致（任意位置的 `$!` 和 `$$`、凭据自带的 `env`、空变量视为未设置）。
- 只能通过环境变量生效的账号登录方式（Bedrock 的凭据链）会被拒绝并给出明确提示，不再保存一个无法使用的账号。
- Anthropic 额外用量警告只在 TUI 中显示，与 Pi 自己的行为一致。
- `pi --pi-models-uninstall` 可在交互式 TUI 中完全移除 Pi Models：包登记、设置、这些账号在 `enabledModels`、`compaction.modelOverrides` 和 `modelThinkingLevels` 中的模型、它们在 `models.json` 中的 provider，以及它添加的登录。
- 以命令形式保存的决策 key（`!op read …`）也会被使用：由 Pi 解析，与 Pi 自己的请求一样。
- 持有订阅令牌（`sk-ant-oat…`）的 Anthropic API key 账号也会收到额外用量警告，与 Pi 自己的 provider 一致。
- 每个会话使用自己的 `auth.json` 监听器：同一进程中的两个 SDK 会话不再互相关闭对方的监听器。
- 尚未登录的账号不再让后续账号的模型在模型列表中排得更靠后。

## 0.0.8 — 2026-12-17

### 变更

- **通过 Pi 自己的 `/login` 添加和登录账号。** 登录某个 provider（及其同一类型的所有账号）后，`/login` 会在该 provider 名称下列出它的下一个账号，例如 `Google AI Ultra plan · account 2` 或 `DeepSeek · API key 2`。在该条目登录后，账号随即保存，并立即出现再下一个条目；`/logout` 会收回多余的条目。账号在 `/login` 中列在其 provider 名称之下（`Anthropic · Claude account 1`），内置 provider 保留自己的名称，不再显示为“(built-in, unused)”。
- **移除 `/models` 命令。** 用 `/model` 选择模型，用 `/scoped-models` 安排常用模型，在 `~/.pi/agent/pi-models/config.json` 中编辑设置。升级用 `pi install npm:@orbit-labs-ai/pi-models@<version>`，卸载用 `pi remove npm:@orbit-labs-ai/pi-models`。不再提供模型预设；已写入 `models.json` 的条目保持不变。
- `auth.json` 中名称符合账号格式（`<company>-<sub|api>-<n>`）且已登录的槽位，会在下次启动时成为账号，因此从另一台机器复制过来的 API 密钥账号可直接使用。
- Gemini Decision 1 默认把 Pi 的 `google` provider 的密钥与 `google-api-*` 一起放入密钥池（`decisions.slots` 为 `google, google-api-*`），因此通过 `/login` 登录的每个 Gemini API 密钥都会加入密钥池。
- 独立的 `~/.pi/agent/extensions/model-accounts.ts` 仍会自行注册其通道；Pi Models 会复制这些通道，因此删除该文件并执行 `/reload` 即可完成迁移。

## 0.0.7 — 2026-12-16

### 新增

- **多个 Google AI Ultra 账号。** `/models accounts add google sub [编号] [名称]`（以及 `google-ai-ultra sub`，或交互式 `/models accounts add` → `Google · AI Ultra subscription`）可将 Pi 内置的 `google-ai-ultra` provider 镜像为 `google-sub-1`、`google-sub-2` ……，每个通道在 `auth.json` 中使用独立的 OAuth + DPoP 凭据槽位，通过 `/login google-sub-1`、`/login google-sub-2` …… 分别登录，并排在 `google-api-*` 密钥之前。

## 0.0.6 — 2026-12-13

### 修复

- 开启 `update.check` 时，若在启动时的更新检查等待 npm 期间（最长 20 秒）执行 `/reload`、`/new`、`/resume` 或 `/fork`，更新提示会在旧会话的上下文上失败，Pi 的 TUI 随即以 "uncaughtException" 退出。现在若原会话已不在，就不再显示该提示。
- 在通过 SDK 嵌入、且没有初始化 Pi 主题的 Pi 中（例如 RPC 宿主），`/models settings` 会因 "Theme not initialized" 失败、什么也不显示：它在检查是否处于 TUI 之前就读取了设置列表的主题。现在在 TUI 之外直接列出设置，不再需要主题。
- 在 `/models accounts add` 的对话框中途退出时，会像命令输错一样显示用法警告；现在会静默结束。

### 变更

- `/models accounts edit` 和不带参数的 `/models accounts add` 现在也能在 RPC 客户端中使用（客户端负责应答 Pi 的编辑器、选择和输入对话框）；以前只能在 TUI 中使用。

## 0.0.5 — 2026-12-11

### 修复

- 在受信任的项目中，若 `.pi/settings.json` 有自己的 scoped 模型列表，`/models uninstall` 不再用项目的列表替换全局 `enabledModels`：现在只从全局列表中移除账号通道的模型，并说明项目列表中还剩几个。
- 在受信任的项目中，若 `.pi/settings.json` 有自己的 scoped 模型列表，`/models order` 会整理该列表并用它覆盖全局 `enabledModels`。现在它整理全局列表，并提示项目有自己的列表。
- 当 Pi 取消某个账号通道的 pi.dev 模型目录刷新时，它与同一 provider 其他通道共享的请求也会被一并取消，这些通道要到四小时后的下一次刷新才更新模型列表。现在只有在没有通道等待时才会结束该请求。
- `/models add` 和 `/models remove` 在请求确认前读取 `models.json`，确认后写回那份旧内容，因此期间由另一个 Pi 或编辑器做的修改会丢失。现在若文件已变化，它们不再写入，并提示重新执行命令。
- 没有任何 Gemini API 密钥时，Gemini Decision 1 的错误提示指向 Pi Metrics 的账号通道；现在改为提示 `/models accounts add google api`。

### 变更

- 添加、删除或编辑账号时，Pi Models 只注册有变化的 provider，因此操作更快。新账号在下次 `/reload` 之前排在 `/login` 列表末尾。

## 0.0.4 — 2026-12-11

此版本解决了 0.0.3 无法从 npm 下载的问题，插件行为不变。

## 0.0.3 — 2026-12-11

通过按需懒加载命令、预设、生命周期及决策分类传输模块，降低 Pi 启动耗时。

### 变更

- 将 `/models` 命令、模型预设、包生命周期及 Gemini Decision 1 请求传输模块改为按需懒加载，降低扩展冷启动耗时。

## 0.0.2 — 2026-12-11

每个 provider 的多个订阅和 API 密钥移入 Pi Models，并按合理的顺序列出，因此一台机器只需安装 Pi Models 即可使用。

### 新增

- **账号。** `/models accounts add <company> <sub|api> [number] [name]` 添加一个账号通道：它有自己的 provider（`anthropic-sub-2`、`google-api-3` ……）和 `auth.json` 槽位，通过内置 provider 自己的请求和登录方式提供该 provider 的模型。添加后立即注册；用 `/login <id>` 登录。`/models accounts` 列出每个通道的登录状态和位次，`remove` 和 `edit` 用于修改，`labels` 用于在 `/login` 中重命名内置 provider。
- **合理的顺序。** 通道按公司注册和列出，订阅在 API 密钥之前，再按编号排列。账号的模型在 `/model` 中显示账号名称，后面的账号排名更低，因此在 `/model` 中搜索以及模糊匹配 `--model` 时，同一模型的各账号按此顺序列出。
- **`/models order`** 整理 scoped 模型（`enabledModels`）：同一模型的账号排在一起，订阅在前，其他 provider 在中间，API 密钥在最后。它会先显示新顺序，并且只修改 `settings.json` 中的顺序。
- 新增设置 `accounts.enabled`。

### 变更

- Pi Models 首次启动时接管 Pi Metrics 0.0.19 及更早版本的账号通道：它们连同 `/login` 名称一起从 `~/.pi/agent/pi-metrics/config.json` 移到 Pi Models 的设置中，从此只有一个包注册这些通道。provider ID 和登录信息保持不变。
- `/models import` 也会接管独立的 `~/.pi/agent/extensions/model-accounts.ts`。
- `/models uninstall` 也会注销账号通道，并从 `enabledModels` 中移除它们的模型；登录信息保留在 `auth.json` 中。

### 说明

- Pi 中 `/model` 未过滤的 `all` 视图按 provider ID 排序，因此那里 `anthropic-api-1` 仍排在 `anthropic-sub-1` 之前；搜索、scoped 视图和 `Ctrl+P` 遵循上述顺序。

## 0.0.1 — 2026-12-11

首个版本：独立的 `google-decisions` 扩展和手写的 `models.json` 条目合并为一个 Pi 包。

### 新增

- **Gemini Decision 1 成为 Pi 的决策模型。** `google-decisions/gemini-decision-1` 通过 Google 的 Decisions API（`POST /v1beta/decisions`）为 codemode 的 `models.classify()` 和 `ctx.modelRegistry.classify()` 回答是／否、选择和评分问题，支持图片输入，token 用量按每百万输入 token 0.10 美元计价。
- **一个池子容纳你的 Gemini 密钥。** 请求在 `decisions.slots` 匹配的 `auth.json` 槽位（默认 `google-api-*`，即 Pi Metrics 的账号通道）及本 provider 自己的 `/login` 槽位的 API 密钥之间轮转，然后依次回退到 `google` 槽位和 `GEMINI_API_KEY`。遇到限流、密钥被拒或连接失败时，轮询池会尝试下一把密钥，并优先使用其他密钥；换密钥也无法解决的错误会立刻停止。
- **模型预设。** `/models add claude-mythos-5-2 <provider>` 把经过核对的 Claude Mythos 5.2 条目（1M 上下文、128K 输出、每百万 token 8 / 40 美元、拒答时回退到 Claude Opus 5）写入 `models.json` 中的某个 Anthropic provider，例如 `anthropic-sub-1`；`/models remove` 将其删除，`/models show` 打印它。写入是原子的，保留文件权限和符号链接；含注释的文件会被拒绝；Pi 不接受结果时会撤销修改。
- **`/models`**：状态、预设、设置面板（`decisions.enabled`、`decisions.slots`、`decisions.timeoutSec`、`update.check`）、用于接管 `~/.pi/agent/extensions/google-decisions.ts` 的 `/models import`、`/models update` 和 `/models uninstall`。

### 说明

- 从独立扩展迁移：安装本包并执行 `/models import`。provider 和模型 ID 保持不变，脚本可继续使用；在此之前 Pi Models 会把该 provider 留给原文件，并在启动时提示。
- `models.json` 中已有且与预设一致的条目会被识别为已添加，无需导入。
