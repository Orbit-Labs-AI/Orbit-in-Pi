# 更新日志

[English](./CHANGELOG.md) | 简体中文

Pi Metrics 面向用户的变化。测量 schema 版本独立于包发布版本。

## 0.1.13 — 2027-01-01

- 仅更新版本号，与整合包保持一致。

## 0.1.12 — 2026-12-29

- 仅更新版本号，与整合包保持一致。

## 0.1.11 — 2026-12-29

### 速度

- **速度数字可信了。** 服务商会先攒住回复的开头再一次发出，以前因此会显示每秒几千个 token。现在 Metrics 不计最初 100 毫秒，之后至少还要持续输出半秒才给出速度。某次请求失败，不再让整段活动都没有速度；页脚的 `TTFT` 是当前这次请求的等待时间，不再是第一次请求的。
- 实时速度把一个中文、日文或韩文字符算作一个 token。以前只显示实际速度的四分之一左右。
- 用 `/tree` 回到某条回复后，它和其中脚本的用时都还在。

### 仪表盘

- **仪表盘适应各种窗口。** 从 32 列 × 10 行起，六个页签都能完整使用，在 Rex 窗格里和 Pi 浮层里都一样，键盘、鼠标、触屏都可以操作。打开的内容会按空间大小显示在列表旁边、下方或原位，改变窗口大小后仍停在原处。放不下的页签和按键收进 **More**，数字不会被截断。
- **Inspector 跟着对话走。** 打开时停在最新一轮，有新回复就跟过去，直到你移到别处或打开某一轮。已打开的那一轮会随时补上刚到的工具结果。
- **统计口径写清楚了。** 估算的上下文占用标有 `≈`；技能不再算作工具；Pi 自己写的模型说明归入系统提示词；主会话的一轮就是一条回复。只有请求真的在等待时才显示 waiting；首个请求之前，各段文本显示估算大小，不再是 0。Overview 还会注明有多少次请求得到了回复，其余的是在为缓存续热或写摘要。
- 脚本等待较慢的调用时，Codemode 会继续计时。以前要到下一次调用开始或结束才变。
- 重载或恢复会话后，Overview 仍保留压缩上下文花掉的时间。
- 打开的仪表盘只接收有变化的部分。一个包含 20 次调用的脚本只传 0.1 MB，以前是 2 至 6 MB。

### 页脚和报告

- **上下文占用始终看得到。** 页脚在任何宽度下都保留上下文占用的百分比。窗口不足 20 行时缩为一行，这一行现在也显示费用。点 **More** 会打开一份报告，放不下的内容都在里面。
- `/metrics details` 直接打开这份报告，从头开始滚动阅读，不再打开一个停在末尾的编辑器。`/metrics` 的摘要也更短。
- 来源不测量用时的代理（例如 Swarm 里的代理）不再让页脚出现一串短横线。报告和仪表盘仍会列出它们。
- 使用 Radius 时，页脚会注明由谁付费：`(sub)` 是会员额度，`(payg)` 是按量付费。Overview 显示实际发送的思考强度，不再给自适应思考的模型标一个并不存在的 token 上限。
- 思考提示里较长的短语不再占用第二行。

### 费用和记录

- **哪些用量在订阅内。** 页脚和报告分开显示按量计费的费用（`COST`）和订阅内用量按 API 价格折算的金额（`PLAN`）。仪表盘也会列出混合总额里的这两部分。用量全部在订阅内时，即使窗口只有 40 列，Agents 页也会在合计金额旁标明 `on plan`。
- **翻译也计入费用。** 翻译的 token 和费用计入会话总计，并在 Agents 里列为 Translator。这需要从这个版本起的 Translator。单独的 “Translator reported usage” 一节已取消，旧版本留下的回执不再读取。
- 重启 Pi 后，后台运行和 Swarm 代理的新工作会照常计入；重复送达的报告只计一次。
- 使用套餐的 Kimi K3.2 Flash 会显示按 API 价格折算的费用。服务商改价后立即按新价估算，不再停留在旧价上。
- **会话文件更小。** Metrics 写入的数据减到约十分之一：按 289 个真实会话计算，从 145 MB 减到 12 MB。旧会话仍能打开，速度按新规则重新计算。旧版 Pi Metrics 读不了新的计时记录。

### Orbit 插件共有的变化

- **设置面板适应各种窗口。** 从 32 列 × 10 行起，`/metrics settings` 和 `/metrics help` 都能完整使用，键盘、鼠标、触屏都可以操作。按 Enter 或点一下，就能切换开关或列出选项；按 `→` 查看说明和完整的值；需要手动输入的值，会连同命令一起放进输入框。显示不全的选项会先展开，看过全文才能选。
- **更新。** 插件的更新命令会先列出各插件的主要变化。说明较长时，可以点 **All notes** 或按 `v` 阅读全文，再决定是否更新。更新后的第一个新会话会显示上个版本以来的变化，只显示一次，无论你用的是 `/metrics update`、`pi update`，还是带版本号的 `pi install`。`/metrics update` 会一并更新另一份副本（例如装在项目里的那份），版本更高的那份保持不变，结果在 Pi 重载后显示。使用 Orbit in Pi 时，`update.check` 会检查整合包的新版本，以前开了也不起作用。把多个插件锁定到同一新版本时，共有的更新说明只显示一次。
- **卸载。** 如果 Pi Metrics 既单独安装，又包含在 Orbit in Pi 里，`/metrics uninstall` 只移除正在使用的那一份，设置和数据留给另一份。从本地文件夹或用 `pi -e` 加载的副本，不会再误删同名的 npm 安装。窗口较矮时，可以先把确认内容翻到末尾，再按 Enter 同意，更新时也一样。
- **Rex 重启后。** 在原窗格恢复同一个 Pi 会话时，`/metrics pane` 打开的仪表盘会回到原位。你已开始使用的 shell 会原样保留。
- **Rex 窗格。** 窗格打开快了约 60 毫秒；即使你把之前的窗格移到了别的标签页，新窗格也会开在 Pi 旁边。Rex 退出时关闭窗格，不会再启动第二个 Rex 服务、接管你的会话。
- **启动更快。** npm 包里的代码已提前编译，Pi 启动和重载都更快，安装后的第一次启动最明显。
- **退出 Pi。** 即使 `rex` 不再响应，Pi 退出时也只等所有 Orbit 插件两秒。以前，仪表盘窗格开着时，Pi 可能停在那里 20 秒以上。

## 0.1.0 — 2026-12-24

### 新增

- `/metrics summary` 和 `/metrics` 显示同一份报告。按 Tab 现在可以补全 `summary`、`accounts`、面板和页脚选项，以及设置名。

### 变更

- 仪表盘的每个页签先显示关键数字，其余数据在下方分组、分列对齐，宽屏时各组并排显示。大部分缩写和颜色提示改用文字与符号。
- `/metrics help` 列出每个子命令接受的参数。输入未知的子命令时，回复会指出具体名称。在交互式终端之外，`/metrics settings` 会列出各项当前值。
- 子会话的 token 总数现在按输入、输出和缓存 token 求和。对于 Pi 识别为订阅制的服务商，估算费用会标为 `API-eq`。
- `/metrics details` 现已说明，顶层工具上报的子代理用量已计入原生总量。

### 修复

