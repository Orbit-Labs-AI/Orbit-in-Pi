# Pi Rich Content

[English](./README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-rich-content?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-rich-content)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-rich-content)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

在对话旁的查看器里翻阅文档和交互式 artifact 页面，也可以选中回答或文档里的任意段落，附上批注回复或另开对话追问。输入框边写边排版 Markdown，终端里直接显示 KaTeX 公式、Mermaid 图表和对齐表格。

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
- **普通终端也能用：** 查看器会打开独立浏览器窗口；表格、标题、HTML、代码框和 Unicode 数学公式照常在终端里排版。想在自己的浏览器里看回答，运行 `/rich preview` 或 `/rich export`。
- **更新：** 运行 `/rich update` 原地升级并重载，保留现有设置；打开 `update.check` 会在每天启动时检查一次 npm 新版本。通过 Orbit in Pi 整合包安装时，更新会升级整个整合包，卸载只停用这一个插件。

## 功能

### 在对话旁的查看器里翻阅文档与交互页面

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/viewer.zh-CN.dark.svg">
  <img alt="Rex 窗口分成左右两个窗格：点击左侧 Pi 里的 [Word #1]，annual-report.docx 在右侧独立查看器窗格里打开，顶部有 Reload、Open、Close 按钮，底部提示 Esc back to the chat；按住 Command 单击用系统默认应用打开" src="./assets/viewer.zh-CN.light.svg" width="840">
</picture>

- **直接读原文件，不复制：** 单击输入框、草稿栏或已发送消息里的附件标签，就能在查看器里打开文件；按住 Command 单击（Linux 为 Ctrl）改用默认应用打开。附件在同一会话里连续编号（例如这条消息的 `[Word #1]`、下一条的 `[Image #2]`）。重载或恢复会话后接着编号，新会话从 1 开始。标签类型包括 `Image`、`PDF`、`Word`、`Sheet`、`Slides`、`Archive`、`Audio`、`Video`、`Folder` 和 `File`。查看器直接读原路径并在文件改动时自动刷新；回答里的文档链接同样在查看器里打开，源码链接仍用你的编辑器打开。
- **展示交互页面：** 模型可以通过 `artifact` 工具在查看器里展示交互式 HTML/CSS/JS 页面或任意受支持的文件，页面里的按钮可以直接把你的选择发回下一条消息。
- **窗格、Pi 内部停靠或独立浏览器窗口：** 在 **Rex**（不用切到全屏）、开启图形透传的 **tmux**、**WezTerm** 和开启远程控制的 **Kitty** 里，查看器会在对话旁新开一个独立终端**窗格**；窗口窄于 96 列时自动开在对话下方。无法分屏时，全屏 Pi 改用**内部停靠**；普通终端则打开**独立浏览器窗口**。可以用 `viewer.place` 直接指定方式，运行 `/rich status` 查看当前选择和原因。关掉 Pi 的 **Show images** 后，查看器不会自动打开。在本地图形桌面上，仍可运行 `/rich view` 或点击文件打开独立浏览器窗口。
- **收起、离开与关闭查看器：** 按 `⌃⇧V`（Linux 为 `Ctrl+Alt+V`）打开查看器；有新 artifact 在等待时会先打开它。在 Rex、tmux 和 Pi 内部停靠模式下，再按一次会收起查看器并暂停页面最多十分钟（tmux 会把收起的窗格暂放在单独的窗口里），保留滚动位置和表单输入。独立窗格重新调出时会回到你上次摆放的那一侧和尺寸，键盘焦点回到收起前所在的位置，输入框里有文字时则留在输入框。`/reload` 会保留独立窗格，收起的也一样。点击 **Close** 或在文本框外按 `q` 会关闭终端查看器；在 WezTerm、Kitty 和独立浏览器窗口中，按查看器快捷键同样会关闭它（关闭后再打开会重新开始）。
- **切换条目：** 单击附件后，查看器从它开始显示。点 `‹` 或 `›` 可浏览当前会话分支里的图片、文档、artifact 和草稿附件。顶栏计数表示在全部条目里的位置，不是附件编号。在终端查看器里，`Ctrl+N` 和 `Ctrl+P` 切换条目，`Ctrl+O` 用默认应用打开当前文件，在 Pi 内部停靠模式下按 `Alt+Enter` 切换分屏与全屏。

