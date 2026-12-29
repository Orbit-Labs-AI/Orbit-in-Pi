# Pi Rich Content

[English](./README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-rich-content?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-rich-content)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-rich-content)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

在对话旁的查看器里打开文档、图片和模型做的页面。选中其中或回答里的任何部分，就能写批注回复，或另开对话追问。输入框边写边显示排好版的 Markdown，终端里直接显示 KaTeX 公式、Mermaid 图表和表格。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="Pi 展示 [Word #1] 和 [Sheet #2] 标签、排版后的表格与数学公式，以及在对话旁打开的 annual-report.docx" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-rich-content
```

## 安装

安装后在 Pi 里运行 `/reload`（或重启 Pi），再运行 `/rich demo` 看看公式、表格和图表效果，或用 `/rich setup` 检查当前终端的能力。

- **运行要求：** macOS 或 Linux 上的 Node.js 22.19+。查看器、文档阅读和 Mermaid 图表需要 Chrome 或 Chromium（自动查找，也可以用 `render.browser` 指定路径）。在终端里显示图片需要 Kitty Unicode 占位符，**Ghostty**、**Kitty** 和 **Rex** 都支持。macOS 上运行 `/rich setup install` 会用 Homebrew 安装 Ghostty。
- **独立版 Pi：** 只要 `PATH` 里有 `node`，单文件下载的 Pi 也能用查看器。没有 Node.js 时，Pi 仍会保存生成的页面，并在对话里写明文件位置。
- **普通终端也能用：** 查看器会打开独立浏览器窗口；表格、标题、HTML、代码框和 Unicode 数学公式照常在终端里排版。想在自己的浏览器里看回答，运行 `/rich preview` 或 `/rich export`。
- **更新：** `/rich update` 会安装最新版本并重载 Pi，设置保持不变。如果 Pi Rich Content 是随 Orbit in Pi 安装的，更新的是整个整合包。更新说明较长时，除了摘要，还可以点 **All notes** 或按 `v` 阅读全文，再决定是否更新。之后请在其他已打开的 Pi 窗口里各运行一次 `/reload`：在那之前，artifact 和部分 `/rich` 命令在那里无法使用。

## 功能

### 在对话旁打开文档、图片和 artifact

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/viewer.zh-CN.dark.svg">
  <img alt="Rex 窗口分成左右两个窗格：点击左侧 Pi 里的 [Word #1]，annual-report.docx 在右侧独立查看器窗格里打开，顶部有 Select、Open、Dock、More、Close 按钮，底部提示 Esc back to the chat；按住 Command 单击用系统默认应用打开" src="./assets/viewer.zh-CN.light.svg" width="840">
</picture>

- **点附件标签就能打开文件：** 输入框里、输入框上方的草稿栏里和已发送消息里的标签都可以点。按住 Command 单击（Linux 为 Ctrl）改用默认应用打开。查看器直接读原文件，不复制，文件改动后自动刷新。回答里的文档链接也在这里打开，源码链接用你的编辑器打开。
- **标签在整个会话里连续编号，** 例如这条消息的 `[Word #1]`、下一条的 `[Image #2]`，重载或恢复会话后接着编。标签类型有 `Image`、`PDF`、`Word`、`Sheet`、`Slides`、`Archive`、`Audio`、`Video`、`Folder` 和 `File`。待发送的文件和回复较多时，草稿栏只列短标签和光标所在项的详情，点 **+N more** 查看全部。
- **模型可以给你看能操作的页面。** 它的 `artifact` 工具会在查看器里打开交互式的 HTML、CSS、JavaScript 页面，或任意受支持的文件。页面里的按钮可以把你的选择作为下一条消息发回来。
- **最新的 artifact 点一下就到。** 在全屏 Pi 里，它的标题显示在输入框下方那一行；装了后台任务插件时，两者共用这一行。点一下打开，再点一下收起查看器。两种终端模式都可以在输入框为空时按 `↓`，用 `←`、`→` 选择，按 `Enter` 打开。标题随当前分支变化。
- **浏览会话里的全部内容：** 用 `‹` 和 `›`，或 `Ctrl+N` 和 `Ctrl+P`，依次查看当前分支里的图片、文档、artifact 和草稿附件。计数是在这些条目里的位置，不是标签的编号。`Ctrl+O` 用默认应用打开当前条目。
- **显示不全的都能看全。** 点标题栏里的 **More** 或按 `F1`，可以看到完整的标题和路径、上一条提示，以及标题栏放不下的全部操作。页面提出的问题、它想打开的网址，以及工作目录以外的长路径，都要按 `Enter` 逐屏看到末尾才能同意，随时可以按 `Esc` 拒绝。

### 大小屏幕都能读文档

焦点在文档里时，按 `/` 搜索（`Enter` 和 `Shift+Enter` 跳到下一处或上一处），按 `o` 打开目录，按 `g` 跳到页码、行号或 `B12` 这样的单元格，用 `+`、`-`、`0` 缩放。出现 **Source** 时，按 `v` 在预览和原文之间切换；结构化文件解析失败时，会直接显示原文并说明原因。`Esc` 先关闭查看器里打开的东西（例如搜索框），再把键盘焦点交回对话。

屏幕较小时，点 `⋯` 或按 `m` 找到放不下的操作。如果 Word、PowerPoint 和 PDF 的字缩得太小，查看器会自动切到 **Text**，按 `v` 回到原版页面。手动选过视图后，调整窗口大小不会再切换。没有文字层的扫描件始终显示原版页面。代码、日志和树形结构里的长行会折行；单元格显示不全时，点一下就能在表格下方读到完整的值。

| 文件 | 能做什么 |
| --- | --- |
| PDF、Word、PowerPoint、OpenDocument、旧版 `.doc` 和 `.ppt`、RTF（macOS） | 翻页看幻灯片、输入密码解锁、复制文字保留分段。大 PDF 按需分段加载；较长的 Word 和幻灯片在后续页面排版期间就能先看前几页。 |
| Excel、`.xls`、`.ods` | 跳转到工作表或单元格。在目录里选 **Sort and filter this sheet** 按数值排序筛选，选 **Back to sheet** 回到原版式。`.xlsx` 和 `.xlsm` 缺少公式结果时只算给查看器看，不改原文件。 |
| CSV、TSV、SQLite（`.db`、`.sqlite`、`.sqlite3`）、Parquet | 按列值排序、筛选行、拖选单元格以制表符分列复制（CSV/TSV 首行固定在顶部）。SQLite 只读已保存的普通表，不读视图和 WAL 未合并改动。数据库预览上限为 32 张表、每表 256 列和 10,000 行，总计 150,000 个单元格和 4 MB 数据，超出时会提示。 |
| Jupyter `.ipynb` | 查看含 KaTeX 公式的 Markdown、代码以及已保存的文字、表格、图片和报错，不执行单元格；无法显示的输出会在原处标明。 |
| JSON、GeoJSON、YAML、TOML、XML、XSD、XSL | 折叠嵌套层级，搜索时自动展开命中分支。 |
| `.diff`、`.patch` | 并排对照补丁的新旧两版，窗口较窄时上下对照。从任意一侧复制时不混入另一侧。 |
| 源码、文本与日志 | 按缩进折叠代码块并跳转到行号。大文件通过 **Earlier** 和 **Later** 分段加载，搜索按 `Enter` 跨段继续，全选会复制当前整段内容。文本和 CSV/TSV 也支持 GB 18030。 |
| Markdown、EPUB、`.eml` | 按标题或章节跳转，或离线阅读邮件正文和附件名，不加载外部图片。 |
| 文件夹、ZIP、TAR、TGZ、GZIP | 按名称和大小排序筛选，不解压到磁盘。文件夹最多显示 2,000 个非隐藏项；压缩包上限为 20,000 项、4 MB ZIP 目录或 128 MB 解压流数据。 |
| TTF、OTF、WOFF、WOFF2 | 预览中文和拉丁字母样张，或输入自定义文字试看字体。 |
| Mermaid `.mmd`、`.mermaid`、`.excalidraw`、`.drawio`、`.canvas`、`.dot` | 离线查看 Mermaid 图表；其余绘图显示基本形状、文字和连线（draw.io 显示第一张图，DOT 支持简单图形）。 |
| Pages、Numbers、Keynote | 读取文件里自带的 PDF 或预览图（前提是保存时包含了预览）。 |
| 图片、音频、视频、HTML 和 SVG | 大尺寸 PNG/JPEG/GIF/WebP 照片（上限 64 MB / 50 MP）先按 Exif 方向显示适配预览；滚轮或 `+`/`-` 缩放，拖动或方向键平移，`0` 适应窗口，`1` 或双击切到 1:1（停下后按原图像素重新锐化可见区域）。同时支持播放音视频和交互式本地页面；macOS 上通过临时 PNG 预览 HEIC、TIFF 和 PSD。 |

### 查看器放在独立窗格里，或放进 Pi

- **一个查看器，两个位置：** 在 **Rex**、开启图形透传的 **tmux**，以及开启远程控制的 **WezTerm** 和 **Kitty** 里，它默认占用一个独立窗格。侧栏（Dock）则与全屏 Pi 共用屏幕，需要 Kitty 图片占位符，不能在 tmux 里使用。按 `⌃⇧E`（其他平台为 `Ctrl+Alt+E`）、点标题栏的 **Dock** 或 **Pane**，或运行 `/rich set viewer.place dock`，就能移动已打开的查看器。页面还是同一个：表单输入、滚动位置、缩放和键盘焦点都不变，窗格会回到原来的方向和宽度。Pi 会记住这次选择。在侧栏里按 `Alt+Enter`，可在并排和全屏之间切换。
- **收起来，稍后接着看：** 按 `⌃⇧V`（其他平台为 `Ctrl+Alt+V`）打开查看器，优先显示等待中的 artifact。再按一次会收起查看器、交还窗格，并暂停页面，最多保留十分钟；下次按下时一起恢复。如果你正在输入框里写东西，键盘焦点不会被抢走。点 **Close**，或在文本框外按 `q`，会关闭查看器。键盘焦点在侧栏里时，`Ctrl+D` 同样会退出 Pi，和在输入框里一样；只有输入框里还有文字，或者光标正在查看器的文本框、搜索栏或批注里时才不会。如果查看器一秒内没有响应，按键会交给 Pi。
- **随会话一起回来：** 退出时让查看器开着，之后用 `pi -c`、`pi --resume` 或 `/resume`，就会回到同一页面的同一阅读位置，键盘焦点留在输入框。崩溃或重启 Rex 之后也一样，`/reload` 则让查看器保持原样。已收起或关闭的查看器不会自己打开；在另一个 Pi 里开着的，就留在那里。
- **给页面多留些空间：** 在 Rex 里，查看器和一个后台任务上下共用一栏时，查看器默认占三分之二的高度。拖动分隔线就能调整。
- **Rex 重启后等待 Pi 期间，** 查看器的位置默认由一个空闲的 shell 占着。想在这里看到页面标题和 **Waiting for Pi**，请运行 `/rich setup rex`。它会先征求你同意，再在 Rex 的 `init.lua` 里加入一条规则，只允许这份插件的 `pi-viewer.mjs --resume` 带会话 ID 启动；如果 Rex 不接受，就撤回这条规则。`/rich status` 的 **Restart** 一行显示 Rex 的判断。Pi 两分钟内没有回来时，窗格会自动关闭；按 `q` 或 `Esc` 可立即关闭，并且不再记住这个页面。
- **小窗口：** 不足 96 列时，窗格开在对话下方。如果同时不足 44 行，全屏 Pi 会在你要求时让查看器盖住对话；新的 artifact 则留在输入框下方那一行等你打开，除非 `artifacts.open` 设为 `full`。窗口持续一秒过窄时，对话旁的查看器会自动收起，空间足够时再回来。在大窗口里隐藏的查看器，到了小窗口会盖在对话上打开；盖住窄对话的查看器，一旦放得下两者，就会移到对话旁边。
- **所选位置不可用时，** Pi 会先尝试另一个位置，再打开独立浏览器窗口；在那里，快捷键会关闭查看器，而不是收起。`/rich status` 会说明选了哪里、为什么。Rex 放大对话窗格期间，新的 artifact 会在侧栏打开或先等着；你自己打开它，就会取消放大。Pi 的 **Show images** 关闭时，什么都不会自动打开，但在本地桌面上，运行 `/rich view` 或点击文件仍会打开独立窗口。

### 给选中的内容写批注回复

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/replies.dark.png">
  <img alt="Pi 输入框里有两条回复，上方几行显示它们的批注。回答里的 North led in three of four quarters 标着 #1；右侧 annual-report.docx 里的 North led in each quarter 标着 #2，批注在旁边重新打开：Change this to three of four，下方是 Delete、Cancel 和 Save。" src="./assets/replies.light.png" width="840">
</picture>

在回答、网页或文档里拖选文字，旁边会出现一个小操作条，文字照常复制到剪贴板。

- **在原文旁写批注：** 点 **Reply** 或按 `⌃⇧R`（其他平台为 `Ctrl+Alt+R`），写好后按 `Enter`（`Shift+Enter` 换行）。光标处只插入一个 `[Reply #1]` 这样的标签，引文和批注都存在里面，输入框上方另有一行显示批注。
- **在原处重新打开：** 发送之前，引用的内容一直标着回复的编号，回答、网页和文档里都一样。点标出的文字、单元格的边框或编号，就能在原处修改批注；点标签或它上方的那一行，则在输入框上方修改。`Enter` 保存，**Delete** 连同标签一起删除这条回复，`Esc` 关闭批注框；如果写了新内容，会先提示再按一次 `Esc` 才放弃。
- **一次选多个内容块：** 按 `⌃⇧X`（其他平台为 `Ctrl+Alt+X`），点查看器标题栏或选区旁的 **Select**，或在对话里运行 `/rich select`。指针移到哪里，就预览会选中什么；点其他块可以继续添加，再点一次取消，拖动则连续选取。然后按 `Enter` 或点 **Reply** 给它们写同一条批注，点 **Ask aside** 带着它们另开对话，点 **Copy**（`Ctrl+C`）复制，点 **Clear** 重新选。按 `Esc` 或点 **Done** 退出这个模式，已选的内容会保留。

  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/blocks.dark.png">
    <img alt="annual-report.docx 里有三个内容块带边框：摘要、折线图，以及表格里 North 和 West 两行。页面上的操作条显示 3 blocks，提供 Reply、Ask aside、Copy 和 Clear。标题下方那一行标着 #1，它的批注 Add the date of the meeting 显示在 Pi 输入框上方。" src="./assets/blocks.light.png" width="840">
  </picture>

- **哪些算内容块：** 在回答里（也可以跨几条回答），有段落、标题及其所在的一节、列表和列表项、表格、行和单元格、代码、公式、图表和引用。在网页上还有小卡片、按钮和链接，这时点按钮和链接只会选中，不会触发。在文档里有段落、函数、条目及其子项、补丁里的一段改动、幻灯片及其中的形状、图表，以及一块矩形的单元格。在图片或扫描页上可以拖出一块区域，模型得到的是它在图中的位置，不会再收到一张图。在 Word 和 PDF 里，点在文字旁边会选中最近的内容块或单元格，点页边距则选中整页。
- **用键盘选：** `↑` 和 `↓` 移到相邻的块，`←` 选外层，`→` 回到里面；在表格里，方向键逐格移动，在查看器里越过第一格还能选中整行或整列。`Space` 选中一块，`Shift` 加方向键扩展选区。在图片上，在矩形的两个对角各按一次 `Space`。
- **没有选区时，** 按 `⌃⇧R` 或 `⌃⇧Q` 会列出可以回复的内容：输入框里已有的回复、剪贴板，以及上一条回答的各个部分。用 `Space` 勾选，再按 `Enter`。不在全屏模式时，Pi 看不到你在终端里选了什么，就用这个列表，`⌃⇧X` 也会打开它。
- **一起发送：** 在标签前后写下对所有回复都适用的要求。模型先读你写的话，再逐条读回复，所以开头的 `/skill:name` 照常生效。同一个标签粘贴两次，引文只发送一次。删掉标签就删掉了这条回复，撤销可以找回。发送后，对话记录会显示每条批注和它的出处，点出处回到原文。用 `↑`、从队列中，或通过 `/tree`、`/fork` 取回消息时，其中的回复仍可修改。
- **你看到什么，模型就读到什么：** 用 **Select** 复制或引用回答和 PDF 里的段落时，窗口或页面排版造成的折行会自动接上。PDF 本身不区分折行和换行。行末还放得下下一个词时，就保留换行，例如列表、地址和代码。短标签和对齐的公式也可能保留原来的换行。在回答的一个段落里拖选部分文字再回复，引文也会接上折行。拖选时 Pi 自己复制的内容不变。引文保留原有的换行、缩进、单元格之间的制表符和公式的 LaTeX，表格只取选中的单元格，不会带上隐藏文字、Markdown 标记、边框或没选中的表头。随引文一起说明这是谁的话、在哪里：页码、行号、按文件本身计数的单元格（`Orders!B2:C4`），或条目的路径（`$.items[0].rate`、`/shop/book[2]`）。同样的文字出现多次时，会用所在或上方的一行说明是哪一处。标签以 `…` 结尾时，只显示了引文的开头。一条回复里的各段引文共用 6,000 个字符，每段至少 160 个；放不下时省略中间并标明。工作表只读前 10,000 个有内容的单元格。
- **标记始终跟着原文：** 文件改动不会改变你的引文。只有当原文仍在同一标题下、紧跟着同样的前文时，才会显示标记，别处相同的文字不会被误标。
- **写了的批注不会丢：** 写到一半时关掉查看器、切到别的会话，或查看器意外停止，已写的内容会作为一条回复回到输入框。无法另开对话时，批注也会回到输入框。输入框里有命令时，批注先排队等候。只有超过 128 KiB 的批注，或选中的内容块都已取消的批注，回不到输入框：查看器会在关闭前提醒你。如果要分叉到所批注的 artifact 出现之前，Pi 会请你先保存或放弃这条批注。

终端能传递 `Alt` 键时，按住它单击也能选中一块。在 tmux 里，按下时预览，松开时选中。在独立浏览器窗口里，快捷键归浏览器所有，请使用操作条，或按住 `Alt` 单击。关闭 `replies.bar` 后不再显示操作条，快捷键照常可用。

### 另开对话追问

点 **Ask aside** 或按 `⌃⇧Q`（其他平台为 `Ctrl+Alt+Q`），就能针对一段内容追问，不影响主对话。它把当前分支复制成一个独立的会话，在 Rex 里开在对话旁边，在其他终端里盖在对话上。回答完成后，按 `⌃⇧Q` 把它送回主对话的输入框，或选中一部分再点 **Send back**，这个会话随后关闭。如果主对话已关闭，或输入框里是命令，送回的内容会等着；同一对话打开多份时，只有一份会收到。

第一次提问会重新发送此前的对话历史。模型、工具和指令都相同，所以支持提示词缓存的服务商可以按缓存计费。每次另开的对话都保存为 `Aside: …`，可以在 `/resume` 里找到。

### 在输入框里边写边看排版效果

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/editor.dark.png">
  <img alt="Pi 输入框实时排版一份 Markdown 草稿：标题、光标停在 **Q2 numbers** 内只露出这一处星号的列表项、行内 KaTeX 分数公式、任务复选框、引用、高亮 SQL 代码块，以及底部边框上的 ⌃⇧S for source 提示" src="./assets/editor.light.png" width="840">
</picture>

- **光标到哪都保持排版，行不跳动：** 标题、列表、任务、引用、表格、代码和公式在输入框里直接按最终样子显示，只有光标所在的那一处露出标记（`**`、`##`、`$…$`），上下各行不会跳动。上下键经过公式、链接和图片时保持屏幕列位置，鼠标单击直达点中的字符。
- **任意位置都能续写结构：** 按 `Shift+Enter` 或 `Ctrl+J`，在草稿任何地方都能续写列表、任务或引用，写新内容时自动顺延后面的编号；在空列表项上换行退出一级，在代码块里换行保留缩进。自动给出的标记先显示为暗色，不在后面打字就不会发出去。补全的右括号显示在光标旁边，自己输入或按 `→` 采用后才会发送。
- **按层级调整列表：** `Tab` 和 `Shift+Tab` 带着子项整体缩进或反缩进；不在嵌套列表项里时，`Shift+Tab` 仍按 Pi 原意切换思考强度，`Tab` 照常补全文件路径，在公式里补全 LaTeX 命令。在列表、引用或标题开头按 `Backspace` 先去掉标记，在代码缩进里退回一级。
- **随时切到源码：** 按 `⌃⇧S`（其他平台为 `Ctrl+Alt+S`）在排版视图与 Markdown 源码之间切换。只要草稿里有 Markdown，输入框底边就会提示这个快捷键，切换状态保存在 `input.mode` 里直到再次切换。

### 在终端里排版公式、图表与表格

- **对话里直接看公式和图表：** 行内与块级公式（`$…$`、`$$…$$`）、Mermaid 图表、对齐表格、HTML（`<details>`、`<kbd>`、`<sup>`、`<table>`、`<pre>`）及其中的公式、图片和代码、中文标点后的加粗，以及去掉左右边框方便拖选复制的代码块（`render.frames = open`）都直接在回答里显示。
- **窄屏对话：** 表格宽度不够放下列名和数字时，每行会改成一组带字段名的值。没有指定对齐方式时，数字列靠右对齐。代码块的长标题会自动换行，包括跟在语言名后用 `title="report.ts"` 写的文件名。
- **完整 KaTeX 命令与多语言公式：** 终端公式由 KaTeX 排版，支持常用补充命令（`\norm`、`\abs`、`\mathds{1}`、`\ce`、`\pu`、`\cancelto`、`multline`、`eqnarray`）和右侧对齐的公式编号；只要本机装有对应字体，公式里也能混排任何语言的文字（如 `n_{\text{样本}}`）。行内公式放进一行太小或太宽时，会在段落、列表项、标题或单元格里单独占行显示。
- **复制得到原文：** 在全屏模式下选中代码，得到带制表符的原始各行，对话再窄，长行也不会断开。选中表格，得到以制表符分隔的各行，空单元格留在原位；选中公式，得到 LaTeX。

### 保留原文件，按目标压缩大图

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/attachments.zh-CN.dark.svg">
  <img alt="两行流程：report.docx 留在原目录，查看器就地读取，模型改的是工作副本；3456 像素的 screenshot.png 按 balanced 预设压缩，目标是 2000 像素和 1.5 MB，再以 [Image #1] 发给模型" src="./assets/attachments.zh-CN.light.svg" width="840">
</picture>

- **保护附加的原文件：** 模型用 Pi 的 `edit` 或 `write` 修改已附加的文档或项目外附件时，Pi 会拦住修改，提示它改用会话目录里每个文件一份的工作副本；项目内的文本和源码仍就地编辑。（Pi 也会提示模型做格式转换时使用副本，但无法拦截 shell 命令或外部工具。）
- **缩略图与图片压缩目标：** 输入框上方和已发送消息下方都会显示图片缩略图。对于粘贴、拖入、`Ctrl+V` 或 `@` 选中的图片，`balanced` 的目标是长边 2000 px、base64 编码后 1.5 MB。GIF 不压缩；压缩失败或提交后等待超过 15 秒时，Pi 可能收到原图数据。

## 命令与设置

### 命令

输入 `/rich` 时可以补全子命令、设置项和可选值。

| 命令 | 说明 |
| --- | --- |
| `/rich`、`/rich status` | 在对话底部查看渲染能力、查看器打开方式、终端图形支持与设置摘要。点 **diagnostics** 或按 `d` 看详情，点 **PgUp** 和 **PgDn** 翻页。 |
| `/rich on`、`/rich off` | 临时开启或关闭富文本渲染、编辑与粘贴，无需卸载。 |
| `/rich view [demo]` | 在查看器里打开当前会话的图片、图表、文档和 artifact（或示例）。 |
| `/rich attachments [clear]` | 打开查看器并定位到草稿或最近的附件，或清空暂存的草稿附件。 |
| `/rich select` | 在对话里开启或退出内容块选择模式。未开全屏时，从上一条回答里勾选多段内容。 |
| `/rich reply` | 回复选中文字，或从剪贴板与上一条回答里选取，也可以选一条还没发送的回复来修改。 |
| `/rich aside` | 就一段文字另开对话追问；在另开的对话里，把回答送回主输入框。 |
| `/rich copy [all\|last\|<n>]` | 复制上一条回答里的代码、表格或公式，不带边框符号。 |
| `/rich source` | 查看上一条回答的原始 Markdown。 |
| `/rich preview [demo]`、`/rich export [demo]` | 在浏览器里打开上一条回答（或示例），或导出为私有 HTML 文件。 |
| `/rich setup [install\|rex]` | 检测终端图形能力与 Rex 的重启恢复支持。macOS 上 `install` 会用 Homebrew 安装 Ghostty；`rex` 经确认后加入查看器的信任规则。 |
| `/rich demo [math\|blocks]` | 在对话里插入本地示例（不会发给模型）。 |
| `/rich repaint` | 清空视觉缓存并重新向终端绘制所有图片。 |
| `/rich settings` | 打开全部设置，可用键盘、鼠标或触屏查看和修改。 |
| `/rich set <key> <value>`、`/rich reset <key>\|all` | 修改单项设置或恢复默认值。 |
| `/rich update`、`/rich uninstall`、`/rich help` | 安装最新版本、卸载插件并清理数据，或列出全部子命令。 |

### 设置

只把改过的设置保存到 `~/.pi/agent/pi-rich-content/config.json`，绝大多数设置修改后立刻生效。Pi 自己的 **Show images** 设置同样有效；`render.diagrams = auto` 时，还会遵循 Pi 的 Mermaid 设置。

| 键 | 可选值 | 默认值 | 效果 |
| --- | --- | --- | --- |
| `general.enabled` | `on`、`off` | `on` | 总开关；`off` 恢复 Pi 原生渲染、输入与粘贴。 |
| `prompt.latex` | `on`、`off` | `on` | 提示模型用 `$...$` 与 `$$...$$` 书写数学公式。 |
| `render.math` | `auto`、`text` | `auto` | 终端支持时把公式绘制成图片，否则保留 Unicode 文本公式。 |
| `render.diagrams` | `auto`、`on`、`off` | `auto` | 渲染完整的 Mermaid 图表（`auto` 跟随 Pi 的 Mermaid 设置）。 |
| `render.html` | `on`、`off` | `on` | 渲染行内与块级 HTML 标签；`off` 原样显示标签。 |
| `render.images` | `on`、`off` | `on` | 为回答中的本地独立图片显示缩略图。 |
| `render.layout` | `on`、`off` | `on` | 绘制带分割线的标题、对齐表格、任务列表与面板。 |
| `render.frames` | `open`、`boxed` | `open` | 省略代码/文本面板左右边框，方便鼠标拖选只复制正文。 |
| `render.cjkBold` | `on`、`off` | `on` | 兼容中文全角标点后带空格的加粗写法。 |
| `render.fileLinks` | `on`、`off` | `on` | 让反引号里已存在的文件路径（如 `src/main.ts:12`）可直接单击打开。 |
| `render.placeholders` | `auto`、`on`、`off` | `auto` | 在 Ghostty、Kitty 和 Rex 中启用 Kitty Unicode 占位符。 |
| `render.browser` | 绝对路径、`none` | `none` | 指定 Chrome/Chromium 路径；`none` 自动查找。 |
| `input.mode` | `rich`、`source` | `rich` | 输入框实时显示排版结果或 Markdown 源码，可用 `keys.source` 切换。 |
| `input.assist` | `on`、`off` | `on` | 让换行、`Tab`/`Shift+Tab` 与 `Backspace` 按列表、引用和代码结构工作，自动闭合括号与反引号，并用 `Tab` 补全 LaTeX。 |
| `input.dock` | `on`、`off` | `off` | 在输入框上方额外显示整篇草稿的排版预览。 |
| `attachments.enabled` | `on`、`off` | `on` | 把粘贴、拖入或 `Ctrl+V` 的文件转为可点击的标签。 |
| `attachments.files` | `on`、`off` | `on` | 把文档、表格、幻灯片等文件也转为标签；`off` 保留普通路径。 |
| `attachments.mentions` | `on`、`off` | `on` | 把通过 `@` 列表选中的图片转为 `[Image #1]` 标签。 |
| `attachments.sendImages` | `on`、`off` | `on` | 向支持图片的模型发送图片数据，否则发送本地路径（`@` 选中的图片始终带上路径）。 |
| `attachments.compress` | `off`、`high`、`balanced`、`small` | `balanced` | 压缩目标（非硬上限）：`high` 2576 px / 4.5 MB，`balanced` 2000 px / 1.5 MB，`small` 1568 px / 600 KB；GIF 不压缩。 |
| `attachments.preview` | `on`、`off` | `on` | 在输入框上方预览附件。关闭后仍会显示回复批注。 |
| `attachments.transcript` | `on`、`off` | `on` | 在已发送消息下方显示附件标签与缩略图，也适用于之前的消息。 |
| `attachments.maxMB` | `1`–`50` | `20` | 允许附加的单张图片上限（MB）。 |
| `replies.bar` | `on`、`off` | `on` | 在回答、网页或文档选中文字旁显示 **Reply**、**Ask aside** 和 **Select** 操作条。 |
| `artifacts.enabled` | `on`、`off` | `on` | 向模型提供 `artifact` 工具；`/reload` 后生效。 |
| `viewer.place` | `pane`、`dock`、`window` | `pane` | 优先使用独立窗格或 Pi 里的侧栏，也可以直接打开独立浏览器窗口。 |
| `artifacts.open` | `side`、`full`、`off` | `side` | 自动打开新 artifact（对话旁或下方，或在 Pi 的侧栏里全屏），或等你手动打开。 |
| `artifacts.libraries` | `on`、`off` | `on` | 允许 `artifact(html)` 创建的页面访问白名单 CDN 与 Google Fonts；本地文件始终离线。 |
| `artifacts.picture` | `on`、`off` | `on` | 把页面或文件截图返回给模型；关闭后改发文字与错误列表。 |
| `keys.viewer` | 快捷键或留空 | `⌃⇧V · Ctrl+Alt+V` | 显示或收起查看器。有 artifact 在等待时，先显示它。 |
| `keys.place` | 快捷键或留空 | `⌃⇧E · Ctrl+Alt+E` | 在独立窗格和全屏 Pi 的侧栏之间移动查看器。 |
| `keys.approve` | 快捷键或留空 | `⌃⇧I · Ctrl+Alt+I` | 允许预览工作目录之外的本地草稿图片。按 `Enter` 逐页看完所有路径后才能同意。 |
| `keys.source` | 快捷键或留空 | `⌃⇧S · Ctrl+Alt+S` | 在排版视图与 Markdown 源码之间切换输入框。 |
| `keys.attachments` | 快捷键或留空 | `⌃⇧A · Ctrl+Alt+P` | 打开查看器并定位到草稿或最近的附件。 |
| `keys.select` | 快捷键或留空 | `⌃⇧X · Ctrl+Alt+X` | 在对话或查看器里选择内容块。 |
| `keys.reply` | 快捷键或留空 | `⌃⇧R · Ctrl+Alt+R` | 回复选中文字，或从上一条回答与剪贴板里选取。 |
| `keys.aside` | 快捷键或留空 | `⌃⇧Q · Ctrl+Alt+Q` | 就选中文字或挑选的段落另开对话追问，或在另开的对话里把回答送回主对话。 |
| `update.check` | `on`、`off` | `off` | 启动时每天最多检查一次 npm 新版本。 |

## 工作原理

后台工作线程按需启动并空闲退出，负责渲染公式、图表和缩略图。Pi 在首次使用时启动查看器进程。在独立窗格中，查看器直接读取输入和绘图；放在侧栏时，Pi 通过私有 Unix 套接字转发按键和鼠标事件，接收有变动的行和绘图指令。本地文件与模型用 `artifact(html)` 生成的页面运行在两个独立的无个人资料 Chrome 进程里。批注操作条与页面自身的脚本完全隔离，网页脚本既读不到你的批注，也无法替你发送回复。

模块分层、数据流、限制与回归测试说明，详见[架构指南（英文）](./docs/architecture.md)。

## 文件、网络与隐私

| 路径 | 内容 | 保留期限 |
| --- | --- | --- |
| `~/.pi/agent/pi-rich-content/config.json` | 改过的设置 | 直到 `reset` 或卸载 |
| `~/.pi/agent/pi-rich-content/state.json` | 已安装版本、更新检查时间戳及插件改过的 Rex 配置文件路径 | 直到卸载 |
| `~/.pi/agent/pi-rich-content/viewer/<session>.json` | 打开的条目、窗格或侧栏、阅读位置，及运行中 Pi 的进程号和启动时间。表格位置包含排序与筛选文字。 | 直到收起、关闭或闲置 30 天 |
| `~/.pi/agent/pi-rich-content/artifact-state/` | 查看器中各页面保存的本地数据 | 直到页面清除数据或卸载 |
| `~/.pi/agent/pi-rich-content/artifacts/<session>/` | 该会话里生成的 HTML artifact 页面 | 跨会话保留，卸载前会询问 |
| `~/.pi/agent/pi-rich-content/artifacts/<session>/copies/` | 已附加文档和项目外附件的工作副本 | 随会话保留，卸载前会询问 |
| Pi 会话目录 | 另开的对话，名称以 `Aside: ` 开头；批注随消息保存，另存各段引文和原文位置 | 直到你删除该会话 |
| `~/.pi/agent/pi-rich-content/letters/` | 从另开的对话送回的回答，以及因输入框里是命令而等待的批注 | 直到进入所属对话的输入框，或卸载插件 |
| 系统临时目录 `pi-rich-{preview,viewer,page,visual}-*` | 查看器画面 PNG、窗格通信套接字、Chrome 临时配置和预览 | 关闭或退出时删除；崩溃后下次启动清理 |

- **什么会发给模型：** 单击附件或本地文件链接不会把预览发给模型。提交文件标签会附上本地路径（以及工作副本路径）。提交回复会附上每段引文的出处和位置，包括文件的标题和路径、文档的页码、单元格或行号，以及图片区域的像素坐标。模型调用 `artifact(path)` 时，会收到路径、页面错误和截图；截图关闭或不可用时，仍可能收到最多 6,000 字符的文档正文或 1,500 字符的页面可见文字。
- **离线阅读与隔离解析：** 文档阅读器按需加载、全程离线。YAML、TOML、SQLite、Parquet 解析与源码高亮在独立的受限 Node.js 子进程里运行，macOS 转换文档时不加载外链资源。本地 HTML 和 SVG 在查看器里也不联网，但脚本可以读取同目录及子目录里的非隐藏文件，敏感文件请放在别处。
- **网络访问：** `artifact(html)` 创建的页面同样能读取附近文件（含会话工作副本）；除非将 `artifacts.libraries` 设为 `off`，脚本可通过 HTTPS 访问 `cdn.jsdelivr.net`、`unpkg.com`、`cdnjs.cloudflare.com`、`cdn.tailwindcss.com`、`cdn.plot.ly`、`code.jquery.com` 和 Google Fonts。另外，`/rich preview` 与 `/rich export` 会列出所有图片主机，征得同意后才下载远程图片（可跟随重定向访问其他公网 HTTPS 地址）。`/rich update` 和 `update.check` 会访问 npm。用外部应用打开文件或链接时，网络访问由该应用控制。
- **终端与链接安全：** 你点击的链接直接打开，页面脚本拼出的地址会先请你确认。可执行文件和安装包（`.pkg`、`.terminal`、`.jar`、`.mobileconfig`）保持纯文本。回答、网页和文件里的文字只会显示出来：其中的转义序列和控制字符不能给后面的文字上色、写入剪贴板、响铃，也不能颠倒文字顺序。兼容的本地终端通过私有临时 PNG（`frame.png`）传帧，SSH 会话改用内嵌终端传图。

## 限制

- **从全屏模式退出 Pi：** Pi 按自己的格式把对话打印到终端，Rich Content 不再生成预览。对话很长时，可将 Pi 的 `fullscreenExitOutput` 设为 `resume-hint`，只打印恢复会话的命令。
- **单击需要全屏模式：** 常规模式下终端不把鼠标交给 Pi，单击标签没有反应，改用 `/rich attachments`、`/rich view` 或快捷键即可。
- **回复与另开对话：** 选中图片的一块区域时，模型得到的是它的位置；选中图表时，得到的是标签和数据。两者都不会再发一张图片。网页组件放在封闭 shadow tree 里的文字无法读取，复制和引用时都会缺少这部分。和普通浏览器一样，从链接上开始拖动不会选中文字。另开对话需要已开始且已保存的会话，`--no-session` 模式下不可用。
- **阅读位置：** Pi 记录上次停止滚动的位置。文档按页码、工作表、章节或行号恢复，网页按相对滚动位置恢复。版式变化后，位置可能有偏差。重启会重新加载页面，未保存的表单输入和运行中的脚本不会保留。这条记录只保存在本机，不写进对话或发给模型。
- **分屏与远程主机：** 终端分屏需要本机分屏命令和 Kitty 占位符，插件不会改动你的 tmux 设置或远程控制开关。通过 SSH 或无图形桌面时不会在远程主机弹窗，但 `artifact` 工具仍会向模型汇报页面内容。
- **公式：** KaTeX 自带字体之外的文字（如中文、西里尔文）需要本机装有对应字体（优先衬线体），找不到时该公式退回文本显示。超过终端宽度的块级公式会缩小显示，不支持 `\includegraphics`。
- **浏览器与系统要求：** 查看器、文档阅读和 Mermaid 图表需要安装 Chrome 或 Chromium。预览 RTF、HEIC、TIFF 和 PSD 需要 macOS。文件损坏、过大或嵌套过深时会直接说明原因。

## 卸载

在 Pi 空闲时运行 `/rich uninstall`。它会先列出要删除的内容，请你确认，然后关闭查看器，移除插件、设置和 `/rich setup rex` 加入的 Rex 规则，再重载 Pi，恢复 Pi 原来的显示方式。已保存的 artifact 和工作副本，以及由它安装的 Ghostty，会单独询问。如果用的是 Orbit in Pi 整合包，只停用 Pi Rich Content。如果还单独装了一份 Pi Rich Content，只移除正在使用的那份，数据留给另一份。

也可以手动运行 `pi remove npm:@orbit-labs-ai/pi-rich-content`，再删除 `~/.pi/agent/pi-rich-content/`；如果加过 `resume.trust.pi_viewer`，也要从 Rex 的 `init.lua` 中移除这一行。

基于 [MIT](./LICENSE) 协议开源。版权所有 © 2026 Orbit Labs。随包分发的第三方代码，其许可证和声明见 `vendor/` 目录。导出的 HTML 也包含所嵌入样式、字体和脚本的许可声明。
