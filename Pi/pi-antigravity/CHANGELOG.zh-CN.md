# 更新日志

[English](./CHANGELOG.md) | 简体中文

## 0.1.13 — 2027-01-01

- **支持 `acp.mode = always-proceed`，让 Swarm 与编排工作流免人工批准运行。** 选中 `always-proceed`（支持别名 `bypass` / `yolo`）后，AGY 编排进程会带上 `--dangerously-skip-permissions` 启动，协议模式自动映射为 `auto`，并在前台与后台 Swarm 子代理中自动放行所有非计划模式的工具授权请求，不再弹出交互确认框。切换模式时会重建编排进程，避免权限标记跨模式残留，且 `/plan` 仍保持审阅保护。

## 0.1.12 — 2026-12-29

- **Gemini 使用 Pi 工具时不再每次都要授权。** 在 0.1.11 中，每次调用 Pi 工具都会弹出“AGY permission”对话框；在 `pi -p`、JSON 和 RPC 模式下则直接被拒绝，普通的一轮对话在第一次调用工具时就停住了。现在 Pi 自己的工具在所有模式下都会放行，它们仍遵循 Pi 的权限规则。
- **没有终端时，AGY 又能读取和编辑文件了。** 在 0.1.11 中，Pi 还会拒绝 AGY 自带工具的读取、编辑、搜索和思考请求。现在 `accept-edits` 和 `auto` 会重新批准这些请求，除非 AGY 的某条规则、保护机制或钩子要求确认该操作。
- 没有终端时，Pi 按当前对话的权限模式决定是否批准请求。以前，默认模式允许的读取或编辑，在 `/plan` 工作流中也可能被批准。
- 授权对话框还会显示 AGY 询问的具体原因，例如命中了哪条规则。
- 回答 AGY 的提问时，提交前显示的是你所选选项的文字。过去显示的是它背后的编号。

## 0.1.11 — 2026-12-29

### Swarm 与子代理

- **对话里看得出谁在对谁说话。** 运行 Swarm 或 AGY 启动子代理时，每条消息都写明发送者和接收者，并注明角色、模型和任务，例如 `coordinator → parser`、`parser → coordinator`、`you → coordinator`。代理发言之前做了什么，合并成一行，点一下展开。重新打开会话后看到的内容一样；这些内容不会发给任何模型。
- **随时看到每个代理在做什么。** 输入框上方显示谁在工作、等待、需要授权、已完成或已失败，各自正在做什么，以及最新一条消息，32 列宽就能用。
- **用 `/agy activity` 查看全部经过。** 代理说过和做过的事都在里面，包括每次调用的参数和结果，并实时更新。`/agy activity @parser` 打开一个代理，`/agy activity #12` 打开一条消息。输入框下方那一行里，Swarm 也有一个入口。
- **正在工作的 Swarm 不会再因为协调器没说话而被取消。** 子代理的步骤和消息、仍在运行的命令，以及十分钟以内的长回答，都算有活动。所有代理都没有动静时，Pi 会在时限过半时提醒你。
- **结束了的 Swarm 不再占着会话。** 以前只要剩下一个空闲的子代理，或 Swarm 已随 Pi 一起结束，你的每条消息仍会交给 AGY 自己的提示词和工具处理，直到你运行 `/agy swarm close`。即使协调器先让子代理退出，再写总结，对话末尾的卡片、`/agy activity` 和 `/agy swarm status` 也会一致显示谁已完成。只有工作中途被打断的代理才标为 `stopped`。
- **用 Homebrew 安装的 `tmux` 也能在 Pi 旁打开 Swarm 看板。** Rex 不知道你的 shell 里的 `PATH`，所以在 Mac 上，看板、`/agy tasks` 和 `/agy subagents` 的窗格以前打不开。现在也能找到 `TMUX_TMPDIR` 下的 tmux 套接字。请在窗格里回答 AGY 的初始设置问题，每个账号一次。看板、任务列表、代理列表和 `/agy diff` 最多等你五分钟，等你完成设置或决定是否信任当前文件夹后自动打开。
- 用 `/tree` 切换分支后，Swarm 会继续运行并送达报告。打开其他会话期间，子代理的用量照常计入；任务里引用的对话 ID 不再被当成一个代理。

### 命令

- **用 `/agy run <command>` 启动 AGY 提供的任何命令：** 你自己的技能、插件带来的技能和新的工作流，名称可以补全。`/agy commands` 列出全部命令和 AGY 的说明：搜索、选中，再在输入框里补上任务。`/agy skills` 也打开这个列表，不再只列文件夹名。
- **AGY 命令始终作为命令执行。** `/agy swarm` 等命令现在可以用作会话的第一条消息，按过 `Esc` 之后、旁边有其他扩展的隐藏消息时也照常执行。以前，命令可能变成普通文字发给模型，隐藏消息也可能启动别的工作流。
- **命令会排队。** Pi 正在工作或压缩会话时输入的命令（例如 `/agy goal`），等 Pi 空闲后依次执行，使用输入时提示的账号和模型。以前它会作为文字插入正在进行的一轮。按 `Esc` 会撤回等待中的命令，并告诉你撤回了哪些。
- **报告适应各种窗口。** `/agy status`、`accounts`、`usage`、`models`、`context` 和 `orchestrator` 在面板中打开，从手机到宽屏都能正常阅读，百分比、价格和对话 ID 都完整显示。`/agy changelog` 等长文本可以读到末尾，以前只显示前 40 行。
- AGY 没有提供的命令不会白白消耗一轮：Pi 会列出它提供了哪些。
- `/agy grill-me` 等工作流向你提问时，无论是选择还是输入，回答都会发给这个工作流，并且先于下一条排队的命令。
- `/agy status` 显示当前账号的对话数据库占用多少空间，以及如何预览清理范围。`/agy help` 会说明在哪里能找到 `/config` 等 AGY 自己的界面。

### 提问与授权

- **在 Pi 里回答 AGY 的表单。** AGY 或子代理提问时会打开表单：核对默认值，修改答案，然后提交。答案直接交回提问的对话，不会多发一条聊天消息。较长的选项会完整保留，以前提交的答案会被截短。
- **看清楚再授权。** 授权请求会显示经 AGY 钩子处理后的参数、完整的文件修改，以及 AGY 实际提供的选项。读到末尾后才能批准，按 `Esc` 不会授予任何权限。
- **打字时不会误答。** 如果对话框在你打字时弹出，在按键和点击停顿半秒之前，它只响应 `Esc`。以前碰巧按下的 `Enter` 会选中第一项。
- 多个请求依次显示，等你答复的时间不算空闲。协调器的一轮结束后，子代理的请求仍然保留；以前它会消失，并被当作拒绝。
- 移除账号或删除本地数据前，即使屏幕较矮，也能先看完账号名称和目录路径，再决定是否同意。

### 对话轮次

- **`agy` 卡死时会自动更换进程，无需重启 Pi。** 以前后面的每条消息都会发给同一个没有响应的进程。`/new`、`/resume`、`/tree` 和 `/fork` 也不再最多卡住 20 秒。
- **一轮进行中切换模型或思考强度，立即生效**：从正在运行的工具返回结果时开始。Pi 自身提示词的改动也在同一时刻送达 AGY。以前要等到下一轮，或者一直不生效。
- 你在一轮进行中发送的消息，即使 AGY 恰好在那一刻退出或拒收，也不会丢失，会随下一条消息一起发出。
- 带有 Pi Rich Content `[Reply #1]` 标签的消息，会等引文和批注附好再发出，AGY 正在工作时也一样。
- AGY 连续多次读取文件或看板时，这些调用合并成一行，可以展开。文件修改、命令、artifact 和失败的调用仍各占一张卡片。
- 展开的卡片会显示会话中保存的全部文字，以前只显示前 120 行。一轮超过 200 个步骤时，对话会注明省略了多少。
- AGY 预告了却没有执行的调用，不再留下卡片，也不再拖住这一轮。在同一条消息里开始又结束的调用会保留输出，仍在运行的调用不再显示为已完成。

### 费用和文件