焦点在文档里时，按 `/` 搜索（`Enter` 和 `Shift+Enter` 跳转下一处或上一处），按 `o` 打开目录，按 `g` 跳转到页码、行号或 `B12` 这样的单元格，用 `+`、`-`、`0` 缩放。按 `Esc` 先关闭最里层的回复框、目录或搜索框；都关闭后，在独立窗格或并排停靠模式下按 `Esc` 会把键盘焦点交回对话并保持页面打开。在 Pi 内部停靠模式下，全屏时按 `Esc` 或窗口窄于 96 列会收起视图，但页面和已填写的内容仍保留十分钟。工具栏出现 **Source** 时，按 `v` 可在预览与原文之间切换；结构化文本解析失败时会自动显示原文并说明原因。

| 文件 | 能做什么 |
| --- | --- |
| PDF、Word、PowerPoint、OpenDocument、旧版 `.doc` 和 `.ppt`、RTF（macOS） | 翻页看幻灯片、输入密码解锁、复制文字保留分段。大 PDF 按需分段加载；较长的 Word 和幻灯片在后续页面排版期间就能先看前几页。 |
| Excel、`.xls`、`.ods` | 跳转到工作表或单元格。在目录里选 **Sort and filter this sheet** 按数值排序筛选，选 **Back to sheet** 回到原版式。`.xlsx` 和 `.xlsm` 缺少公式结果时只算给查看器看，不改原文件。 |
| CSV、TSV、SQLite（`.db`、`.sqlite`、`.sqlite3`）、Parquet | 按列值排序、筛选行、拖选单元格以制表符分列复制（CSV/TSV 首行固定在顶部）。SQLite 只读已保存的普通表，不读视图和 WAL 未合并改动。数据库预览上限为 32 张表、每表 256 列和 10,000 行，总计 150,000 个单元格和 4 MB 数据，超出时会提示。 |
| Jupyter `.ipynb` | 查看含 KaTeX 公式的 Markdown、代码以及已保存的文字、表格、图片和报错，不执行单元格；无法显示的输出会在原处标明。 |
| JSON、GeoJSON、YAML、TOML、XML、XSD、XSL | 折叠嵌套层级，搜索时自动展开命中分支。 |
| `.diff`、`.patch` | 并排对照统一补丁的新旧两版，从任意一侧复制时不混入另一侧。 |
| 源码、文本与日志 | 按缩进折叠代码块并跳转到行号。大文件通过 **Earlier** 和 **Later** 分段加载，搜索按 `Enter` 跨段继续，全选会复制当前整段内容。文本和 CSV/TSV 也支持 GB 18030。 |
| Markdown、EPUB、`.eml` | 按标题或章节跳转，或离线阅读邮件正文和附件名，不加载外部图片。 |
| 文件夹、ZIP、TAR、TGZ、GZIP | 按名称和大小排序筛选，不解压到磁盘。文件夹最多显示 2,000 个非隐藏项；压缩包上限为 20,000 项、4 MB ZIP 目录或 128 MB 解压流数据。 |
| TTF、OTF、WOFF、WOFF2 | 预览中文和拉丁字母样张，或输入自定义文字试看字体。 |
| Mermaid `.mmd`、`.mermaid`、`.excalidraw`、`.drawio`、`.canvas`、`.dot` | 离线查看 Mermaid 图表；其余绘图显示基本形状、文字和连线（draw.io 显示第一张图，DOT 支持简单图形）。 |
| Pages、Numbers、Keynote | 读取文件里自带的 PDF 或预览图（前提是保存时包含了预览）。 |
| 图片、音频、视频、HTML 和 SVG | 大尺寸 PNG/JPEG/GIF/WebP 照片（上限 64 MB / 50 MP）先按 Exif 方向显示适配预览；滚轮或 `+`/`-` 缩放，拖动或方向键平移，`0` 适应窗口，`1` 或双击切到 1:1（停下后按原图像素重新锐化可见区域）。同时支持播放音视频和交互式本地页面；macOS 上通过临时 PNG 预览 HEIC、TIFF 和 PSD。 |

### 选中一段带批注回复，或另开对话追问

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/replies.dark.png">
  <img alt="Pi 输入框里排着两条带批注的引用：[Reply #1] 来自回答，[Reply #2] 来自 annual-report.docx 第 1 页，右侧文档里同一段标着 #2。文档中 North led in each quarter 处于选中状态，旁边正写着批注 Change this to three of four。" src="./assets/replies.light.png" width="840">