- 当子代理的 ID 与保存的名称不同，或步骤编号与结果位置不同时，重新打开会话不再重复计费。后续回复复用工具调用 ID 时，也不再将两个代理合并。
- 继续运行子会话时，不再把会话文件中较早的用量算进最后一次运行。工具和关联运行报告同一子会话的相同用量时，页脚会提示可能重复，不再累加两次。
- `pi -p` 在启动和退出前都会核对较大的子会话文件，既不向父会话计入旧用量，也不漏掉最后一次回复。
- 恢复会话后会显示实际作答的模型和服务商收到的思考级别。
- 调用 ID 重复时，Codemode 会分别恢复每个脚本和嵌套调用的名称、参数、耗时与费用。
- Context 页签会显示请求中间改写过的消息。钩子添加的消息与已保存消息等长时也能区分，每份已保存的消息只匹配一次。
- Context 中的类别因 token 数变化而重新排序时，选中项保持不变。按左方向键折叠类别时，会选中该类别而不是相邻类别。
- Inspector 可以搜索带空格的短语。按退格键会完整删除一个表情符号或带重音的字母。
- 仪表盘跟随 Pi 的浅色或深色主题，文字和数字的对比度更高。仍可按 `t` 手动切换。
- 在 Rex 之外，仪表盘占满终端宽度，两侧不再露出聊天文字。即使窗口缩得很窄，内容也不会超出面板。
- 模型设置、请求状态和消息角色即使包含换行符或终端控制符，也只在仪表盘上显示为一行文字。
- ID 很长的代理也能在 Rex 面板中打开详情。如果 Rex 无法关闭面板，`/metrics pane close` 会说明失败原因，并允许重试。
- 另一个 Pi 更新软件包后，已打开的 Pi 会话会继续使用与自身版本匹配的仪表盘。

## 0.0.32 — 2026-12-22

### 修复

- **Pi 预热缓存时，GRAND 不再漏计子代理费用。** 嵌套或并行工具上报的用量如果可能已计入原生合计，Metrics 会提示可能重复，并单列这笔用量，不再直接相加。
- **即使 Pi 已按价目表算出金额，订阅用量的折算费用也会标为 `API-eq`。** 页脚、仪表盘、详情和打印摘要都会标明合计中有多少是折算费用。服务商直接返回的价格仍优先采用，零元也不例外。通过 Pi 使用 Claude 订阅会产生按量计费的额外用量。
- **重新打开 OpenAI 或 Codex 会话时，以前消失的嵌套子代理用量会重新计入合计。** 实时上报和 SDK 桥接也能识别这类工具调用 ID。后续轮次复用同一 ID 时，每次调用分别计入，Inspector 只显示本轮结果。
- **继续运行子会话时，GRAND 不再把旧账也算进来。** 通过 SDK 桥接的子代理只计入本次调用的请求。从 shell 同时启动同一会话两次，两笔费用不再相互覆盖；清理本地旧记录也不会让已保存的合计变少。
- 缓存节省额改为比较当前分支上同一批输入在使用和不使用缓存时的费用。首次写入的额外费用可能抵消读取节省的费用。例如按 Claude Sonnet 的费率，将 10 万个 token 缓存 1 小时、只读取一次，费用可能从 0.60 美元增至 0.63 美元。此时会显示多花了 0.03 美元。
- 在一条提示词之前分叉会话，页脚会保留上一次回答的计时，不再显示一次并不存在的中断。旧分支中只留下开始标记的情况也能正确处理。
- 轨迹图会恢复所有已记录步骤的计时，不再只显示最后 8 步。缓存未命中、模型切换和失败标记会落在对应步骤上，缺失的计时也不再画成零。
- 工具开始运行后，已打开的 Rex 面板会收到最终计时，以及实际响应模型、价格来源和费率档位的变化。折叠一个代理时，其下的所有子代理都会隐藏。
- 仅有相同前缀、服务商未报告缓存读取时，上下文视图不再标为已缓存。压缩或编辑上下文后，视图会立即更新。
- 额度详情改为显示两次观测之间整个账户的剩余额度降幅，不再归为本会话的消耗。当前模型没有对应额度分组时，页脚不再借用其他模型的额度。
- 子代理的 EFF TPS 改为按比例扣除首个可观测 token 之前完成的推理。首个 token 出现在推理中点附近时，相差 1 毫秒也不会让推理用量从全计变成全不计。
- 重启后，Codemode 仍按实际时间显示并行调用，嵌套工具的用量与模型用量分开。旧记录缺少起止位置时会标为未知，无法拆分的用量会注明包含工具。
- 更新或卸载期间（等待确认或 npm 运行时），另一个 Pi 会话对软件包的修改过去可能被覆盖，现在会保留。如果 Pi Metrics 自身的注册信息在此期间有变，会提示重新执行命令。

### 变更

- 记录普通请求时，Pi 不再为每个请求遍历两次完整会话。Metrics 沿用上一次报告的上下文计数，下一次回复到来前只估算新增消息。
- 采样设置已更正速率和字符计数的存储量估算：每分钟连续流式输出约占 25–35 KB，并非 1 KB。采样仍默认关闭。

## 0.0.31 — 2026-12-22

### 新增

- **能看出模型正在思考。** 这时 Pi 的工作指示器会显示一个呼吸变化的图标和一个每 5 秒切换的词语，例如 `✻ Connecting the dots…`，代替 `⠋ Working`。它适用于所有模型，包括思考时什么都不发送的模型。10 秒和 45 秒后会换成表示思考更久的词语。`/metrics set thinking.words <词语, 词语, …>` 可改用你自己的词语，`/metrics set thinking.indicator off` 保留 Pi 的指示器。不改变任何请求。

### 修复

- **对于思考结束后才发送摘要的模型（如 Claude Opus 5.6 和 Sonnet 5.6），EFF TPS 不再高估速度。** 对所有模型，Pi Metrics 都会根据首个可见 token 到达前的思考时间占比，估算此前已完成的推理量，并将其排除在流式速率之外。通过随包 SDK 桥接器上报的代理也适用。已有记录保留原来的速率。

## 0.0.30 — 2026-12-22

### 修复

- 仪表盘中带 `⚡` 的行，每个 `⚡` 都会让该行超宽一列：检查器中所有含注入上下文的回合，以及轨迹图下方的标记轴。现在仪表盘按 Pi 的方式测量图形符号的宽度。
- 轨迹标记轴用 `!` 标出中止和出错的步骤，标记因此始终对准各自的柱子。

## 0.0.29 — 2026-12-22

### 亮点

- **`pi -p` 只把本次运行的花费计入父会话。** 续接或分叉会话时，页脚不再加上整个会话的历史花费。同一会话的多次运行会累加，通过扩展的子代理工具启动的代理只计一次。
- 使用无价格模型（如本地 llama.cpp 模型）的会话打开得更快了。Pi Metrics 不再为每条回复搜索整个模型注册表。

### 修复

- `pi -p` 运行会在 3 秒内连同当前花费一起显示，启动它的命令仍在运行时也一样。过去要等那条命令结束才出现。
- 分叉出的会话会把所复制历史中的 `pi -p` 运行计入费用，与复制来的回复一致。
- 代理树不再列出 0.0.24 及更早版本误存为代理的后台任务，也不再列出未发出请求就结束的运行。
- 子代理的估算费用与会话自身一样计为 `API-eq`。

## 0.0.28 — 2026-12-22

### 修复