- API 等价费用采用 Pi 中同一对话模型的价格，例如 Gemini 3.5 Flash、Claude Opus 5.6 和 Sonnet 5.6，不再被其他服务商或图像模型的价格替代。
- 额度用尽且 AGY 给出重置时间时，Pi 不再重试；短暂的限流仍会重试。
- AGY 发来的图片不再让会话文件按原大小膨胀，Pi 只保存类型和大小。
- `sessions.json` 更小，写入更快：保存了 736 个对话时，一次改动从 16 毫秒降到 4 毫秒。
- 同时启动的多个 Pi 窗口每天合计只运行一次 `agy update`，不再各运行一次。
- 恢复会话时，损坏的用量记录不再盖掉有效的记录。

### Orbit 插件共有的变化

- **设置面板适应各种窗口。** 从 32 列 × 10 行起，`/agy settings` 和 `/agy help` 都能完整使用，键盘、鼠标、触屏都可以操作。按 Enter 或点一下，就能切换开关或列出选项；按 `→` 查看说明和完整的值；需要手动输入的值，会连同命令一起放进输入框。显示不全的选项会先展开，看过全文才能选。
- **更新。** 插件的更新命令会先列出各插件的主要变化。说明较长时，可以点 **All notes** 或按 `v` 阅读全文，再决定是否更新。更新后的第一个新会话会显示上个版本以来的变化，只显示一次，无论你用的是 `/agy update`、`pi update`，还是带版本号的 `pi install`。`/agy update` 会一并更新另一份副本（例如装在项目里的那份），版本更高的那份保持不变，结果在 Pi 重载后显示。使用 Orbit in Pi 时，`update.check` 会检查整合包的新版本，以前开了也不起作用。把多个插件锁定到同一新版本时，共有的更新说明只显示一次。
- **卸载。** 如果 Pi Antigravity 既单独安装，又包含在 Orbit in Pi 里，`/agy uninstall` 只移除正在使用的那一份，设置和数据留给另一份。从本地文件夹或用 `pi -e` 加载的副本，不会再误删同名的 npm 安装。确认期间重新登录过的账号会保持登录。窗口较矮时，可以先把确认内容翻到末尾，再按 Enter 同意，更新时也一样。
- **Rex 重启后。** `/agy swarm board` 看板会用原来的账号和对话恢复，不会重启代理，也不会替换你已开始使用的 shell。
- **Rex 窗格。** 窗格打开快了约 60 毫秒；即使你把之前的窗格移到了别的标签页，新窗格也会开在 Pi 旁边。Rex 退出时关闭窗格，不会再启动第二个 Rex 服务、接管你的会话。
- **启动更快。** npm 包里的代码已提前编译，Pi 启动和重载都更快，安装后的第一次启动最明显。
- **退出 Pi。** 即使 `rex` 或 `agy` 不再响应，Pi 退出时也只等所有 Orbit 插件两秒。以前，AGY 的窗格开着时，Pi 可能停在那里 20 秒以上。

## 0.1.0 — 2026-12-24

### 新增

- 开启 `commands.native` 后，在 `/usage` 后输入空格并按 Tab，即可补全 `all` 或账号 ID。
- 在 `/agy settings` 中或通过 `/agy set` 将 `acp.mode` 改为 `default` 时，如果 AGY 仍会跳过权限提示，Pi 会发出警告。

### 变更

- 使用 `/agy mode plan` 这样的简写命令后，现在会显示改动的设置：`acp.mode = plan`。
- `/agy login` 仍然可用。要查看可选账号，请输入 `/agy accounts login`，再按空格。
- `/agy usage` 的额度条和百分比现在会对齐，方便比较各账号的余量。
- `/agy` 的帮助、设置、更新和卸载提示现在与其他 Orbit 软件包使用相同的措辞和布局。
- 编辑卡片显示修改前后的文本。如果 AGY 只提供统一差异格式（unified diff）的补丁，卡片不再显示这段修改。

### 修复

- 加载或卸载 Pi Antigravity 时，不再改动其他包的数据目录，即使那些包已卸载。
- 即使 AGY 在启动时就发来了命令列表，或你切换了模式，`/agy commands` 也会显示当前对话可用的命令。
- Pi 等待验证码时，取消登录或退出 AGY 即可立即重新登录。登录取消或失败时，不再删除移除账号或卸载时保留的对话。
- 编辑账号时会保留 `config.json` 中无法识别的条目和额外字段。如果另一个窗口已更改同一账号，当前编辑会停止，不会覆盖对方的更改。
- 移除账号和执行 `/agy uninstall` 时，只删除你确认过的账号目录，不再删除期间新增或替换的目录。
- 即使 AGY 只保存了部分步骤，Pi Metrics 也会统计完整用量，包括 `/agy btw` 的提问。稍后写入的步骤不会重复计算。
- 两个 Pi 窗口打开同一会话时，不再互相覆盖用量记录。不同账号即使对话 ID 相同，也会分别统计用量。
- 暂时无法读取文件时，不再丢失会话绑定或待上报的用量。损坏的 `sessions.json` 会另存为 `sessions.json.damaged`。
- 即使 Pi 正在等待最终用量，按 Esc 也能立即停止回复。
- 关闭会话时会取消尚未打开的面板和网页。如果 Rex 暂时无法关闭面板，Pi 会保留记录，下次关闭时重试。
- AGY 退出后，它启动的辅助进程也会停止，即使它们忽略了第一次停止请求。
- Swarm 结束后，编辑器上方的 Swarm 状态行会立即消失。

## 0.0.24 — 2026-12-22

### 安全

- **权限对话框会显示完整命令。** 过去命令在约 190 个字符处被截断，且没有任何提示，因此像 `; rm -rf ~/Documents` 这样的结尾可能在没看到的情况下就被批准。现在屏幕放不下的请求会分段显示，“Read on”（继续阅读）排在“Allow”之前。每一处编辑都会显示，并注明省略了多少行。
- 不显示任何内容或会改变文字方向的字符，会在对话框中直接写出来，例如 `\u{1b}`，因此无法隐藏命令的任何部分。
- **`/logout` 会从这台电脑上删除该账户的 Google 登录**，并结束使用它的 AGY 进程。过去只有 Pi 忘记了账户：登录信息仍留在磁盘上，正在运行的进程也保持登录。

### 修复

- **Pi 不再因为某一轮 AGY 读取量大而压缩会话。** `/agy boost`、`goal` 或 `swarm` 的一轮中，如果各步骤合计读取超过一百万 token（例如 12 步、每步 90,000），Pi 会把总和当成上下文已满，并用摘要替换历史。真正装满的上下文仍会压缩。
- **压缩之后，仍在运行的 Swarm 的报告照常送达**，无论压缩由 Pi 还是由你发起。过去报告会丢失，且没有任何提示。
- **在工具运行期间切换账户时，由新选的账户继续。** 过去这一轮仍使用原账户及其额度，token 被计算两次，模型还会被要求重新执行之前的每一条提示词。现在新选的账户会带着工具的结果接手，两个账户都保留各自的会话，切换回来时也一样。
- **AGY 重新从服务商缓存中读取上下文。** MCP 服务器连接完成后，Pi 的提示词会发生变化，AGY 因此会重新读取整个上下文：每个会话的第二条提示词时一次，每次重启后最多两次。以 Gemini Carbon 的 200,000 token 计算，按 API 价格是 0.80 美元，而不是 0.04 美元。现在会话始终保留它开始时的提示词，之后的变化随下一条消息送达。
- **切换模型、执行 `/compact` 或 `/tree` 之后，AGY 会话得到的历史包含图片。** 过去图片会消失，且没有任何提示。现在最新的图片会一并送达，最多 10 张、合计 10 MB，其余每张都会留下说明。历史需要缩短时，模型还会得到保存全部文字的文件路径。
- **按 Esc 会立即结束运行，即使 AGY 还在打开会话。** 过去可能需要长达 40 秒，而且最后显示为错误。
- 在其他模型的工具运行期间选择 Antigravity 模型，不再以 “No user message to send to Antigravity” 结束运行。在一轮进行中发送消息之后，也可能出现同样的错误。
- AGY 已经保存的内容不再重复发送。过去每次按 Esc 之后，交接的历史（最多 150 kB）都会再次发送，每次自动重试也会让同一条提示词在会话中多出现一次。AGY 没有保存的内容仍会发送。
- `/fork` 和 `/clone` 继承的用量只计一次，不再向 Pi Metrics 重复报告；`/fork` 之后的第一条提示词也不再重复新会话已有的历史。
- 在两个打开的 Pi 窗口中分别添加账户时，两个账户都会保留。过去第二次登录会替换第一次的登录。
- `/agy btw` 会向 Pi Metrics 报告用量，并可按 Esc 停止。过去它看起来不花费任何用量，也无法停止。
- Swarm 工作者的用量计入实际运行它们的账户，而不是已经不存在的 `antigravity`。
- AGY 加载长会话超过 20 秒时，其中的旧消息不再显示为新回复。
- agy 被杀掉时留下的未完成步骤，不再让之后所有步骤都失去精确用量。
- 已不存在的账户的日志会被删除。
- 更新或卸载期间（等待确认或 npm 运行时），另一个 Pi 会话对软件包的修改过去可能被覆盖，现在会保留。如果 Pi Antigravity 自身的注册信息在此期间有变，会提示重新执行命令。