</picture>

在回答、网页或文档里用鼠标选中文字，旁边会出现操作条；文字仍像平时一样复制到剪贴板。

- **带批注回复：** 点 **Reply** 或按 `⌃⇧R`（Linux 为 `Ctrl+Alt+R`）。从回答选中的内容以 `[Reply #1]` 放进输入框，接着在后面写批注即可；在查看器里直接在选中文字旁写批注，按 `Enter` 完成，发送前原文一直保留编号标记。可以把回答和多个文档里的引用凑到一条消息里一起发，编辑、撤销和排队都与普通文字无异；删掉标签即移除这条引用，点击标签会跳回原文位置。
- **复制到什么，就引用什么。** 松开鼠标或按下快捷键时，插件就记下选中的文字，和复制的一样：保留换行、单元格之间的制表符和公式图片对应的 LaTeX，表格只取选中的单元格，不带隐藏文字、Markdown 标记、边框或没选中的表头。模型依次读到这是谁说的、引文和批注。较早的回答用它对应的提问来指明；文档会注明页码、单元格（`Orders!B2:C4`）或行号。同样的文字出现不止一次时，会用它所在或上方的那一行说明是哪一处，如 `in “North 42”` 或 `after “South”`。超过 6,000 个字符会省略中间部分，并标明省略。文件更新不会替换引文；查看器无法核对原文时不再标记。查看器里的批注超过 128 KiB 时，输入框会保留，方便修改。
- **另开对话追问：** 点 **Ask aside** 或按 `⌃⇧Q`（Linux 为 `Ctrl+Alt+Q`），就能复制当前分支截至此刻的内容另开对话，不打乱主对话记录。它在 Rex 里开在旁边，其他终端里暂时盖在对话上。等回答结束后，按 `⌃⇧Q`（或 `/rich aside`）送回最后一次回答，或选中一段再点 **Send back**；送达后另开的对话会自动关闭。原对话已关闭或输入框里是命令时，每次送回的内容会依次等候；同一会话打开多份时，只有一份会收到。
- **没有选区时（包括未开全屏模式）：** 没有选中文字，或不在全屏模式下（Pi 读不到终端选区）时，按 `⌃⇧R` / `/rich reply` 和 `⌃⇧Q` / `/rich aside` 都会列出剪贴板内容（与复制的一字不差）和上一条回答已写完的段落、标题、列表、引用、公式、表格与代码供你挑选（后者按模型原文引用）。关闭 `replies.bar` 可隐藏操作条，快捷键照常可用。

另开对话在第一次提问时会重新发送此前对话记录，费用与主对话相同；由于开头模型、工具和指令完全一致，支持提示词缓存的服务商可对重复前缀按缓存计费。每次另开的对话都单独保存为名称以 `Aside: ` 开头的会话，用 `/resume` 可以找到。

### 在输入框里边写边看排版效果

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/editor.dark.png">
  <img alt="Pi 输入框实时排版一份 Markdown 草稿：标题、光标停在 **Q2 numbers** 内只露出这一处星号的列表项、行内 KaTeX 分数公式、任务复选框、引用、高亮 SQL 代码块，以及底部边框上的 ⌃⇧S for source 提示" src="./assets/editor.light.png" width="840">
</picture>

- **光标到哪都保持排版，行不跳动：** 标题、列表、任务、引用、表格、代码和公式在输入框里直接按最终样子显示，光标移进正文也不会整段退回源码。只有光标所在的那一处露出标记（`**`、`##`、`$…$`），上下各行不会跳动。上下键经过公式、链接和图片时保持屏幕列位置，鼠标单击直达点中的字符。
- **任意位置都能续写结构：** 按 `Shift+Enter` 或 `Ctrl+J`，在草稿任何地方都能续写列表、任务或引用，写新内容时自动顺延后面的编号；在空列表项上换行退出一级，在代码块里换行保留缩进。自动给出的标记先显示为暗色，不在后面打字就不会发出去。补全的右括号显示在光标旁边，自己输入或按 `→` 采用后才会发送。
- **按层级调整列表：** `Tab` 和 `Shift+Tab` 带着子项整体缩进或反缩进；不在嵌套列表项里时，`Shift+Tab` 仍按 Pi 原意切换思考强度，`Tab` 照常补全文件路径，在公式里补全 LaTeX 命令。在列表、引用或标题开头按 `Backspace` 先去掉标记，在代码缩进里退回一级。
- **随时切到源码：** 按 `⌃⇧S`（Linux 为 `Ctrl+Alt+S`）在排版视图与 Markdown 源码之间切换。只要草稿里有 Markdown，输入框底边就会提示这个快捷键，切换状态保存在 `input.mode` 里直到再次切换。