- **空闲时 Pi 重新为提示词缓存保活。** Pi Metrics 过去通过 Pi 的 `turn_end` 事件记录每个轮次。只要有扩展处理该事件，会话中一旦出现压缩摘要或扩展写入的消息，Pi 就会停止在两次运行之间刷新提示词缓存，且不作任何提示（[earendil-works/pi#10956](https://github.com/earendil-works/pi/issues/10956)）。空闲五分钟后的下一条提示词因此要为整个上下文重新付费。现在轮次在 Pi 保存之后从会话中读取，子会话中的 `createAgentMetricsBridge` 也是如此。记录内容不变。

## 0.0.27 — 2026-12-18

### 修复

- 页脚和报告保留混合费用中按 API 价格折算的部分。回退计价能读取 Pi 提供的服务商、模型和价格信息。
- 面板实时显示上下文用量，并采用当前模型的压缩预留量。配额显示三位小数，跨重置周期的累计用量不再截断。
- 插件加载顺序改变时仍保留启动阶段的观测。异常退出的本地子进程不再显示为运行中，已关闭的 Rex 窗格会退出共享布局。

## 0.0.26 — 2026-12-17

### 亮点

- **CTX 显示 provider 实际计数。** 此前发送 prompt 后，CTX 会加上 Pi 对 provider 尚未计数内容的“字符数/4”估算而升高，回复到达后又回落。现在 CTX 显示 provider 报告的上下文：上一条回复的用量，以及请求流式进行时 provider 为它报告的计数（Anthropic 与 Google 随响应报告，Antigravity 通过 `usage_update` 报告）。Pi 对尚未计数部分的估算单独显示为 `+≈N`；还没有任何回复计数过的 CTX 标记为 `≈`。
- **计入 `pi -p` 运行。** 代理通过 Pi 的 bash 工具启动的 `pi -p`，会把其 provider 报告的用量报告给启动它的会话：它显示为一个子代理（`pi -p · <模型>`），花费计入子代理合计（`COST $x (+$y)`），重启后仍会计入。
- **账户额度。** 页脚显示当前模型的剩余额度，例如 `QUOTA 5h 75.000% · wk 50.000%`。`/metrics` 和 `/metrics details` 列出各账户的额度窗口、重置时间及读数之间的变化。读数由 Pi Antigravity 0.0.16 及更高版本提供。
- **每次更新后显示更新说明。** 更新后首次启动时，Pi 会像显示自身的 “What's New” 一样显示 Pi Metrics 的更新说明，更新钉住了新版本时也一样；`/metrics update` 在确认前列出自已安装版本以来的变化。

### 说明

- 新的会话条目（只含标识符和数字）：`orbit.pi-metrics.linked.v1`（一次结束的 `pi -p` 运行）、`orbit.pi-metrics.quota.v1`（一次额度报告）和 `orbit.lifecycle.changelog.v1`（Pi 跳过的更新说明，只显示一次，从不进入模型上下文）。`pi -p` 运行的记录保存在 `~/.pi/agent/pi-metrics/children/`；两周无人写入的文件夹会被删除。
- 能力声明中列出 `orbit.pi-metrics.quota.v1`。

## 0.0.25 — 2026-12-17

### 变更

- `/metrics uninstall` 先停止本包的进程，再注销本包，若 Pi 未能记录注销则停止；在之后不会重新加载的情况下（用 `-e` 加载的包），它也会卸下页脚及其监听器。卸载会等待 Pi 空闲后才执行，`settings.json` 只读时不做任何更改。
- **Rex 中 Pi 旁只有一列窗格。** 仪表盘窗格会加入 Pi Background Task 和 Pi Antigravity 的窗格组成的那一列，而不是再次拆分 Pi 的窗格，三个包也会依次修改布局。`/metrics pane ratio` 调整的是 Pi 与这一列之间的分隔，此前只要有其他窗格与它同在一侧，调整就会失败。

### 修复

- 页脚的任何一行都不会比终端更宽：此前在某些宽度下 Pi 会以“Rendered line exceeds terminal width”停止，并写下包含屏幕内容的崩溃日志。
- 启动通知、更新检查或仪表盘重新同步在 `/new`、`/resume`、`/fork` 或 `/reload` 之后才完成时，Pi 不再崩溃。
- 在 Rex 之外打开的仪表盘浮层不再阻塞 `/metrics pane close`、卸载或子会话轮询；已释放的仪表盘不会再打开窗格；Pi 退出时会等待 Rex 关闭窗格。
- 仪表盘能识别 Pi 在 Kitty 键盘协议下发送的按键（Esc、Enter、Tab、Ctrl+C），在全屏模式下响应点击和滚轮，并在 Rex 窗格中完整保留转义序列（此前按一下小键盘就会退出仪表盘）。
- 费用：支持图像的模型输出纯文本时不再按图像价格计费；声明了用量分项的回复（Antigravity）在所有地方都按各分项上游模型的价格计价，包括持久化记录和子会话；已从工具详情计入的子代理不会再通过其会话文件重复计入；多账号的 `google-sub-<n>` 和 `kimi` 通道保留等效 API 计价。
- Inspector 重新显示系统提示词和工具类别，并且只显示当前会话。
- `/metrics UPDATE`（任意大小写）执行更新而不是卸载；修改设置时会重新读取 `config.json`，不会再恢复 Pi Models 已迁走的账号通道。
- 子会话跟踪器只读取 Pi 会话文件，并且分块有界读取。
- 后台任务列表（Pi Background Task 的 `task_status`）不再显示为虚假的代理。
- 仪表盘会立即跟随 `/model` 和空闲状态。
- 退出时一次保存失败不再跳过其他检查点。
- 仪表盘套接字会校验数据帧、限制客户端数量，并能在会话被替换后继续工作。
- `/metrics accounts` 改为指向 Pi 的 `/login`：Pi Models 0.0.8 已没有 `/models` 命令。
- 更新检查能读取 npm 12 的输出，使用 Pi 的 `npmCommand` 设置，每天最多运行一次，失败时也算一次。
- provider 自行报告的费用（包括 $0）会被保留，不再被目录估算值取代。
- 即使活动结束时的记录无法保存，该活动也会结束，下一个提示不再被并入其中。
- `/metrics uninstall` 删除数据目录后，更新检查不再把版本记录写回；记录中的其他字段保持原样。
- 对用 `-e` 加载的包执行 `/metrics uninstall` 后，Pi Metrics 不再记录任何内容，新会话中不再恢复页脚，也不再响应其快捷键。
- 无法解析的 `config.json` 会被报告并保持原样：修改设置不再用默认值覆盖它。
- 服务商报告的 $0 在实时合计和从会话恢复的合计中都保持为 $0；对于占位轮次，代理不再报告用量。
- 在 Rex 面板中，未调用任何工具的 Codemode 运行的详情可以正常加载，不再一直显示“loading”。
- 非代理类工具（文件列表、商品搜索等）不再产生虚假的代理或计入子代理花费；只有报告了 usage 对象或会话的条目才会计入。
- 对用 `-e` 加载的包执行 `/metrics uninstall` 后，`/metrics` 只会提示已卸载；`config.json` 无法读取时，`/metrics uninstall` 会提醒它将连同其中的账户通道一起被删除。
- 回复流式输出期间，Main Session 节点显示实时的 TTFT 和速度。
- 即使所有条目都在实时窗口内，Home 和 End（`g` 和 `G`）也能在 Inspector、Codemode、Agents 和 Context 标签页中选中第一个和最后一个条目。
- 子会话跟踪器只跟踪当前会话的子会话：不在当前会话目录中的文件，以及声明了其他父会话的会话，都不会被读取。
- 工具运行期间通过 `pi.appendUsage()` 上报、又在工具 details 中重复出现的子代理用量只计一次。
- Pi Models 的 Kimi 账户按 Kimi Coding 的价格计价，即使这些账户已被删除；免费或本地 provider 的 $0 回复即使声明了 parts 也保持 $0；子会话中由 hook 生成的摘要按其自己的模型计价。
- `/tree` 之后，仍在旧分支上运行的子调用迟到的完成结果不会再挂到新分支上。
- 仪表盘：延迟到达的实时 tick 不再覆盖已结束的状态；不再读取数据的面板会被断开；客户端始终未连接的面板会在 15 秒后关闭；过大而无法发送的检查结果会以空结果返回；没有应答的请求会在 15 秒后结束加载状态。
- 仪表盘快捷键可以关闭它打开的覆盖层。
- 最多跟踪 1024 个子会话（原为 256 个）。
- README 不再列出从未生效的 `/metrics ui`、`/metrics open` 和 `/metrics close`；请使用 `/metrics pane`。
- `/metrics update` 使用 Pi 的 `npmCommand` 设置。
- 按 API 等价费率计价的花费（订阅和 Antigravity 回合）在页脚和报告中标为 `API-eq`：它是估算，不是实际扣费。
- “按模型”各行之和等于会话总计：回复之外的用量（缓存预热、工具自身的模型调用、压缩）记入其模型的行，未注明模型的用量单列一行。订阅模型下的压缩，以及详情抽屉中子 agent 的请求，显示计价后的费用而不是 $0。
- 缓存节省不再把缓存写入的溢价算作节省；只按图片输出计价的模型保留其价格；查询未命中后才注册的模型也能计价。
- 压缩的墙钟时间会显示在 Overview 的时间拆分中；单块的上下文注入不再被当成同一角色的已持久化消息；`sessionFile` 为 null 的子会话保留其 `sessionPath`。
- 在 socket 读取之间被拆开的中日韩文字和 emoji 会完整到达 Rex 窗格。
- README 列出仪表盘实际的按键（`+`/`-` 缩放，`Esc` 关闭详情，`q` 关闭仪表盘）、当前的吞吐量基准和 `orbit.pi-metrics.child.v1` 条目，不再写出已过时的版本号。

## 0.0.24 — 2026-12-13

### 变更

- 本版仅更新文档，无需更改设置或会话。

## 0.0.23 — 2026-12-13

### 新增

- 混合了多个模型的回复（例如带有 planner 与 executor 步骤的 Antigravity orchestrator 轮次）可以把 exact 用量拆分到 `orbitUsage.parts` 中。每部分按自己的模型计价并显示在各自的模型行中，回复在总计中仍只计一次；加总与回复用量不符的 parts 会被忽略。
- 长会话的每一个轮次、步骤和事件现在都能在仪表盘中查看。越过已显示的最旧一项（在 Inspector 中越过第一轮按 ↑，在轨迹页越过第一步按 ←、越过最旧事件按 ↓）会从 Pi Metrics 载入上一页（最多 1,000 项），Home 直接跳到最前，End 回到实时视图；窗格每个列表最多只保留实时窗口和一页较早的内容。轨迹图会滚动到所选步骤。
- 早于最近 64 个的 codemode 运行现在可以在 Codemode 页查看：在已显示的第一个运行处按 [，或按 Home，会从会话中的工具结果重建上一页的 64 个运行（含嵌套调用和模型调用），按 End 回到实时运行。运行编号从会话的第一个运行起算。

### 变更

- agent 树和未归入原生的子代理总计现在会随着子代理观测到达而原地更新。无论会话多大，每个子代理步骤的开销都相同，不再根据全部观测重建整棵树；只有当出现新 agent、agent 改挂到其他父级，或有其他来源开始为它提供数据时才会重建。页脚的活跃 agent 计数和最新 agent 也不再遍历全部观测。

### 修复

- 早于最近 500 条的轨迹事件会被从内存中丢弃；现在保留全部事件，并可按页载入。

## 0.0.22 — 2026-12-12

### 新增

- 分支上的 system 消息会作为 harness 轮次出现在 Inspector 中：轮次列表会写明它们改动了哪些 section 和工具，阅读器会显示它们设置或移除的每个 section，以及新增或移除的工具。
- Pi Metrics 会在会话开始时、以及任意扩展在 `orbit.pi-metrics.capabilities.request` 上询问时，于 `orbit.pi-metrics.capabilities` 广播它接受的观测契约，因此 Pi Antigravity 等生产方不必再读取已安装的 Pi Metrics 源码来选择契约。
- `--metrics-summary` 参数和 `summary.print` 设置会在 print（`-p`）或 JSON 运行结束时向 stderr 输出两行摘要：请求数、平均 TTFT、有效 TPS、token、费用（含子代理）和缓存命中率。stdout 只保留本次运行自身的输出。
- 仪表盘的模型面板会显示模型接受的输入（文本、图像）、Pi 为它提供的 thinking 级别及其请求限制（请求大小、每条消息和每个请求的图像数）。
- Inspector 会为最近 200 个响应各自保留其请求中注入但未保存的 harness 上下文（最多 8 段、每段 4,000 字符），因此较早的轮次也能显示其请求携带的内容；此前只有最新一轮可以。

### 变更

- assistant 消息可以用 `orbitUsage: { contract: "orbit.pi-metrics.usage.v1", kind }` 声明其 usage 是 `exact` 还是 `synthetic`；synthetic usage 永不计费。原先针对 Antigravity 占位 usage 的形状判断，现在只用于引入该标记之前写入的、未带标记的消息。
- Pi Metrics 写入会话的数据大幅减少：每个请求一条记录，每个活动在开始和结束时各一条汇总。不再写入 `request_start`、`first_observation`、`tool_start`、`tool_end`，也不再为每个响应写入临时 checkpoint（只有 Pi 在响应与其轮次结束之间关闭时才写入一条）；其他 agent 观测的运行中修订只保存在内存里，只保存最终修订（关闭时仍在运行的除外）。速率采样只有在打开新的 `recording.samples` 设置时才保存。旧版本写入的会话仍按原样恢复。被崩溃打断的响应现在恢复后显示为已中断、计时未知。

### 修复

- 页脚的 COST 现在会加上未计入 Pi 原生合计的子代理费用（Swarm worker、未带原生 usage 的子代理结果），显示为 `$原生 (+$子代理)`。页脚原本支持这种显示，但从未拿到子代理费用。
- 工具结果的 usage 不再按当前会话的模型计价。在订阅或 Antigravity 模型的会话里，codemode 脚本或其他工具上报了不带费用的 usage（例如在免费分类器上调用 `models.classify`）时，这些 token 原先会按会话模型的 API 价格计费；现在保留工具上报的费用，除非工具在 details 中写明了自己的 provider 和模型。
- 上报了 token 但没有费用的子代理（子代理结果、编排 details、v2 观测、已保存的委派记录），只要写明了订阅或 Antigravity 模型，就按与原生 usage 相同的方式以等效 API 价格计价，GRAND 合计不再把它们算作 $0。
- 在 codemode 内部调用的子代理和编排工具（codemode-only 会话里的所有工具都是这样调用的）现在会被正确收尾，并按最终 usage 只计一次。原先它们的实时记录会一直停在 `running`、费用停在第一次的部分值，恢复会话后还会消失，因为 Pi 不保存嵌套调用的结果；现在它们的子代理会保存为一条 `orbit.pi-metrics.child.v1` 记录。
- 上下文拆解现在会跟随 Pi 1.9 在对话中途记录的 system 消息：它们替换或移除的 section、新增的 section（例如后来加载的 `rex_terminal` 或 skill 列表），以及新增或移除的工具。原先只计算第一条 system 消息，被移除的 section 仍留在拆解里，后来新增的 section 和工具则缺失。
- 卸载不再改动 `enabledModels`（Pi Metrics 已不再注册任何 provider）；共享的包生命周期代码也只会改写全局的 `enabledModels`，绝不改写项目自己的列表。
- Codemode 会在内存中保留最近 64 次运行里每个嵌套调用的完整参数（例如整份要写入的文件）以及完整脚本。现在每个调用的参数最多保留 4 KB、脚本最多保留 16 KB（保留开头和结尾），并注明省略了多少。
- Codemode 实时更新只发送仍在执行的脚本，不再重复发送最近 64 次运行及其全部调用。仪表盘按调用 ID 合并更新。
- 仪表盘每次更新都会复制全部轮次和轨迹点，长会话中 Rex 侧边窗格和浮层会以平方级变慢。现在更新改为原地追加，仪表盘保留最近 1,000 个轮次、步骤和事件（总计仍覆盖整个会话）。较早的条目移出时，Inspector 的选中项和轨迹光标仍停留在原来的条目上。
- 落后的 Rex 窗格每次缓冲区排空都会收到一份完整快照，而大于 256 KiB 的快照会让它立刻再次落后，长会话中可能不停重发快照。现在窗格追上后只收到一次快照，最多每秒一次，快照传输期间增量更新照常发送。
- 每个带有编排结果（workflow、swarm、subagent 等）的工具轮次都会被计入 agent 树两次：一次来自会话同步，一次在轮次结束时，导致树被重建并发送两次；检查父级链接时也会遍历每个 agent 的完整祖先链。现在每个结果只计一次，检查也只访问每个 agent 一次。
- 在 Rex 窗格尚未打开完成时关闭或切换仪表盘，可能让新窗格及其服务继续运行，而 Pi Metrics 却认为它已关闭。现在打开、关闭和切换会按请求顺序逐个执行。
- 当 Pi 以 Bun 单文件二进制运行时，Rex 窗格会用 Pi 自身的可执行文件启动，而它无法运行 TypeScript 仪表盘客户端。现在这种情况下窗格改用 PATH 中的第一个 `node` 运行；找不到时仪表盘以浮层打开。
- 由扩展生成的压缩摘要或分支摘要在上报了 token 但没有费用时，会按会话模型计价，而 Pi Metrics 无从知道它实际用的模型。Pi 自己生成的摘要仍按所选模型计价（Pi 就是用它生成摘要）；扩展生成的摘要只有在 details 中写明 provider 和模型时才计价。

### 移除

- 账号通道以及 `/metrics accounts list|edit|import`（连同 `accounts.enabled` 设置）已移到 Pi Models，由它注册通道并通过 `/models accounts` 列出。`/metrics accounts` 现在只指向那里。留在 `~/.pi/agent/pi-metrics/config.json` 中的通道会保留，供 Pi Models 首次启动时移走，在此之前 Pi Metrics 会在启动时提示。
- `createSocketMetricsEmitter` 与 `PI_METRICS_BRIDGE_SOCK`：Pi Metrics 中没有任何代码监听这个 socket，跨进程子会话无法借它把数据传给父会话。子会话仍可通过工具 details 和子会话 tailer 上报，进程内的 SDK 子会话则通过 `createAgentMetricsBridge` 与 `createAgentMetricsBridgeV2` 上报。

## 0.0.21 — 2026-12-11

修复 `LazyRexBridge` 中 `/metrics pane <子命令>` 路由正则与切换会话后复用问题。

### 修复

- **修复 `/metrics pane <子命令>` 与仪表盘快捷键失效**：修正 `LazyRexBridge.handleCommand()` 中的正则（`/^pane(?:\s|$)/`），修复 0.0.20 中 `/metrics pane open|close|toggle|side|ratio` 与快捷键无法分发的问题。
- **修复 `/new` 或 `/resume` 后无法再次打开仪表盘**：将 `LazyRexBridge` 的单向销毁标志改为代际计数器，确保 `session_shutdown` 后在新会话中可以正常重建桥接实例。

## 0.0.20 — 2026-12-11

通过按需懒加载 Rex 仪表盘／桥接器、管理命令、包生命周期及遗留账号通道，加快 Pi 启动速度。

### 变更

- 将 Rex 仪表盘与桥接模块、`/metrics` 管理命令、包生命周期以及遗留账号通道注册改为按需懒加载，显著降低扩展冷启动耗时。

## 0.0.19 — 2026-12-10

新增 Pi 1.9.0 官方 Google AI Ultra 订阅等效 API 计费，并修复 `<codemode>` 上下文归类与 `promptCache` TTL 单位换算问题。

### 新增

- **支持 Pi 1.9.0 官方 Google AI Ultra 订阅计费（`google-ai-ultra`／`google-interactions`）**：官方 Google AI Ultra 订阅模型在 Pi 中返回 0 费率；Pi Metrics 现将其（以及任意零费率的已注册 OAuth 订阅 provider）识别为订阅渠道（`(sub)`／`SUB`），并基于 Pi 标准 `google` 目录费率精准计算等效 API 美元费用、按模型汇总及缓存节省／浪费——同时继续确保绝不对本地免费模型（`llama.cpp`、`ollama`、`:free` 等）错误计价。

### 变更

- 账号通道（`accounts.ts`）在读取 `models-store.json` 的同时遵循 Pi 原生 `RefreshModelsContext.stored`，原样保留上游 `thinkingLevelMap`、`label` 与 `rank`，并在 `accounts.channels` 误填 `base: "google-ai-ultra"` 时提示直接使用 Pi 原生 `/login google-ai-ultra`。
- 统一 Pi 官方目录索引元数据（在 `package.json` 中补充 `homepage`、`bugs`、规范 `repository.url` 与 `keywords`，并将 `description` 收敛至 npm／官方目录不截断的长度），同时在中英文 README 顶部补充包徽章。

### 修复

- **Pi 1.9.0 `<codemode>` 系统提示词分段归类**：上下文构成现将 Pi 1.9.0 新增的 `codemode`（及 `mcp_servers`）系统提示词分段归入 `Tool & Codemode Definitions`（`tool_defs`），不再误归为 `Harness-Injected Context`。
- **修复 `promptCache` 秒／毫秒单位混用**：Pi 模型目录中的 `promptCache.short`／`long` 单位为秒（如 `300`／`3600`）而非毫秒；`promptCacheTtls()` 与 `activeCacheTtlMs()` 现正确按 `* 1000` 转为毫秒（同时兼容旧字段 `shortTtlMs`/`longTtlMs`），修复仪表盘 `CacheTTL` 误显为 `300ms/3.6s` 以及间隔超过 0.3 秒即误判 `idle_ttl` 的问题。

### 从 0.0.18 升级

- 执行 `pi update npm:@orbit-labs-ai/pi-metrics` 或 `/metrics update`，然后执行 `/reload`。

## 0.0.18 — 2026-12-08

从 npm 安装 Pi Metrics 后，仪表盘分屏可以正常打开。

### 修复

- 在 Rex 内，只要 Pi Metrics 来自 npm，`/metrics pane` 和仪表盘快捷键打开的分屏显示的是 Node 错误而不是仪表盘：Node 不会为 `node_modules` 下的文件剥离 TypeScript 类型，而分屏客户端正是从那里运行。现在客户端的四个模块会先复制到仪表盘的私有临时目录（关闭仪表盘时删除）再从那里运行。源码检出仍在原处运行。

### 从 0.0.17 升级

- 执行 `pi update npm:@orbit-labs-ai/pi-metrics`，然后执行 `/reload`。

## 0.0.17 — 2026-12-08

EFF TPS 只计入在流式区间内解码的输出，隐藏推理之后的简短回答不再显示不可能的速率。

### 新增

- Agent 观测（契约 v1 与 v2）接受可选字段 `reasoningStreamed`：为 `false` 时表示所报告的推理在首个 token 之前已解码完毕，该 agent 的 EFF TPS 不计入这部分推理。随包的 SDK bridge 会上报该字段。仅向 Pi Metrics 0.0.17 及以上版本发送；更早的版本会拒绝含未知字段的观测。

### 变更

- `/metrics` 说明 EFF TPS 是解码输出除以流式区间。

### 修复

- **EFF TPS 不再计入提供方未流式输出的推理。** 首个可见 token 到达之前的推理时间计入 TTFT。若输出全是隐藏推理，则不显示速率（`hidden-output-only`）。重新打开会话时，Pi Metrics 会重算 0.0.16 及更早版本保存的运行速率。
- 在请求完成前不到 25 ms 到达的单个数据块不再从这段近乎为零的区间得出速率，无论数据块是哪种类型（此前只处理单个工具调用数据块）。若提供方自身的流式计时覆盖至少 25 ms 则采用它，否则该请求没有速率。
- 仪表盘 socket 监听失败时，仪表盘服务器仍订阅着会话更新。
- 即使两个版本包含的模块不同，`npm run bench` 也能再次比较它们的性能。短任务的耗时取多次运行的中位数。

### 从 0.0.16 升级

- 执行 `pi update npm:@orbit-labs-ai/pi-metrics`，然后执行 `/reload`。已保存的记录无需迁移。

## 0.0.16 — 2026-12-07

`/metrics uninstall` 会立即把账号通道从 Pi 中移除。

### 修复

- Pi 会把已注册的 provider 保留到重启为止，因此 `/metrics uninstall` 之后账号通道仍出现在 `/model` 和 `/login` 中，被镜像的内置 provider 也仍带着“(built-in, unused)”名称。现在卸载会取消注册 Pi Metrics 注册过的所有 provider：通道、改名的内置 provider 和标签。
- 卸载确认框把每个通道要移除的模型都写作 `<通道>/*`（此前只有最后一个通道带 `/*`）。
- 使用指南说明：关闭通道或用 `/metrics accounts edit` 删除某个通道，要在重启 Pi 后才完全生效。

## 0.0.15 — 2026-12-07

### 新增

- **覆盖所有开关的统一设置（`settings.ts`、`commands.ts`）**：`/metrics settings` 打开 Pi 的设置列表，`/metrics set <key> <value>` 修改取值，`/metrics reset <key>|all` 恢复默认。键统一采用 `<group>.<name>` 命名——`footer.enabled`、`footer.collapsed`、`pane.side`、`pane.ratio`、`keys.footer`、`keys.dashboard`、`accounts.enabled`、`update.check`——只保存修改过的值，存放在 `~/.pi/agent/pi-metrics/config.json`。修改立即作用于当前会话（快捷键和通道在 `/reload` 后生效），`/metrics pane side|ratio` 的选择会被记住。
- **账号通道（`accounts.ts`）**，由原 `~/.pi/agent/extensions/model-accounts.ts` 合并而来：`<company>-<sub|api>-<n>` 形式的 provider id 以单一登录方式镜像一个内置 provider，因此同一 provider 的多个账号、或订阅与 API key 可以同时使用。`/metrics accounts` 列出通道，`edit` 以 JSON 修改，`import` 把旧扩展的通道移入设置并删除该文件。`sub` 通道按订阅用量计费。
- **包生命周期（`package-lifecycle.ts`）**：`/metrics update` 通过 Pi 的包管理器就地升级并重载；`update.check` 每天检查一次新版本。`/metrics uninstall` 删除包登记、`~/.pi/agent/pi-metrics/` 以及 `enabledModels` 中这些通道的模型，然后重载。已安装版本记录在 `state.json` 中。
- `/metrics help`，以及子命令、设置键和取值的补全（已输入完整的词不再重复提供，按 Enter 即可执行）。

### 变更

- **随平台而定的快捷键（`keys.ts`）**：macOS 默认使用 ⌃⇧M（页脚）和 ⌃⇧B（仪表盘），因为在 macOS 终端中 Option 会输入字符，而 Ctrl+Shift+D 由 Pi 留给自己的调试日志；Linux 和 Windows 保留 Alt+M 和 Alt+Shift+M。所有提示都按所在平台的写法显示，两个快捷键都可以修改或关闭。
- Pi Metrics 既能识别 Pi Antigravity 0.0.3 的会话，也能识别更早版本的会话。

### 修复

- 如果提供方在回复结束前不到 25 毫秒才通过一个 `toolcall_delta` 一次性发出缓冲的工具调用，Pi Metrics 会采用 `message.providerTiming` 中的流式时长，并在 TTFT 不超过响应时长时采用该 TTFT。没有可靠时长时，速率显示为不可用（`unknown-stream-duration`），避免高估。
- Pi Metrics 可识别早期的 Antigravity 提供方及执行器别名 `gemini-flash-worker-agy`。已计费的 `toolUse` 轮次不再被误判为合成工具用量。

### 从 0.0.14 升级

- 执行 `pi update npm:@orbit-labs-ai/pi-metrics`，然后执行 `/reload`。
- 如果你用过 `~/.pi/agent/extensions/model-accounts.ts`，请执行 `/metrics accounts import`。在此之前 Pi Metrics 不注册自己的通道，因此不会重复注册任何 provider。
- 在 macOS 上，页脚和仪表盘快捷键现为 ⌃⇧M 和 ⌃⇧B；可用 `/metrics set keys.footer <shortcut>` 和 `keys.dashboard` 改为其他组合。

## 0.0.14 — 2026-12-06

### 新增

- **Rex 实时侧边栏与六标签页交互式仪表盘（`dashboard-protocol.ts`、`dashboard-render.ts`、`rex-pane.ts`、`rex-bridge.ts`）**：通过 `/metrics pane`（别名 `/metrics ui`、`/metrics open`、`/metrics close`，快捷键 `Alt+Shift+M`）打开，支持 `open|close|toggle|focus|ratio <20-70>|side <right|left|below>`。采用零外部依赖的 Node TUI 客户端，通过仅限当前用户访问（`0700`/`0600`）的 Unix 域套接字通信，支持备用屏幕同步输出（`?2026h`）、SGR 鼠标与键盘导航、明暗主题切换（`t`）、零孤儿进程退出，以及非 Rex 交互式 TUI 的覆盖层回退。在 print（`-p`）、JSON、RPC、ACP（`pi-acp`）及子 agent 进程（`PI_SUBAGENT_*`）中严格禁用；关闭时零空闲开销。
- **六个实时可视化与检视标签页**：
  - **Overview（`1`）**：当前模型参数（`provider`、`model`、`responseModel`、上下文窗口、最大输出 token、thinking 级别／预算、`(sub)` 订阅标记、费率与档位）、Grand 总计 vs. 原生会话 + 未归入原生子 agent + 独立 Translator 计费、缓存节省／浪费／健康诊断、TTFT／TPOT／EFF／OBS TPS、墙钟耗时拆分、上下文进度条、分模型明细及 HTTP 重试。
  - **Agents（`2`）**：覆盖全部七种多 agent 编排模式（**Workflow**、**Ultra**、**Swarm**、**Boost**、**Teamwork**、**Orchestrator**、**Subagent**）以及 **Main**、**Codemode** 和 **Translator**，提供对齐的模式汇总表、无环父子层级树、可空 `exitCode`，以及按需加载的单 agent 请求检视。
  - **Context（`3`）**：多分类分段上下文占用条（含自动压缩阈值与缓存前缀边界）、按 10 个类别排序的明细（系统提示词、项目规则／指令、Skills、工具／Codemode、Harness 注入、用户／助手／思考／工具消息、压缩摘要）、延迟／未加载资源列表，按 `Enter` 可直接跳转至 Inspector。
  - **Inspector（`4`）**：分栏／下钻全文阅读器，提供 8 种筛选与 `/` 实时搜索，按需读取每一轮对话、Pi `SystemMessage.sections`、Harness 注入的 `custom`／`rex_terminal` 块、临时 `context` hook 注入以及可折叠的思考／工具块全文——且绝不把提示词或消息正文写入指标会话条目。
  - **Trajectory（`5`）**：实时 agent 树条、堆叠式 CacheRead／Fresh／CacheWrite 回合柱状图（含压缩／重试／切模型／错误／缓存保温标记及游标提示）、Cost／TTFT／TPS 趋势折线，以及实时时间序事件流。
  - **Codemode（`6`）**：实时与峰值并发度、并行加速比（`work/wall`）、执行记录切换（`[`/`]`）、可缩放（`1×`/`2×`/`4×`）的重叠甘特瀑布图，展示并行异步 `tools.*` 调用与嵌套 `modelCall`（`models.classify`、`models.generateImages` 等）的耗时、合并用量／费用及单 span 详情。
- **多 agent v2 计费与异步子会话尾随（`agents.ts`、`agent-bridge.ts`、`translator.ts`）**：新增纯数值扩展契约 `orbit.pi-metrics.agent.v2`（`AGENT_EVENT_V2`）与 `createAgentMetricsBridgeV2`（完整输入／输出／推理／图像输出／缓存读写／1h 缓存写／费用／上下文／编排模式／父子层级）、严格可选的 `createSocketMetricsEmitter`（`PI_METRICS_BRIDGE_SOCK`）、支持全部七种模式的通用 `extractOrchestrationRecords`、可选的异步按字节偏移 `ChildSessionTailer`、无重复计费的 `MultiAgentRollup`，以及增量 `TranslatorLedger`。
- `npm run bench` 将当前工作区与通过 `BENCH_BASE_REF` 指定的 Git 版本进行对比，并检查结果是否一致。

### 变更

- Pi Metrics 只处理新增条目，不再每轮扫描整个会话。模型价格和页脚布局可以复用，每次 Codemode 运行只保存一条 `codemode_summary`。
- npm 包包含仪表盘及其 Rex 窗格，未增加运行时依赖。

### 修复

- **Pi 1.5–1.8 用量、计费与分支准确性**：`snapshotUsage` 保留 Pi 1.8 的 `imageOutput <= output`（同时继续在持久化 v2 记录中排除 `cost.totalFromProvider`，并区分 provider 实付费用与价目表估算）；`parseTranslatorReceipt` 接受可选的 Pi 1.5+ `cost.totalFromProvider: boolean` 与 Pi 1.8 `imageOutput <= output`，不再误拒有效收据；`sessionTotals` 沿 `entry.parentId` 树在同级分支间解析 `(provider, model)` 并为零费用 `toolResult` 解析目录价格；`getCostCatalog` 覆盖 `classifier`／`image` 模型、`compat.allowedFallbackModels` 与多账号通道。
- **子 agent 与多 agent 计费边界**：`subagentUsage` 接受 `exitCode: number | null`（Pi 1.8 中被中止／信号终止的子进程）以及标量或 `{ total }` 对象格式的 `usage.cost`；`matchToolResultEntryIds` 处理 Pi 1.8 `flatMap` 索引偏移以准确对齐 `toolResults` 与持久化 entry ID；`MultiAgentRollup` 准确计入未归入原生统计的标准 `subagent` 与并行兄弟 worker 用量，同时绝不重复累加原生 `toolResult.usage` 或 `pi.appendUsage` 条目。
- **缓存健康诊断与订阅标注**：`CacheHealthTracker` 对齐 Pi 1.8 的 1,024-token 噪声阈值，正确处理压缩／`cache_warm` 重置，追踪缓存节省／浪费／驱逐／TTL 过期／切模型事件，并为订阅制模型标注 `(sub)`。

### 说明

- 父会话测量 schema **2**、agent 契约 **1**（`orbit.pi-metrics.agent.v1`）、委托契约 **1**（`orbit.pi-metrics.delegation.v1`）与 Translator 收据契约 **1**（`orbit.translator.usage.v1`）保持完全向后兼容；`orbit.pi-metrics.agent.v2` 为纯增量且严格可选。现有会话无需迁移即可读取。

## 0.0.13 — 2026-12-03

### 变更

- Translator 回执和代理报告现在用同一套规则校验数字和对象。测量格式与设置不变。

### 说明

- 从 0.0.12 升级为可选。

## 0.0.12 — 2026-12-02

### 新增

- 新增 `npm run link-host-types`：把已安装的 Pi SDK 及其附带的类型包链接到 `node_modules/`；新增与类型检查选项一致的 `tsconfig.json`，让编辑器或语言服务器用真实宿主声明检查源码。两者都不进入 npm 包。

### 变更

- 更新了两种语言指南中的语言切换链接和表格。测量格式与设置不变。

### 说明

- 从 0.0.11 升级为可选。

## 0.0.11 — 2026-12-02

### 变更

- 为零费率的 Antigravity/agy 桥接模型（同时支持 ACP 与 `-p`/stream-json 引擎）从 Pi 模型注册表解析标准价目表计费，支持模型别名与 reasoning-effort 后缀归一化，同时不会给本身免费的本地模型计费。
- 合成工具用量不计入费用、会话总量和缓存命中率。`toolUse` 轮次等待期间若没有上报用量，页脚和 `/metrics` 会保留当前分支上次报告的命中率。
- 摘要中的费用统一了显示格式。

## 0.0.10 — 2026-11-27

### 变更

- `/metrics` 使用 Pi 1.6.1 的 `after_provider_response` 事件，按状态码汇总当前分支观测到的 HTTP 4xx/5xx 尝试。一次重试不等于一个失败回合。只保存状态码，不保存响应头或正文；延迟和用量统计不变。覆盖范围取决于传输方式。

## 0.0.9 — 2026-11-10

### 变更

- 说明指标记录与 Pi 1.5 用量的关系。Pi 1.5 在用量中新增可选布尔字段 `cost.totalFromProvider`：`cost.total` 是 provider 报告的实际计费费用时为 true，是按价目表估算时为 false 或缺失。记录只保留白名单中的数值用量，不复制该字段；需要时请从 `messageEntryId` 指向的 assistant 条目读取。

### 说明

- 运行时代码、测量 schema 和设置均未改变；从 0.0.8 升级为可选。

## 0.0.8 — 2026-10-29

### 变更

- 包内 `LICENSE` 和 README 署名的版权人改为 Orbit Labs，不再是“Orbit Labs contributors”，与仓库许可证一致。MIT 许可条款不变。

### 说明

- 运行时代码、测量 schema 和设置均未改变；从 0.0.7 升级为可选。

## 0.0.7 — 2026-10-28

Translator 回执小计与会话原生用量分开显示。

### 修复

- Pi 记录用量时会更新原生总量，其中已包含顶层工具上报的子代理用量。子代理明细只展示用量构成，不重复计入。详情会区分整个会话的用量、当前活动的性能，以及当前分支的上下文和缓存命中率。

### 新增

- 在 `/metrics` 和 `/metrics details` 中独立显示 **Translator reported usage（Translator 已报告用量）**，读取整个会话的数值型 `orbit.translator.usage.v1` 逐次尝试收据。显示已报告小计及 provider／model／方向／状态明细；原生页脚总量、提示词处理和性能计算不变。不显示合并账单：子会话翻译收据可能永远不到达父会话。
- 校验收据字段和数值用量，跨分支／恢复按请求 ID 去重，排除冲突 ID，报告被忽略的数据，绝不累加旧 Translator outcome 聚合记录。缺少收据显示不可用（从升级兼容 Translator 后开始报告）；`usage: null` 表示未报告，不是免费。数值零费用也不能证明请求免费。

### 变更

- npm 包包含运行时模块、包清单、双语指南和更新日志，以及 MIT 许可证。插件直接使用 Pi 提供的包，不增加外部依赖。
- 两种语言的指南都说明了如何安装指定的 npm 版本、单次加载、从本地 0.0.6 副本升级及卸载。现有会话和数据格式不变。接收回执需要兼容版本的 Translator。

## 0.0.6 — 2026-10-22

页脚和 `/metrics` 现在可以把显式接入的子／其他 agent 的 TTFT／TPS 与父会话分开显示，折叠单行页脚优先显示父会话 TTFT／TPS。

### 新增

- 为显式接入的子／其他 agent 提供独立、按分支显示的请求 TTFT／EFF TPS。新增仅数值的 `orbit.pi-metrics.agent.v1` 总线／工具 details 契约及子 Pi SDK 会话 `createAgentMetricsBridge`，使用本地单调时钟、最终用量、归属校验、持久去重、中断处理和明确覆盖率。不启动子进程、不包装 provider、不额外调用模型，也不自动注入 IPC。
- 从随 Pi 1.3.0 附带的 `subagent` single／parallel／chain details 结构导入最终仅用量报告。该工具不提供请求／delta 时钟；没有接入时 TTFT／TPS 保持不可用，绝不从工具墙钟时长推算。Agent 记录及 details 用量不会抬高父会话性能指标或 Pi 原生 token／费用总量。
- 按空间显示独立的 agent 性能／状态；`/metrics` 和详情保留全部 agent 标识、模型／计时／用量字段、覆盖率及被拒绝事件次数。

### 变更

- 折叠单行页脚优先显示父会话 TTFT／TPS，保留与展开视图一致的历史／待完成／临时标记。上下文警告、活跃状态及带归属的 agent 性能优先于可选模型／路径信息，隐藏值仍可在详情查看。展开行数上限、父请求／活动语义及父会话测量 schema 2 不变。

## 0.0.5 — 2026-10-18

### 变更

- 保留页脚已有符号，改进间距和字重层级：工作目录加粗并使用强调色，数值加粗，次要标签较淡。展开最多三行，活跃状态与末行共用空间；长路径保留目录末尾，放不下的指标显示省略数量而非增加行数。
- 新增单行折叠视图、fullscreen 鼠标按钮、`Alt+M` 及 `/metrics footer collapse|expand|toggle`。高上下文占用提示独立于长模型名称保留。布局切换不停止记录，也不抢回其他扩展拥有的页脚。
- 默认只隐藏精确匹配的已知空闲状态（`LSP: idle` 及零后台任务）；警告／错误状态优先，保留未知状态和原扩展状态数据。
- 新增 `/metrics details`，查看／复制全部指标及状态，包括溢出项和隐藏的空闲状态。原生编辑器中的修改即使提交也会丢弃，不产生模型请求或会话条目。不安装字体、不修改终端设置、不改变测量／schema，也不新增持久布局偏好。

## 0.0.4 — 2026-10-14

### 变更

- 精简扩展内部实现，测量内容和保存内容均不变：请求与活动使用同一套首次到达记录逻辑，求和与平均值改用共享工具函数，分支读取通过一个小函数查找活动摘要，恢复会话或执行 `/metrics` 时只读取一次分支记录，页脚的标题、性能和用量几行分别渲染。会话中保存的条目保持原有 schema 和字段，现有会话照常读取，页脚和 `/metrics` 的输出不变。

### 说明

- 常规补丁发布。无需修改配置或会话。如需使用，请把新版本复制到一个全新目录，并按 README 中 **更新** 一段的说明切换包注册路径。

## 0.0.3 — 2026-10-10

### 修复

- EFF TPS 跨工具调用、新内容、续接请求及新活动保留上次有效估计，直到新的估计将其替换。保留值标为 `last`；记录中的待完成／不完整覆盖及 `/metrics` 计算保持不变。
- 从当前分支已定稿的记录恢复保留估计，不将临时响应 checkpoint 当作最终测量，也不把旧值带入新会话。
- 没有正值实时估计时隐藏 OBS TPS，包括初始等待和速率衰减归零的静默窗口。滚动速率重新为正时恢复实时显示；会话仍保存零值／静默采样。

## 0.0.2 — 2026-10-10

### 修复

- EFF TPS 改为用已报告输出量除以首次观测到 token 至响应完成的时间，估计解码速度。每个请求的初始等待（TTFT）均被排除，包括工具轮次之间的请求；OBS TPS 仍是独立、实时变化的滚动估计。
- 流时长未知或不为正的请求显示 EFF TPS 不可用，不退回使用完整请求时间。已报告推理量仍只计入一次；隐藏推理及缓冲可能影响该客户端观测估算。
- 在已保存的流时长可用时重算历史请求／活动速率，不改写会话历史。新记录标明以流时长计算吞吐量的口径，并单独保留完整请求时长。
- Pi 在工具执行期间关闭时，中断的活动不再保留临时 EFF TPS。恢复不完整活动后显示速率不可用，包括此前已保存的中断汇总。

## 0.0.1 — 2026-10-10

### 新增

- 适用于 Pi 1.1.0+ 的主题感知页脚，显示活动 TTFT、请求有效吞吐量、独立标注的近似已观测流速率、上下文／缓存信息及 Pi 原生全会话用量／费用。保留其他扩展状态文字；无终端界面时继续记录，但不安装页脚。
- `/metrics` 当前分支汇总及覆盖数量、`/metrics footer on|off` 和 `--metrics-no-footer`。不额外调用模型，不变换提示词。
- Pi 会话内的 schema 2 请求、活动及 trace entry，包含逐请求延迟、推理用量、工具计时、计时定义、捕获状态、临时 checkpoint 及持久化 assistant ID。
- 每 128 个样本分批保存所有实际产生的数值采样点，不丢弃静默等待阶段。首次观测及响应结束 checkpoint 在工具完成前保存计时。工具 ID 按请求区分；并行／嵌套工具墙钟时长按区间并集计算。
- 加载、Git 仓库外稳定副本安装／更新、指标定义、隐私、失败处理及保留会话历史卸载的双语指南。

### 变更

- 主 TTFT 改为活动首次观测到内容的延迟，跨工具轮次及自动续接循环保持不变，直到 `agent_settled`；逐请求 TTFT 另行保留。
- 完成吞吐量改为标准化输出量除以**完整请求耗时**，包含首 delta 前的静默阶段。已报告推理量本就属于输出，不再额外相加。旧版从首个可见 delta 开始的分母可能夸大包含推理的速率。
- 页脚区分 `EFF TPS` 和 `OBS TPS ≈`。请求尚未完成或活动覆盖不完整时，不显示貌似最终的速率。`/metrics` 明确报告已覆盖／已记录请求数。
- 被 UI 隐藏的思考仍计入；被 provider 隐藏的思考通过标准化最终用量及完整请求时间计入。无法观测的隐藏 token 数／时长保持 null。标准化推理细分为零／缺失不能证明没有思考。
- 移除降采样及 1,200 点历史上限。完整保留会增加会话文件及内存历史体积；崩溃仍可能丢失未刷新的批次或最终记录。存储失败会报告并标为不完整。
- 现有 schema 1 entry 原样保留。读取时从已保存的完整时长重算符合条件的请求速率，不补造旧版活动分组，也不恢复已丢弃的样本。

### 修复

- 宿主依赖查找支持 npm 嵌套布局及 pnpm 风格的 SDK／依赖符号链接，包括 SDK 入口本身为符号链接的情况。
- 直接释放 SDK 后收到迟到的活动结束通知时，不再使用已失效 context。保留部分／中断 checkpoint，不将其伪装为完成活动。
- 请求被后续 context 取代时保留部分测量；准备阶段失败后正确重置采样计数。
- 近似到达速率窗口在请求开始处而非首次到达处截断，避免把首个块的计数除以它到达之后的短时间，夸大启动阶段速率。

### 限制

- 指标是客户端观测，不是服务端首 token／解码计时。Provider 用量可能不完整，无法重建隐藏内部推理。原生全会话计量包含辅助工作，但对话吞吐量不包含。