### 变更

- 切换到 Antigravity 模型后的提示会说明模型能得到会话的哪些内容，不再承诺“无缝”交接。

### 说明

- 使用指南说明了 Pi Antigravity 会对发给 AGY 的提示词做哪些调整，以及调整的原因。进程日志由 `agy` 自行写入，插件不会对其脱敏。

## 0.0.23 — 2026-12-22

### 新增

- **AGY 模型可以使用 codemode 脚本无法调用的工具**，例如 Pi Rich Content 的 `artifact`，它会在聊天旁显示可交互的页面。过去只把 `codemode` 交给 AGY，因此它的模型无从使用这类工具。哪些工具属于此类由 Pi 自己的列表决定；增减这类工具时，会话会保留它的 AGY 对话。其他工具仍然都经由 `codemode` 调用。

## 0.0.22 — 2026-12-22

### 修复

- **AGY 暂时打不开对话时，会话不再丢失它的 AGY 对话。** 过去 AGY 需要重新打开对话时（例如重启 Pi 之后），只要出错或等待超过 20 秒（网络较慢、其他进程占用对话数据库），Pi Antigravity 就会直接新开一个对话，且不作提示。模型此后只能依据历史摘录工作，上下文也完全无法命中服务商缓存。现在会按 AGY 的要求改用加载方式打开；仍然失败时，本轮不会发送，由 Pi 自动重试。只有 AGY 已经没有该对话，或连续三轮都无法打开时，才会换成新对话，并在会话记录中说明。
- **更新 Pi 不再让会话丢失它的 AGY 对话。** 更新可能改变 `codemode` 工具的描述（其中写有已安装 Pi 版本的文件路径），而过去任何描述变化都会让 Pi Antigravity 新开对话，且最多只带 150 kB 历史。AGY 每次打开对话都会重新读取工具，因此现在原对话会完整地继续。更新后的首次请求仍会重新读取上下文，因为排在它前面的工具变了。只有载体指令变化时才需要新开对话，因为 AGY 从对话开始就固定使用这些指令。
- AGY 关闭的会话会重新打开，不再被新对话替换。过去如果发送提示词时才发现会话已关闭，之后每一轮都会因 `Session not found` 失败。

## 0.0.21 — 2026-12-22

### 修复

- **每台机器上都能看到新模型。** 模型列表过去用独立 agy 的登录身份读取。在没有该登录的机器上，会一直停留在旧版 agy 的列表，`gemini-helium` 会被当作未知模型。现在使用 Pi 的 Antigravity 账号中第一个已登录的账号读取。`pi -p` 和 `pi --list-models` 在后台刷新完成之前就会退出，因此 agy 更新后它们会等待一次新列表。
- 子代理的卡片重新显示代理名称和任务：AGY 1.6 更改了相应参数的名称。命令卡片显示实际命令，失败的调用会说明原因。
- Swarm 不再用 `🐝 Swarm 0 working · 0 waiting` 填满会话记录，此前记录的会话也不再显示这些行。

## 0.0.20 — 2026-12-22

### 修复

- **用 Antigravity 模型执行 `/compact` 时保留整个会话。** AGY 会在约 190 kB 处截断单条消息，而 Pi 并不知情。Pi 用一条消息请求摘要，指令放在末尾，因此在长会话中，模型既看不到指令，也看不到会话的大部分内容，Pi 却用只覆盖开头的摘要替换了全部内容。现在这类请求的开头部分放进它自己的 AGY 会话的系统提示词，后者可完整接收 900 kB。
- **切换到 Antigravity 模型时保留会话。** AGY 会话若没有见过此前的历史，或其他模型在此期间完成的轮次，过去最多只能得到 24,000 个字符。现在最多可得到 150 kB，其中最近的工具调用和结果保留更多细节。
- **长提示词保留结尾。** 粘贴超过 190 kB 的日志时，提示词的结尾会丢失，而问题通常就在那里。现在这类提示词，以及轮次运行中发送的消息，会以开头加结尾的形式送达，并附上保存全文的文件路径。
- AGY 自己的 agent 出错时，该轮次以错误结束。此前它会像正常回答一样结束，正文就是错误信息。

### 变更

- **不超过 48 kB 的工具结果完整送达模型。** 此前会被截成 10 kB 的预览，读取一个源文件需要多次请求，或者模型在缺少中间内容的情况下继续工作。更长的结果显示 48 kB 的开头和结尾，失败脚本末尾的报错始终可见。AGY 只在错误字段中接收长结果，因此会告诉模型以结果的第一行（`Script completed`）为准；带图片的结果仍以 10 kB 为限。
- 更新后，已有 AGY 会话的 Pi 会话在下一条提示词时会开启新的 AGY 会话，因为给模型的指令有变化。新会话会按上述方式得到历史。

## 0.0.19 — 2026-12-22

### 修复