### 在终端里排版公式、图表与表格

- **对话里直接看公式和图表：** 行内与块级公式（`$…$`、`$$…$$`）、Mermaid 图表、对齐表格、HTML 标签（`<details>`、`<kbd>`、`<sup>`、`<table>`）、中文标点后的加粗，以及去掉左右边框方便拖选复制的代码块（`render.frames = open`）都直接在回答里显示。
- **完整 KaTeX 命令与多语言公式：** 终端公式改由 KaTeX 排版，支持常用补充命令（`\norm`、`\abs`、`\mathds{1}`、`\ce`、`\pu`、`\cancelto`、`multline`、`eqnarray`）和右侧对齐的公式编号；只要本机装有对应字体，公式里也能混排任何语言的文字（如 `n_{\text{样本}}`）。行内公式放进一行太小或太宽时，会在段落、列表项、标题或单元格里单独占行显示。

### 保留原文件，按目标压缩大图

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/attachments.zh-CN.dark.svg">
  <img alt="两行流程：report.docx 留在原目录，查看器就地读取，模型改的是工作副本；3456 像素的 screenshot.png 按 balanced 预设压缩，目标是 2000 像素和 1.5 MB，再以 [Image #1] 发给模型" src="./assets/attachments.zh-CN.light.svg" width="840">
</picture>

- **保护附加的原文件：** 模型用 Pi 的 `edit` 或 `write` 修改已附加的文档或项目外附件时，Pi 会拦住修改，提示它改用会话目录里每个文件一份的工作副本；项目内的文本和源码仍就地编辑。（Pi 也会提示模型做格式转换时使用副本，但无法拦截 shell 命令或外部工具。）
- **缩略图与图片压缩目标：** 输入框上方和已发送消息下方都会显示图片缩略图。对于粘贴、拖入、`Ctrl+V` 或 `@` 选中的图片，`balanced` 的目标是长边 2000 px、base64 编码后 1.5 MB。GIF 不压缩；压缩失败或提交后等待超过 15 秒时，Pi 可能收到原图数据。

## 命令与设置

### 命令

`/rich` 支持子命令、设置键与可选值补全。

| 命令 | 说明 |
| --- | --- |
| `/rich`、`/rich status` | 查看渲染能力、查看器打开方式、终端图形支持与设置摘要。 |
| `/rich on`、`/rich off` | 临时开启或关闭富文本渲染、编辑与粘贴，无需卸载。 |
| `/rich view [demo]` | 在查看器里打开当前会话的图片、图表、文档和 artifact（或示例）。 |
| `/rich attachments [clear]` | 打开查看器并定位到草稿或最近的附件，或清空暂存的草稿附件。 |
| `/rich reply` | 回复选中文字，或从剪贴板与上一条回答里选取。 |
| `/rich aside` | 就一段文字另开对话追问；在另开的对话里，把回答送回主输入框。 |
| `/rich copy [all\|last\|<n>]` | 复制上一条回答里的代码、表格或公式，不带边框符号。 |
| `/rich source` | 查看上一条回答的原始 Markdown。 |
| `/rich preview [demo]`、`/rich export [demo]` | 在浏览器里打开上一条回答（或示例），或导出为私有 HTML 文件。 |
| `/rich setup [install]` | 检测终端图形能力；macOS 上 `install` 会用 Homebrew 安装 Ghostty。 |
| `/rich demo [math\|blocks]` | 在对话里插入本地示例（不会发给模型）。 |
| `/rich repaint` | 清空视觉缓存并重新向终端绘制所有图片。 |
| `/rich settings` | 在 Pi 设置列表里打开全部选项。 |
| `/rich set <key> <value>`、`/rich reset <key>\|all` | 修改单项设置或恢复默认值。 |
| `/rich update`、`/rich uninstall`、`/rich help` | 原地升级、卸载插件并清理数据，或列出全部子命令。 |

### 设置

只把改过的设置保存到 `~/.pi/agent/pi-rich-content/config.json`，绝大多数设置修改后立刻生效。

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
| `attachments.preview` | `on`、`off` | `on` | 在输入框上方显示已附加图片的缩略图。 |
| `attachments.transcript` | `on`、`off` | `on` | 在已发送消息下方保留附件标签与缩略图。 |
| `attachments.maxMB` | `1`–`50` | `20` | 允许附加的单张图片上限（MB）。 |
| `replies.bar` | `on`、`off` | `on` | 在回答、网页或文档选中文字旁显示 **Reply** 和 **Ask aside** 操作条。 |
| `artifacts.enabled` | `on`、`off` | `on` | 向模型提供 `artifact` 工具；`/reload` 后生效。 |
| `viewer.place` | `auto`、`pane`、`dock`、`window` | `auto` | 优先选择独立窗格、Pi 内部停靠或独立浏览器窗口；不可用时自动退回其他方式。 |
| `artifacts.open` | `side`、`full`、`off` | `side` | 自动打开新 artifact（对话旁或下方，或在 Pi 内部停靠里全屏），或等你手动打开。 |
| `artifacts.libraries` | `on`、`off` | `on` | 允许 `artifact(html)` 创建的页面访问白名单 CDN 与 Google Fonts；本地文件始终离线。 |
| `artifacts.picture` | `on`、`off` | `on` | 把页面或文件截图返回给模型；关闭后改发文字与错误列表。 |
| `keys.viewer` | 快捷键或留空 | `⌃⇧V · Ctrl+Alt+V` | 显示或收起查看器；不支持收起时会关闭。有 artifact 在等待时，先显示它。 |
| `keys.approve` | 快捷键或留空 | `⌃⇧I · Ctrl+Alt+I` | 允许预览工作目录之外的本地草稿图片。 |
| `keys.source` | 快捷键或留空 | `⌃⇧S · Ctrl+Alt+S` | 在排版视图与 Markdown 源码之间切换输入框。 |
| `keys.attachments` | 快捷键或留空 | `⌃⇧A · Ctrl+Alt+P` | 打开查看器并定位到草稿或最近的附件。 |
| `keys.reply` | 快捷键或留空 | `⌃⇧R · Ctrl+Alt+R` | 回复选中文字，或从上一条回答与剪贴板里选取。 |
| `keys.aside` | 快捷键或留空 | `⌃⇧Q · Ctrl+Alt+Q` | 就选中文字或挑选的段落另开对话追问，或在另开的对话里把回答送回主对话。 |
| `update.check` | `on`、`off` | `off` | 启动时每天最多检查一次 npm 新版本。 |

## 工作原理

后台工作线程按需启动并空闲退出，负责渲染公式、图表和缩略图。查看器窗格首次使用时在独立进程启动，滚动与点击不阻塞 Pi 主线程；私有 Unix 套接字只传递当前选中项、工具报告、引用和按钮消息，不传输实时画面。本地文件与模型用 `artifact(html)` 生成的页面运行在两个独立的无个人资料 Chrome 进程里。批注操作条与页面自身的脚本完全隔离，网页脚本既读不到你的批注，也无法替你发送回复。

模块分层、数据流、限制与回归测试说明，详见[架构指南（英文）](./docs/architecture.md)。

## 文件、网络与隐私

| 路径 | 内容 | 保留期限 |
| --- | --- | --- |
| `~/.pi/agent/pi-rich-content/config.json` | 改过的设置 | 直到 `reset` 或卸载 |
| `~/.pi/agent/pi-rich-content/state.json` | 已安装版本与更新检查时间戳 | 直到卸载 |
| `~/.pi/agent/pi-rich-content/artifact-state/` | 查看器中各页面保存的本地数据 | 直到页面清除数据或卸载 |
| `~/.pi/agent/pi-rich-content/artifacts/<session>/` | 该会话里生成的 HTML artifact 页面 | 跨会话保留，卸载前会询问 |
| `~/.pi/agent/pi-rich-content/artifacts/<session>/copies/` | 已附加文档和项目外附件的工作副本 | 随会话保留，卸载前会询问 |
| Pi 会话目录 | 另开的对话，名称以 `Aside: ` 开头；每条带引用的消息旁边，还存有你写下的提问原文和各段引文所在的位置 | 直到你删除该会话 |
| `~/.pi/agent/pi-rich-content/letters/` | 从另开的对话送回的回答，以及因输入框里是命令而等待的批注 | 直到进入所属对话的输入框，或卸载插件 |
| 系统临时目录 `pi-rich-{preview,viewer,page,visual}-*` | 查看器画面 PNG、窗格通信套接字、Chrome 临时配置和预览 | 关闭或退出时删除；崩溃后下次启动清理 |