- **空闲时 Pi 重新为其他模型的提示词缓存保活。** Pi Antigravity 过去在每个会话中都监听 Pi 的 `turn_end` 事件，即使没有使用 Antigravity 模型。只要有扩展处理该事件，会话中一旦出现压缩摘要或扩展写入的消息，Pi 就会停止在两次运行之间刷新提示词缓存，且不作任何提示（[earendil-works/pi#10956](https://github.com/earendil-works/pi/issues/10956)）。空闲五分钟后的下一条提示词因此要为整个上下文重新付费。现在 AGY 的工具卡片在下一轮开始、压缩开始或运行结束时写入，在会话记录中的位置不变。
- **账号登录续期时不再弹出钥匙串对话框。** 距上次续期超过一小时后启动时，agy 会续期账号的令牌。此前 macOS 会弹窗提示找不到钥匙串，agy 要等五秒才改用账号自己的令牌文件。现在它直接使用该文件。自带钥匙串的账号目录保持不变。
- **Gemini Helium 按自己的价格计费。** 此前按 Neon 的价格计费，是实际价格的两倍（实际为每百万 token 输入 $1.50、输出 $7.50、缓存 $0.075）；Pi Metrics 还会把它的回复列在另一个名称 `gemini-4-helium` 下。会话中已保存的费用不变。
- 恢复会话或 AGY 进程重启后，会话记录中不再出现 `AGY mode → accept-edits`。只有 AGY 自己切换模式时才会显示。

### 变更

- **面向 AGY 1.6.1。** 离线模型列表加入了 Gemini Helium，并使用 Google 当前的名称；`/agy orchestrator` 提供您的账号实际拥有的 Orchestrator，例如 Neon 和 Carbon（Google 已不再列出 Argon）。为 Orchestrator 选择执行者时，首选推荐是 Helium。
- 自 2027 年 1 月 12 日起，Google 对写入 Gemini 4 模型缓存的 token 按输入价格的 1.25 倍计费（[公告](https://aistudio.google.com/docs/caching)）。API 等价费用从当天起按此计算。

## 0.0.18 — 2026-12-18

### 修复

- SQLite 延迟写入的步骤不再跨重载重复计量。修复子任务迟到、上下文失效和多行配额描述的处理。
- 系统提示变化后，已被回收的 ACP 会话能携带历史恢复。桥接断开时，排队补充的指令可与工具图片和文本一并送达。讨论摘要或命令不会截断历史，切换分支会清理旧队列。
- 命令、刷新后的模型、上下文窗口和辅助服务跟随所选账号。删除账号时保留其他窗口新增的账号；关闭窗格时释放共享布局位置。
- 仅 codemode 模式下，缺少 codemode 时不开放其他工具。拒绝归属不明的调用，及时结束迟到的调用，原生任务运行时暂停空闲计时。已取消或已切换会话的授权对话框不能再批准请求。诊断记录遮盖常见凭据格式，帧限制按每行 UTF-8 字节计算。

## 0.0.17 — 2026-12-17

### 修复

- 长时间运行的 Pi 工具调用（例如耗时超过 3 分钟的 `codemode` 命令）不再触发 AGY 默认的 3 分钟 MCP 超时并在结束后报错 `No user message to send to Antigravity.`。strict 承载进程的 `mcp_config.json` 现会将 `timeoutSeconds` 设为 1800（与 MCP 桥接器的 30 分钟挂起窗口对齐）；即使 MCP 连接在 Pi 执行工具期间仍发生断开或超时，桥接器也会立即停止失步的 AGY 轮次以避免后台反复空转重试，工具完成后会自动携带结果在原 Antigravity 会话上继续运行。

## 0.0.16 — 2026-12-17

### 亮点

- **跟随 agy 更新。** `agy update` 会原地重写 agy 可执行文件，此前已预热的 AGY 进程会一直运行旧版本，直到 Pi 重启。现在空闲进程会在下一轮被替换，正在运行的轮次先完成，仍在报告工作的编排进程（Swarm、Boost）会保留到它安静两分钟之后；其他版本缓存的模型列表会被重新读取。`agy.update`（默认开启）会在 Pi 以终端界面启动时每天最多运行一次 agy 自带的更新程序，让每台机器都跟上 Google 的发布；`/agy status` 会显示已安装的版本以及仍在旧版本上的进程。
- **首轮更快。** 会话开始时预热的承载进程现在会通过 `session/list`（不会打开会话）启动 AGY 后端（登录、令牌刷新、模型列表）；此前首轮要等待这一过程，其中包括隔离账户登录时遇到的 5 秒钥匙串超时。
- **每个 AGY 步骤准确计费一次。** 已结束的轮次在 SQLite 步骤合计少于 AGY 自己对该轮的计数时，最多等待 3 秒。如果仍需使用 AGY 的计数，SQLite 之后出现的、已被覆盖的步骤会被识别出来，而不会作为轮外用量再次计费。print、JSON 与 RPC 运行会在结束前报告 `/boost`、`/teamwork`、子代理和工作流中各代理的工作。
- **为 Pi Metrics 提供额度。** AGY 工作之后会用 `agy usage` 读取账户额度（不调用模型，每个账户每分钟最多一次），并报告给 Pi Metrics 0.0.26 及更高版本，由它显示剩余额度和本会话的用量。`/agy usage` 会按 AGY 报告的精度显示剩余额度。`quota.track` 可关闭此功能。
- **每次更新后显示更新说明。** 更新后首次启动时，Pi 会像显示自身的 “What's New” 一样显示 Pi Antigravity 的更新说明，更新钉住了新版本时也一样；`/agy update` 在确认前列出自已安装版本以来的变化。

### 变更

- **只面向最新的 agy。** 为 1.5.28 之前的 agy 准备的、自带 Pi 提示词的承载进程（每个提示词一个）已删除，AGY 在 ACP 名称之外附带发送的 snake_case 能力名称也不再读取。无法按会话追加 Pi 提示词的 agy 现在会让该轮失败，并提示运行 `agy update`（不会改用 AGY 自己的提示词和工具），下一轮即使用更新后的版本。`/agy status` 不再标注 “prompt per session”，所有受支持的 agy 都具备这一能力。

### 说明

- AGY 1.5.31 与 1.5.32 在两个 profile 上都通过 ACP 提供 `/usage`；`/agy usage` 和 `/agy context` 已经能在不进行会话轮次的情况下读取相同的计数。
- 新设置：`agy.update` 与 `quota.track`（环境变量：`PI_ANTIGRAVITY_AGY_UPDATE`、`PI_ANTIGRAVITY_QUOTA_TRACK`）。新文件：`~/.pi/agent/pi-antigravity/agy-update.json`，记录上次运行 `agy update` 的时间以及更新前后的版本。

## 0.0.15 — 2026-12-17

### 变更

- **不再隐式注册无编号的 `antigravity` provider，账户编号从 `1` 开始。** Pi Antigravity 不再把独立 `agy` CLI 的 `~/.gemini` 登录永久注册为不可移除的 `antigravity` provider；Pi 中的每个 Antigravity 账户都统一通过 `/login` 与 `/logout` 在各自隔离的 `HOME` 中管理，编号从 `antigravity-1`、`antigravity-2` 依次递增。各账户仍会从 `~/.gemini` 链接共享自定义配置（`GEMINI.md`、`AGENTS.md`、`config`），`/agy uninstall` 也会继续清理旧版 `antigravity/*` 模型项。

## 0.0.14 — 2026-12-17

### 变更

- **默认只有一个斜杠命令。** `commands.native` 现在默认关闭：Pi Antigravity 只注册 `/agy`，AGY 的命令以 `/agy swarm`、`/agy boost`、`/agy goal`、`/agy plan` 等形式运行，并提供补全。执行 `/agy set commands.native on` 可恢复 `/swarm`、`/boost`、`/teamwork`、`/goal`、`/grill-me`、`/browser`、`/learn`、`/schedule`、`/plan`、`/btw`、`/diff`、`/artifact` 和 `/usage`。
- **完整的 `/agy uninstall`。** 卸载时先停止本包的进程，再注销本包；若 Pi 未能记录注销则停止，因此设置写入失败时，绝不会出现本包仍已登记、数据却已删除的情况，npm 也绝不会删除仍在运行的 worker 所用的文件。卸载还会把指向 Antigravity 模型的默认模型改为你的 scoped models 中第一个其他模型，通过 Pi 自带的 `pi auth logout` 从 `auth.json` 中退出新增账号，删除新增账号的主目录（其中有 OAuth 令牌和对话）前先询问，并且在无法停止 AGY 进程时不删除任何文件。
- **Rex 中 Pi 旁只有一列窗格。** AGY 的窗格会加入 Pi Background Task 和 Pi Metrics 的窗格组成的那一列，而不是再次拆分 Pi 的窗格，三个包也会依次修改布局：此前三者一起会让 Pi 只剩约五分之一的窗口。

### 安全

- AGY 的文本（回复、工具输出、标题、确认对话框、Swarm 标题和成员名）进入终端前会去除转义序列，超长输出保留开头和结尾各 16 KB。
- 权限请求不再因标题而被自动批准，并优先选择仅本次批准而非“始终”批准。
- Swarm 网页和指标 sidecar 现在需要每次启动生成的令牌，只有 Pi 打开的页面才带有它；此前任何本地进程或找到端口的网页都能通过它们向 AGY 对话发送消息。
- MCP 桥会拒绝来自没有活动回合的对话（`/agy btw` 分支、迟到的调用）的工具调用，不再把它们放进另一个对话的回合中执行。
- 溢出保护会保存真实的工具输出，不再相信输出内容中写的 `[Full output: …]` 路径。

### 修复

- 带有粘贴附件（Pi Rich Content 的 `[Image #1]` 标记）的 steer 会交给 Pi 的下一轮，而不是正在运行的 AGY 回合；此前 AGY 只收到标记文字，或附件被遗留。
- 0.0.13 及更早版本保存的条目在显示时会去掉 AGY 的终端转义序列，此前它们可能隐藏命令的一部分。
- 会话开始时预热的 carrier 会带上 codemode 的工具；codemode 由 Pi 的 MCP 扩展在各包加载之后才开启。
- 模型目录刷新、登录、每日更新检查、定时器或 ACP 数据流出错，或在 `/new`、`/resume`、`/fork`、`/reload` 之后才完成时，Pi 不再崩溃（`This extension ctx is stale…`）。
- 回合之间到达的回复和暂存的界面条目会进入它们所属的会话，而不是当前会话。
- 在其他 provider 的回合中排队的 `/boost` 或 `/swarm`，以及在 AGY 提问对话框中输入的回答，会在 Pi 空闲后发送；按 Esc 则丢弃。
- 使用 `/tree`（或连按两次 Esc）后，下一个 AGY 回合会基于当前分支新开对话，不再延续被放弃的分支。
- 两个 Pi 进程不再丢失或重复对方的 AGY 绑定，待上报的用量也不会在进程之间丢失。
- 权限确认和提问对话框显示的 AGY 文本不再含终端控制序列（命令中被隐藏的部分不会再被不知情地批准）；`config.json` 无法解析时修改设置会报告问题，而不是让 Pi 退出。
- 从 0.0.13 执行 `pi update` 并 `/reload` 后，旧版本的运行时会在新运行时启动前停止，新运行时不会再被遗弃。
- `pi remove`（或停用本包）并 `/reload` 后，AGY 进程、桥和 sidecar 会在 15 秒内停止，不再一直运行到 Pi 退出；`pi update` 并 `/reload` 后，新版本会启动全新的运行时。
- 新增账号的预热会话不再使用默认账号的提示词和工具。
- `session/prompt` 的应答为 `null` 时，回合会以错误结束，不再当作一次回复。
- tmux 视图按精确的会话名定位，绝不向不是 AGY 提示符的画面输入，第二个显示同一对话的 Pi 也不再关掉第一个 Pi 的视图。
- 无法解析的 AGY `settings.json` 或 Pi Antigravity `config.json` 绝不会被覆盖。
- `/agy btw` 现在可用；此前旁支提问只能通过顶层的 `/btw` 使用。
- `/agy` 下的 AGY 提示命令会原样保留你的文本，不再把换行和空格压缩为单个空格。
- 更新检查能读取 npm 12 的输出，使用 Pi 的 `npmCommand` 设置，在 agent 目录中运行，且每天最多一次。
- `/agy uninstall` 还会移除 Antigravity 模型的单模型思考等级；无法停止 AGY 进程时不做任何更改，因此重启后可以再次执行。
- `/agy update` 使用 Pi 的 `npmCommand` 设置；离线启动不再占用当天的更新检查。
- 全新安装后第一个 AGY 会话绑定能被保存；此前在数据目录存在之前，每次写入绑定都会失败。
- 在 `/new`、`/resume` 或 `/fork` 之后退出或重载，仍会关闭 AGY 的分屏和 tmux 视图。
- `/agy btw` 旁支问题不能再运行 Pi 工具；`session/prompt` 返回无法识别的结构时，本轮以错误结束。
- 在第一个 AGY 轮次之前执行的 `/tree` 同样会让下一个 AGY 轮次从当前分支开始；`/agy swarm` 保留任务文本中的换行。
- `/agy uninstall` 只对真正的账户目录询问是否删除已添加的账户（`.DS_Store` 不算），不留下空目录，阻止跨 `/reload` 保留的运行时再次写入，把会话从 AGY 模型切换到你的默认模型，等待 Pi 空闲后才执行，并在 `settings.json` 只读时不做任何更改。
- `/agy uninstall` 也会移除 Antigravity 模型在 `compaction.modelOverrides` 中的条目。
- 退出和 `/agy uninstall` 也会停止那些分屏已被手动关闭的 tmux 视图，不再留下在后台运行的 `agy`。
- AGY 仍在写入的步骤会在其用量最终确定后才计费：计费不再越过这样的步骤读取，因而不会丢失它后来的 token。
- 本轮较早的消息已按输入计过的缓存写入，不会再被本轮最后一条消息重复计费。
- 回复记录的是 AGY 实际应用的思考强度（较低的受支持档位，或 Orchestrator 不应用任何档位），而不是请求的值。
- 账户的 home（登录身份）或 agy 程序变化后，会启动新的 ACP 进程，不再复用为原身份启动的进程。
- 以本版本不认识的 stop reason 结束的轮次会以注明该原因的错误结束，不再被当作完整回复。
- 每个 AGY 事件在会话文件中最多保留 128 KB 文本。
- `/new`、`/resume` 和 `/fork` 会停止上一个会话的 Swarm 网页和指标辅助进程。
- `/btw` 分支对话迟到的工具调用，以及分支运行期间未注明对话的调用，都会被拒绝，不再在主轮次中运行。
- 一次性轮次的记录随其会话的轮次一起写入；暂存的记录数量有上限。
- 安装了上游 `pi-antigravity-bridge` 时，不再删除它的目录；`/agy uninstall` 会说明 AGY 自己的 orchestrator 设置会保留。
- `/agy` 提供的子命令更少：`/agy panes close` 取代 `close-panes`，`/agy accounts login|logout` 取代 `login|logout`，`/agy set acp.profile|acp.mode`（或 `/agy settings`）取代 `profile|mode`；原来的名称仍然可用。

## 0.0.13 — 2026-12-17

### 变更

- **通过 Pi 自己的 `/login` 添加和登录 Antigravity 账户。** `/login` → **Sign in with an account** 中会列出 **Antigravity (AGY) · add account**：它会在新账户自己的 `HOME` 中运行 `agy login`，并在 Pi 的登录对话框中显示 agy 的 Google 登录链接和授权码输入框。账户以其邮箱命名保存，其模型立即出现在 `/model` 中，随后出现下一个 **add account** 条目。新增账户通过 `/login` 和 `/logout` 登录和退出，显示为 `Antigravity (AGY) · <名称>`，仅在已登录时出现在 `/model` 中。`/agy login` 和 `/agy logout` 继续用于默认的 `antigravity` 账户，并引导新增账户使用 `/login` 和 `/logout`。

### 修复

- 当 Pi 已替换 Pi Antigravity 正要使用其界面的会话时（例如重载后关闭时），Pi Antigravity 不再报错。

## 0.0.12 — 2026-12-16

### 新增

- **多账户本机登录与并发 ACP 接入。** 新增 `/agy accounts [list|add|rename|remove|login|logout]`、`/agy login [id] [--browser]` 与 `/agy logout [id]`，支持在同一台机器上同时登录并接入多个 Antigravity 账户（`antigravity`、`antigravity-2`、`antigravity-<slug>`）。每个新增账户在 `~/.pi/agent/pi-antigravity/accounts/<id>/` 下拥有完全隔离的 `HOME`（屏蔽全局目录覆盖与桌面钥匙串环境变量，将 OAuth 凭据独立保存），在 `/model` 中作为独立 provider 立即生效（无需 `/reload`），并各自同时维护独立的预热 strict 与 orchestration `agy acp` 进程、staged 目录、日志、SQLite 遥测读取器与会话绑定。
- **多账户额度查询。** `/usage all`（以及 `/agy usage all`）并行查询所有已配置账户的 5 小时与每周额度，`/usage <id>` 查询指定账户。
- **会话内无缝切换账户。** 在同一个 Pi 会话中切换 `antigravity/*` 与 `antigravity-2/*` 时，各账户的 AGY 会话互不覆盖，自动将此前对话上下文交接给新账户，并将 Pi Metrics 用量（`orbitUsage.parts`、轮次外与子代理观测）和 Rex 分屏准确归属到对应账户。
- **每个账户下的 AGY 表现一致。** 新增账户通过链接共享默认账户的 `GEMINI.md`、`AGENTS.md` 和 `config`（skills、插件、MCP 服务器、hooks、权限授权），但从不共享其登录信息；尽管每个账户有自己的 `HOME`，AGY 自带的工具仍使用你真实的 git、gh、npm、Docker、Rust、Go、GnuPG、kubectl 和 AWS CLI 配置。
- **安全删除账户。** `--purge` 只删除 Pi Antigravity 在 `~/.pi/agent/pi-antigravity/accounts/` 下创建的主目录，绝不删除在 `config.json` 中指定的 `home`；删除当前会话使用的账户时会切换到 `antigravity` 上的同一模型；某个账户在另一个 Pi 窗口中被删除后，针对它的轮次会报错提示，而不会改用默认账户运行。

### 修复

- 同时启动的 strict 承载进程（例如两个账户或两种提示词的承载进程）不会再在启动过程中删除彼此的 staged AGY 目录。此前，承载进程可能在缺少 strict agent 与 Pi bridge 配置的情况下运行，新增账户的承载进程还会丢失登录状态。退出较晚的旧承载进程也不会再删除替代它的新进程正在使用的目录。

## 0.0.11 — 2026-12-13

### 新增

- AGY 在 Boost、Teamwork、子代理（`invoke_subagent`）和工作流（`run_workflow`）运行中启动的代理，其用量现在会发送给 Pi Metrics：每个子会话的步骤（包括这些代理再启动的代理）只报告一次，并带有代理的角色、父代理以及启动它的命令所对应的模式。Pi 回复只对其自身会话计费，因此此前 `/boost` 或 `/teamwork` 运行只显示了其成本的一部分。
- `/agy status` 会显示 AGY 报告的账户套餐（例如 Google AI Ultra），并显示承载进程是否按会话接收 Pi 的提示词。
- `/agy tasks` 和 `/agy subagents` 会在 Rex 分屏中打开当前会话的 AGY 实时 `/tasks` 和 `/agents` 视图；安装了 tmux 时以只读方式显示。

### 变更

- 使用 AGY 1.5.28 或更高版本时，仅 codemode 的承载进程不再持有 Pi 的系统提示词：AGY 会把它追加到每个会话（`_meta.antigravity.systemPrompt.append`），因此一个预热的承载进程即可服务所有 Pi 会话，压缩摘要或第二个会话不再启动自己的承载进程，提示词改变时会设置到正在运行的 AGY 会话上，而不是带着 Pi 的完整对话记录新开一个会话。较旧的 AGY 版本仍为每个提示词使用一个承载进程。
- 安装了 tmux 时，Swarm 看板分屏会显示一个分离的 tmux 会话中 AGY 自己的看板，并以只读方式连接（`tmux attach -r`），因此在分屏中的按键永远不会发送给协调者会话。没有 tmux 时，分屏仍像以前一样直接运行 AGY。

### 修复

- 在另一个 Pi 会话处于活动状态时产生的 AGY 用量（例如轮次之间的回复、仍在工作的子代理）会被保留，并在其所属会话重新处于活动状态时发送，锚定在该会话当前的叶节点。这些用量同时保存在磁盘上（`~/.pi/agent/pi-antigravity/pending-usage/` 中每个会话一个有上限的文件，发送后或 14 天未打开后删除），因此 Pi 重启后仍会送达，而 Pi Metrics 已在会话中保存的用量不会再次发送。此前这些用量会被丢弃，因为 Pi Metrics 只接受其活动会话的观测。
- 步骤使用了多个模型的回复（例如 Orchestrator 轮次的规划者和执行者）会把用量按模型和角色拆分为多个部分（Pi Metrics 读取的 `orbitUsage.parts`），因此每个模型都有自己的按模型统计行，而该回复只计一次。此前所有步骤都显示在该轮次最后一步的模型名下。
- 首条通知就已带有输出的工具调用，现在会像后续的工具更新一样显示失败的退出码（`[exit code N]`）。

## 0.0.10 — 2026-12-12

### 新增

- AGY 为会话生成的标题会用作对应 Pi 会话的名称，除非该会话已有名称。
- 每条 Antigravity 回复都带有 Pi Metrics 的用量标记：计费用量标记为 exact；在 AGY 报告该步骤之前就停在 Pi 工具调用上的回复，会携带标记为 synthetic 的 AGY 上下文占用，这样 Pi 的上下文指示仍然可用，而 Pi Metrics 不会对这个估算计费。

### 变更

- `/agy orchestrator planner|executor` 改为提供并接受 AGY 实时模型目录中的模型，不再使用固定列表（旧列表包含 AGY 并不提供的 `gemini-4-argon`）。
- 会话存储在一连串更改中最多写入一次 `sessions.json`，跳过不改变任何内容的更改，并清除 30 天未使用的绑定。
- 设置以与 `/agy set` 相同的 `<group>.<name>` 键按分组嵌套保存在 `~/.pi/agent/pi-antigravity/config.json` 中，并只保留与默认值不同的值。旧的扁平格式配置文件（包括 0.0.7 已移除的 `defaultThinking` 键）会在首次读取时自动转换。
- 无效的设置值会在启动时和 `/agy status` 中提示，而不再被默认值静默替换。当未设置 `PI_ANTIGRAVITY_*` 变量时，对应的 `ORBIT_AGY_*` 环境变量重新生效。
- `/agy strict-codemode`、`/agy auto-swarm-pane` 与 `/agy steer` 仍可使用，但不再出现在补全和帮助中；修改这些设置请统一使用 `/agy set tools.codemodeOnly|rex.swarmPane|steer.mode <值>`。
- `/btw <question>` 现在在 AGY 会话的分叉中提问，并在 Pi 中显示答案，问题和答案都不会加入该会话。此前 AGY 1.5.29 并未通过 ACP 提供 `/btw`，问题会以纯文本形式进入主编排会话。
- Swarm 用量通过 Pi Metrics 能力握手公布的通道（Pi Metrics 0.0.22 及更高版本）发送给 Pi Metrics，不再根据 Pi Metrics 已安装的源文件猜测；不公布能力的旧版本收到 v1 观测。Swarm 观测的请求 id 现在采用 `<conversation>:<step>` 格式。

### 修复

- 设置 `PI_OFFLINE` 启动 Pi 时，不再运行 `agy models` 刷新模型列表。
- 在 Antigravity 仍在打开会话时按 Esc，现在会正常中止该轮，不再报错“Cannot access 'turn' before initialization”。
- 向正在取消的回合发送引导消息时，不再启动一个无人显示的新 AGY 提示。
- 在写入 `sessions.json` 期间对会话 AGY 绑定所做的更改会在磁盘上丢失，导致重启后恢复的会话可能复用过期的 AGY 对话或重复发送历史。现在每次写入都会为待写更改单独做快照。
- Antigravity 的 codemode-only 载体无法启动时，该轮现在会报错并说明原因，而不再静默改用 AGY 自带的系统提示和工具。新设置 `acp.strictFallback`（默认关闭）可允许这种回退，并在每次回退时在 Pi 中显示提示。
- 在无人能响应权限提示的 print、JSON、RPC 模式（以及 Pi 子代理）中，`acp.mode accept-edits` 不再批准 AGY 升级上来的所有操作（包括 shell 命令）。无界面时，accept-edits 与 auto 只批准编辑和只读工具，其余升级一律拒绝。
- `/agy uninstall` 只从全局 `enabledModels` 中移除 `antigravity/` 模型。此前在带有自身 `.pi/settings.json` 列表的受信任项目中，它会用项目列表覆盖全局列表；现在会保留项目列表，并提示其中仍剩多少条目。
- Antigravity 在 AGY 自身工具调用前后、或在不同 AGY 步骤中输出的文字，现在显示为独立的文本块，不再在句中直接拼接（AGY 1.5.28 的 `messageId` 标记步骤）。
- AGY 自身的工具调用、计划和提示会在该轮结束时写入对话记录，每个工具调用只保留一张显示最终状态的卡片。此前它们在回复仍在流式输出时写入，恢复会话后会排在所属回复之上，并把工具的中间状态显示为多张卡片。编辑器上方的活动组件仍会实时显示正在运行的工具。
- AGY 在一轮结束后写出的回复（例如 Swarm 协调者在工作者完成后的回答，或 `/schedule` 定时任务触发）现在会按顺序显示在 Pi 对话记录中，而不再被丢弃。每段回复合并为一条“AGY 在两轮之间的回复”消息，不会再次发送给 AGY；切换到其他模型时，这些内容也会作为上下文提供给它们。
- 系统提示或工具列表与当前不同的回合（例如 Pi 的压缩摘要）不再停止其他回合正在使用的 codemode-only 载体。最多同时保持三个载体（每种提示一个），超出部分按最久未使用顺序停止空闲载体，`/agy status` 会显示运行中的载体数量。
- 在切换会话（`/new`、`/resume`、`/fork`）或运行 `/agy unbind` 时，Antigravity 会关闭 Pi 会话留下的 AGY 会话，并关闭 Pi 压缩摘要所用的一次性 AGY 会话，常驻 AGY 进程因此不再把所有对话都留在内存中。已关闭的对话仍保存在磁盘上，恢复时会重新打开。一次性请求也不再与被摘要会话共用桥接工具或正在运行的回合；关闭提示缓存发送的请求在工具调用后也能继续，而不会一直等到工具超时。
- 读取 AGY 用量不再随对话变长而变慢。每个对话数据库保持打开，只解码上次读取之后写入的行；未变化的数据库完全不会被查询，Swarm 看板和成员列表也只在变化时重新读取。此前每次读取都要解码整个对话，每个回合多达十几次，并且每个 Swarm 工作者每两秒一次。
- `/boost`、`/swarm` 等 AGY 命令会先与已安装 AGY 通过 ACP 公布的命令核对；AGY 未提供时会被拒绝并给出提示，而不是以纯文本形式发给模型。
- 在仅 codemode 的会话中，`/agy compact` 现在执行 Pi 的压缩，之后下一个 AGY 轮次从摘要开始；在编排会话中则执行 AGY 的 `/compact`。此前它会把 `/compact` 作为文本发给不支持该命令的承载进程，并在对话记录中加入一条虚假的用户消息。
- 压缩 Pi 会话时会关闭被替换的 AGY 会话。
- `/usage` 会显示 AGY 1.5.28 及更高版本以剩余次数报告的额度（`N left`），对没有数据的额度显示 "quota info unavailable"，而不是隐藏它或显示 0%。
- 运行时间超过 `acp.inactivityTimeoutMin` 的 AGY 原生工具（例如较长的构建或 Swarm 等待）不再因无活动而使轮次失败；工具报告完成后，该限制重新生效。
- 在 Rex 中，以及使用其他会在每个轮次前追加系统提示的扩展时，会话的第一个轮次不再在预热的承载进程旁再启动一个仅 codemode 的承载进程，也不再留下空的 AGY 会话。在运行过任何轮次之前，会话启动时只预热 AGY 进程；之后会用轮次实际使用的提示词预热，未被任何轮次使用的预热承载进程会被停止。
- 从较早的消息分叉 Pi 会话（`/fork`）时，现在会在该消息之前最后一条 AGY 回复之后分叉 AGY 会话（AGY 1.5.28+），因此 AGY 不再记得被分叉掉的轮次，分支内容也不会被再次发送给 AGY。本版本之前的回复不带 AGY 步骤 id；从这些回复分叉时，会根据 Pi 的对话记录开始新的 AGY 会话。
- Swarm 看板分屏改用 AGY 的 `/swarm board` 命令打开，而不是用户可以重新绑定的 Alt+S 快捷键；命令丢失时会再发送一次。
- AGY 并行发出的 codemode 调用现在作为一条包含多个工具调用的助手消息交给 Pi，Pi 会一起执行，而不是每个调用占用一个 Pi 轮次。
- 没有任何 Antigravity 回复承载的 AGY 用量，现在会作为轮次外观测发送给 Pi Metrics（Pi Metrics 0.0.22 及更高版本）：包括 AGY 在轮次之间发送的回复的步骤、你中止的轮次的步骤，以及 AGY 自身的上下文压缩。此前这些步骤会被跳过，从不计入。

### 从 0.0.9 升级

- 运行 `pi install npm:@orbit-labs-ai/pi-antigravity@0.0.10`，然后执行 `/reload`。旧的扁平格式设置会在首次启动时自动转换。
- 仅 codemode 的载体无法启动时，轮次现在会报告原因并失败，而不是回退到 AGY 自己的提示词和工具；`/agy set acp.strictFallback on` 可重新允许这种回退。
- 轮次之外的用量和能力握手需要 Pi Metrics 0.0.22 或更新版本；更早的版本继续收到 v1 的 Swarm 观测。
- Swarm 的请求 id 格式已变化：升级时仍在运行的 Swarm，已上报的步骤可能会被再计一次。为避免这种情况，请等正在运行的 Swarm 结束后再升级。

## 0.0.9 — 2026-12-11

### 修复

- 修复了 0.0.8 中启动会话时可能崩溃的问题。
- 插件加载后，Pi 能收到模型列表的更新。恢复会话或创建分叉时，Pi 会自动重新连接已保存的 AGY 对话。

## 0.0.8 — 2026-12-11

通过精简懒加载根入口、按需启动本地回环 MCP 桥接以及 6 小时模型目录缓存，大幅降低 Pi 启动耗时与空闲资源占用。

### 变更

- 通过精简根入口按需懒加载 ACP 连接池、MCP 桥接、provider 运行时、遥测、Rex 分屏与 `/agy` 命令模块，显著降低使用非 Antigravity 模型时的冷启动耗时。
- 仅在选中 `antigravity/*` 模型或触发 AGY 命令／回合时再启动本地回环 MCP 桥接服务，避免空闲会话常驻监听端口。
- 模型列表的缓存时间从 5 分钟延长到 6 小时，Pi 不再每次启动都运行 `agy models`。你仍可强制刷新。

## 0.0.7 — 2026-12-10

全面适配 Pi 1.9.0 与 AGY 1.5.27，对齐官方 OAuth 推理档位、启用 eager MCP 与多模态提示，并修复多项问题。

### 新增

- **全面适配 AGY 1.5.26–1.5.27 ACP 特性**：
  - 在 `pi-bridge` 的 `tools/list` 中为工具标注 `_meta["antigravity/alwaysLoad"]: true`，并在 `session/{new,resume,load,fork}` 中传递 `_meta.antigravity.eagerMcpServers`，避免 AGY 1.5.26+ 在 Profile B 中将 `pi-bridge/codemode` 降级为懒加载的 `call_mcp_tool`。
  - 在 Profile B 的 `mcpServers` 中附加每会话 `x-pi-session-id` HTTP 头（利用 AGY 1.5.26+ 单进程 HTTP MCP 会话隔离且不向存档持久化请求头的特性）。
  - 支持 AGY 1.5.27 `promptCapabilities.audio` 声明的内联 `audio/*` 及嵌入式 `audio/*`、`video/*`、`application/pdf` 多模态提示块。
  - 解析 `tool_call` 通知上的 `_meta.antigravity.autoReview` 元数据；在发出的助手消息上写入 `providerThinkingLevel` 供 Pi Metrics 核对实际推理档位；在 `/agy status` 中展示实时 AGY 服务端版本与能力标志。
- **适配 Pi 1.9.0 模型目录特性**：为 Orchestrator 预设添加 `label: "orchestrator"` 与 `rank: 1`，适配 `/model`、`/scoped-models`、`--list-models` 与模糊 `--model` 排序；补充与 Pi 内置 Gemini/Claude 一致的缓存安全 `inputLimits`；`refreshModels` 严格遵守 `RefreshModelsContext` 的 `signal`、`allowNetwork` 与 `force`；补充 `gemini-3.5-flash-lite` 与 `gemini-3.5-flash` 费率规则。

### 变更

- **推理档位与官方 OAuth 严格一致**：`thinkingLevelMapFor()` 改为只暴露 AGY 实际支持的思考等级（Gemini 4 Neon/Hydrogen 为 `low/medium/high/xhigh` 且 `max: null`；Gemini 4 Carbon 与 Claude 5.5 为 `low/medium/high` 且 `xhigh: null, max: null`），不再虚构 `max` 档位并在后台隐式转换。Pi 原生的 `/thinking`、`Shift+Tab` 与 `defaultThinkingLevel` 现与 `google-ai-ultra` 和 `google` API 通道行为完全一致。
- 从 `/agy settings` 中移除重复且未实际生效的 `model.thinking` 设置项，完全尊重 Pi 原生思考档位管理（旧版 `config.json` 中的 `defaultThinking` 字段仍会静默兼容）。
- 统一 Pi 官方目录索引元数据（在 `package.json` 中补充 `homepage`、`bugs` 与规范 `keywords`），并在中英文 README 顶部补充包徽章。

### 修复

- 修复 `/usage`（`agy usage --json`）忽略 AGY 1.5.27 中无 `reset_time` 的 `disabled: true` 额度桶、错误显示满格 `100%` 进度条的问题，现准确显示为 `disabled`。
- 修复 AGY 1.5.26+ 对已驱逐或外部会话返回 JSON-RPC `-32002` 时 `session/set_config_option` 未自动恢复的问题：`AcpPool` 现会清理失效会话句柄并携完整 Pi 上下文摘要无缝开启新会话。
- 修复非 OAuth 权限范围导致的 HTTP 403／`PERMISSION_DENIED` 响应被误判为未登录 `AcpAuthError` 的问题（对齐 AGY 1.5.27）。

### 从 0.0.6 升级

- 执行 `pi update npm:@orbit-labs-ai/pi-antigravity` 或 `/agy update`，然后执行 `/reload`。

## 0.0.6 — 2026-12-08

使用上与 0.0.5 相同。

### 从 0.0.5 升级

- 执行 `pi update npm:@orbit-labs-ai/pi-antigravity` 或 `/agy update`，然后执行 `/reload`。

## 0.0.5 — 2026-12-07

执行 `/agy uninstall` 后，Antigravity 模型会立即从 `/model` 中消失。

### 修复

- Pi 会把已登记的 provider 保留到重启为止，因此 `/agy uninstall` 之后 `antigravity/*` 模型仍出现在 `/model` 中（选择时会失败），刷新模型列表时也仍会运行 `agy models`。现在卸载会在其进程停止后取消登记 `antigravity` provider。

## 0.0.4 — 2026-12-07

卸载后不会留下任何文件，即使在 Pi 刚启动后立即卸载也是如此。

### 修复

- `/agy uninstall` 可能留下 `~/.pi/agent/pi-antigravity/models-cache.json`：上次启动时仍在进行的模型目录刷新会在目录删除后写入该文件。现在卸载会先停止插件此后的所有写入，包括 ACP 日志和 ACP 目录的准备。
- 卸载确认框中每个目录只列一次，并显示将要移除的模型。
- `/agy status` 以普通信息显示。当 AGY 的 `toolPermission` 为 `always-proceed` 时，该提示作为单独的警告跟在后面，而不是把整个状态显示为警告。

## 0.0.3 — 2026-12-07

Pi Antigravity 改用基于 ACP 的模型提供方。

### 新增

- 面向 Antigravity 的 ACP provider，采用**仅 codemode 的承载方式**：普通轮次以精简的 AGY 目录运行 `agy acp`，并通过本地回环 MCP 桥只暴露 Pi 的 `codemode` 工具，AGY 默认的提示词和工具不会进入请求。
- 在 Pi 中使用 **AGY 原生编排**：`/swarm`、`/boost`、`/teamwork`、`/goal`、`/grill-me`、`/btw`、`/browser`、`/learn`、`/schedule` 和 `/plan` 把会话交给另一个已预热的 `agy acp` 进程；支持 Orchestrator 模型（`gemini-pro-orchestrator*`）以及 `/agy orchestrator` 的预设和规划者／执行者模型。
- **轮次中的实时引导**，`concurrent`（默认）或 `interrupt`。
- **为 Pi Metrics 提供精确到每一步的遥测**，数据来自 AGY 的会话数据库（只读 `node:sqlite`）：拆分出推理的 token、缓存读取、首 token 时间和输出时长、压缩上限以及每一步所用的模型；Swarm 工作者作为 agent 观测数据上报。
- **Rex 侧边分屏**，用于 Swarm 看板、`/swarm web`、`/diff`、`/artifact` 和 `/agy metrics`，在 Rex 之外有相应的替代显示。
- 不消耗 token 的视图：`/usage`、`/agy credits`、`/agy models`、`/agy context`，以及查看 AGY 的 MCP 服务器、插件、钩子、权限、技能、agent 和更新日志。
- **统一的设置**：`/agy settings`（Pi 的设置列表）、`/agy set <key> <value>` 和 `/agy reset <key>|all`，键为 `acp.profile`、`acp.mode`、`acp.sessionTimeoutMs`、`acp.turnTimeoutMin`、`acp.inactivityTimeoutMin`、`model.default`、`model.thinking`、`tools.codemodeOnly`、`steer.mode`、`rex.swarmPane`、`commands.native`、`agy.binary` 和 `update.check`。`/agy status` 按键名列出它们。
- **包生命周期**：`/agy update` 就地升级并重载；`update.check` 每天检查一次新版本；`/agy uninstall` 停止所有 ACP 进程、分屏和辅助进程，删除插件的状态（包括旧版本的状态），从 `enabledModels` 中移除 `antigravity/` 模型，取消包登记并重载。`/agy help` 列出全部子命令，补全覆盖子命令、键和取值。

### 变更

- 提供方 ID 为 `antigravity`，API 为 `antigravity-acp`，数据保存在 `~/.pi/agent/pi-antigravity/`。这个版本首次启动时会删除 0.0.1 和 0.0.2 的旧数据目录。旧会话中的条目仍可正常显示。
- `/agy` 是唯一的命令入口。除非关闭 `commands.native`，AGY 自己的命令保持为顶层命令；`/agy reset` 现为 `/agy unbind`。
- 环境变量改为 `PI_ANTIGRAVITY_*`；`AGY_BIN` 不变。
- `package.json` 的作者为 `"Orbit Labs AI"`。

### 移除

- 0.0.1 和 0.0.2 所发布的 `@estebanforge/pi-antigravity-bridge` 分支，以及它的 `/agy doctor` 和 `/agy patch-cleanup` 命令。

### 升级

- 从 0.0.2 升级：执行 `pi update npm:@orbit-labs-ai/pi-antigravity`，然后执行 `/reload`，并用 `/model` 选择一个 `antigravity/*` 模型。

## 0.0.2 — 2026-12-02

### 新增

- 运行 `npm run link-host-types` 后，编辑器和语言服务器可通过 `tsconfig.json` 解析 Pi SDK。

## 0.0.1 — 2026-12-02

`@orbit-labs-ai/pi-antigravity` 首个 Orbit Labs 独立版本，基于 `@estebanforge/pi-antigravity-bridge@1.17.2`（提交 `28b0a52`）。

### 新增

- **实时回合中 steering 注入**：在 parked 的 `agy` 回合存活期间，将 Pi 插入的 steering 消息（文本与附带图片）直接随正在返回的 MCP 桥接工具结果注入，使模型从下一步起立即调整策略并生成单一完整回答。
- **慢工具轮询与桥接本地通道投递**：支持在 `bridge_poll_result`、`bridge_tool_info`、`activate_skill` 与升级回执返回时投递待发送的回合中 steering；仅包含审批门禁的回合在未触发后续桥接调用时无损回落至回合结束补发。
- **旧版配置原子无损迁移**：首次加载时通过临时文件与原子硬链接从 `~/.pi/agent/antigravity-bridge/` 单向复制配置、模型缓存与会话绑定至 `~/.pi/agent/pi-antigravity/`，避免并发启动覆盖，并在迁移前提供只读兜底读取；`/agy patch-cleanup` 同时兼容发现旧目录备份。
- MCP 服务器和 `/agy doctor` 会显示已安装的包版本。界面使用 Pi Antigravity 名称，日志有独立目录（`extensions-data/orbit-labs-ai/pi-antigravity`），使用指南提供英文和简体中文两个版本。

### 修复

- 修复 dead-turn 同时包含滞后工具结果与末尾 steering 消息时可能重复发送 steering 的问题。
- 在 `session_compact` 时清理 `steerCursors`，并在 `/tree`、`/fork`、`/compact` 缩短会话后自动丢弃过期游标。
- 同一进程并发写入时不再相互覆盖临时文件。更新模型缓存时也采用原子写入。