- **什么会发给模型：** 单击附件或本地文件链接不会把预览发给模型。提交文件标签会附上本地路径（以及工作副本路径）。提交引用回复会附上所引文字、出处文件的标题和路径，以及页码、单元格或行号。模型调用 `artifact(path)` 时，会收到路径、页面错误和截图；截图关闭或不可用时，仍可能收到最多 6,000 字符的文档正文或 1,500 字符的页面可见文字。
- **离线阅读与隔离解析：** 文档阅读器按需加载、全程离线。YAML、TOML、SQLite、Parquet 解析与源码高亮在独立的受限 Node.js 子进程里运行，macOS 转换文档时不加载外链资源。本地 HTML 和 SVG 在查看器里也不联网，但脚本可以读取同目录及子目录里的非隐藏文件，敏感文件请放在别处。
- **网络访问：** `artifact(html)` 创建的页面同样能读取附近文件（含会话工作副本）；除非将 `artifacts.libraries` 设为 `off`，脚本可通过 HTTPS 访问 `cdn.jsdelivr.net`、`unpkg.com`、`cdnjs.cloudflare.com`、`cdn.tailwindcss.com`、`cdn.plot.ly`、`code.jquery.com` 和 Google Fonts。另外，`/rich preview` 与 `/rich export` 下载远程图片前会征求同意，`/rich update` 和 `update.check` 会访问 npm。用外部应用打开文件或链接时，网络访问由该应用控制。
- **终端与链接安全：** 你点击的链接直接打开，页面脚本拼出的地址会先请你确认。可执行文件和安装包（`.pkg`、`.terminal`、`.jar`、`.mobileconfig`）保持纯文本，页面输出里的终端控制字符会被清除。兼容的本地终端通过私有临时 PNG（`frame.png`）传帧，SSH 会话改用内嵌终端传图。

## 限制

- **单击需要全屏模式：** 常规模式下终端不把鼠标交给 Pi，单击标签没有反应，改用 `/rich attachments`、`/rich view` 或快捷键即可。
- **引用与另开对话：** 只能引用文字和表格单元格，图片与图表无法引用。独立浏览器窗口里请点操作条上的按钮，快捷键只在终端生效。另开对话需要已开始且已保存的会话，`--no-session` 模式下不可用。
- **分屏与远程主机：** 终端分屏需要本机分屏命令和 Kitty 占位符，插件不会改动你的 tmux 设置或远程控制开关。通过 SSH 或无图形桌面时不会在远程主机弹窗，但 `artifact` 工具仍会向模型汇报页面内容。
- **公式：** KaTeX 自带字体之外的文字（如中文、西里尔文）需要本机装有对应字体（优先衬线体），找不到时该公式退回文本显示。超过终端宽度的块级公式会缩小显示，不支持 `\includegraphics`。
- **浏览器与系统要求：** 查看器、文档阅读和 Mermaid 图表需要安装 Chrome 或 Chromium。预览 RTF、HEIC、TIFF 和 PSD 需要 macOS。文件损坏、过大或嵌套过深时会直接说明原因。

## 卸载

在 Pi 里运行 `/rich uninstall` 即可恢复原生渲染、移除插件和设置并重载 Pi；删除已保存的 artifact、工作副本或插件安装的 Ghostty 前都会单独询问。在终端里手动卸载可运行 `pi remove npm:@orbit-labs-ai/pi-rich-content` 并删掉 `~/.pi/agent/pi-rich-content/`。

基于 [MIT](./LICENSE) 协议开源。版权所有 © 2026 Orbit Labs。安装包各 `vendor/` 子目录下均附有 `THIRD_PARTY_NOTICES`，导出的 HTML 也包含所嵌入样式、字体和脚本的许可声明。
