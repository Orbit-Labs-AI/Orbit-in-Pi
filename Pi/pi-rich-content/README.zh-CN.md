# Pi Rich Content

[English](./README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-rich-content?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-rich-content)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-rich-content)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

在 Pi 对话旁直接翻阅附件文档与交互式 artifact 页面，并在终端里排版显示 LaTeX 公式、Mermaid 图表、对齐表格与图片缩略图。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="Pi 展示 [Word #1] 和 [Sheet #2] 标签、排版后的表格与数学公式，以及在右侧查看器里打开的 annual-report.docx" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-rich-content
```

## 安装

安装后在 Pi 里运行 `/reload`（或重启 Pi），再运行 `/rich demo` 看看公式、表格和图表效果，或用 `/rich setup` 检查当前终端的能力。

- **运行要求：** macOS 或 Linux 上的 Node.js 22.19+。内联图片、图表和侧边查看器需要 Chrome 或 Chromium（会自动查找，也可以用 `render.browser` 指定）以及支持 Kitty Unicode 占位符的终端（**Ghostty**、**Kitty** 或 **Rex**；macOS 上运行 `/rich setup install` 会用 Homebrew 安装 Ghostty）。
- **更新：** 在 Pi 里运行 `/rich update` 即可原地升级并重载，保留现有设置；打开 `update.check` 后每天启动时检查一次 npm 新版本。用整合包 Orbit in Pi 安装时，更新会更新整个整合包，卸载只停用这一个插件。
- **普通终端也能用：** 不支持 Kitty 图形协议时，表格、标题、HTML、代码框和 Unicode 数学公式仍会正常排版；想在浏览器看完整版，可以运行 `/rich preview` 或 `/rich export`。

## 功能

### 点击附件或文档链接，直接在对话旁打开

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/viewer.zh-CN.dark.svg">
  <img alt="单击已发送消息里的 [Word #1]，annual-report.docx 就在对话旁打开；回答里的链接 summary.pdf 和输入框里的 [PDF #1] 同样可以点开，Command 加单击则用默认应用打开" src="./assets/viewer.zh-CN.light.svg" width="840">
</picture>

- **不切出 Pi 就能看文件：** 无论附件标签在输入框里、输入框上方的草稿栏里还是已发送消息里，单击即可在对话旁打开查看器；按住 Command+点击（Linux 上为 Ctrl+点击）则用系统默认应用打开。同一条消息里的附件统一顺次编号（如 `[Word #1]`、`[Sheet #2]`），标签类型包括 `Image`、`PDF`、`Word`、`Sheet`、`Slides`、`Archive`、`Audio`、`Video`、`Folder` 和 `File`。
- **能打开常见的办公文档和媒体文件：** 查看器支持 PDF、Word、PowerPoint、Excel、CSV/TSV、OpenDocument、旧版 `.doc`/`.xls`/`.ppt`、RTF（macOS）、网页、Markdown、源码、图片、音频、视频和目录，提供页码跳转、缩放、搜索、密码输入与 GB 18030 编码读取。在 Word、幻灯片和表格里拖选文字或单元格即可复制，复制出来会保留段落和列。
  如果 Excel 表格（`.xlsx` 或 `.xlsm`）中的公式没有保存计算结果，查看器会算出结果供你查看，不改动原文件。
- **直接读原文件并跟随改动：** 附加或查看文件时不会复制文件，查看器直接读取原路径并在文件内容变化时刷新。回答中链接到的文档也在查看器里打开，源码文件仍用你的编辑器打开。
- **让模型展示交互页面或文件：** 模型可以通过 `artifact` 工具在对话旁展示交互式网页或任意受支持的文件；页面里的按钮也能把你的选择直接发回下一轮对话。
- **在一个查看器里翻遍整场会话：** 按 `⌃⇧V`（Linux 上为 `Ctrl+Alt+V`）打开或关闭查看器。焦点在查看器内时，用 `Ctrl+N` 和 `Ctrl+P` 前后翻看，按 `Alt+Enter` 在分屏和全屏之间切换。

### 保留原文件，尝试压缩大图

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/attachments.zh-CN.dark.svg">
  <img alt="两行示例：report.docx 留在原来的文件夹，查看器直接读取它，模型在工作副本上修改；3456 像素的 screenshot.png 按 balanced 预设压缩，目标是 2000 像素和 1.5 MB，再作为 [Image #1] 交给模型。" src="./assets/attachments.zh-CN.light.svg" width="840">
</picture>

- **原文件保持不变：** 模型尝试用 Pi 的 `edit` 或 `write` 修改已附加的文档或来自项目外的附件时，Pi 会阻止它修改原文件，提示它改用会话目录里的副本，后续修改复用同一份副本。项目里的文本和源码文件仍就地编辑。Pi 也会提示模型在转换格式时使用副本，但无法强制 shell 命令或外部转换工具这样做。
- Pi 在输入框上方和已发送消息下方显示缩略图。对于粘贴、拖入、用 `Ctrl+V` 或 `@` 选取的图片，`balanced` 的压缩目标是最长边 2000 px、base64 编码后 1.5 MB。GIF 不压缩。压缩失败或提交后等了 15 秒还未完成时，插件可能把原图交给 Pi。

### 在终端里排版数学公式、图表、表格和富文本草稿

- **行内呈现公式与图表：** 行内和块级公式（`$…$`、`$$…$$`）、Mermaid 图表、对齐表格、HTML 标签（`<details>`、`<kbd>`、`<sup>`、`<table>`）、中文标点加粗以及方便拖选复制的无侧框代码块（`render.frames = open`）都直接显示在对话里。
- **顺手输入，不改原意：** `input.mode = rich` 边写边排版已完成块，`input.assist` 自动续写列表和引用、闭合括号与反引号，并用 `Tab` 补全 LaTeX 命令，不会改动你实际发出的内容。

## 命令与设置

### 命令

`/rich` 支持子命令、设置键与可选值补全。

| 命令 | 说明 |
| --- | --- |
| `/rich`、`/rich status` | 查看当前渲染能力、终端图形支持与设置摘要。 |
| `/rich on`、`/rich off` | 临时开启或关闭富文本渲染、编辑与粘贴，无需卸载。 |
| `/rich view [demo]` | 在查看器里打开当前会话的图片、图表、文档和 artifact（或示例）。 |
| `/rich attachments [clear]` | 在查看器里打开草稿或最近消息的附件，或清空暂存的草稿附件。 |
| `/rich copy [all\|last\|<n>]` | 复制上一条回答里的代码、表格或公式，不带边框符号。 |
| `/rich source` | 查看上一条回答的原始 Markdown。 |
| `/rich preview [demo]`、`/rich export [demo]` | 在浏览器里打开上一条回答（或示例），或导出为私有 HTML 文件。 |
| `/rich setup [install]` | 检测终端图形能力；macOS 上 `install` 会通过 Homebrew 安装 Ghostty。 |
| `/rich demo [math\|blocks]` | 在对话流里插入本地示例（不会发给模型）。 |
| `/rich repaint` | 清空视觉缓存并向终端重新绘制所有图片。 |
| `/rich settings` | 在 Pi 设置列表里打开全部选项。 |
| `/rich set <key> <value>`、`/rich reset <key>\|all` | 修改单项设置或恢复默认值。 |
| `/rich update`、`/rich uninstall`、`/rich help` | 原地升级、卸载插件并清理数据，或列出全部子命令。 |

### 设置

只保存改过的设置到 `~/.pi/agent/pi-rich-content/config.json`，绝大多数设置修改后立刻生效。

| 键 | 可选值 | 默认值 | 效果 |
| --- | --- | --- | --- |
| `general.enabled` | `on`、`off` | `on` | 总开关；`off` 恢复 Pi 原生渲染、输入与粘贴。 |
| `prompt.latex` | `on`、`off` | `on` | 提示模型用 `$...$` 与 `$$...$$` 书写数学公式。 |
| `render.math` | `auto`、`text` | `auto` | 支持时把公式渲染为高清图片，否则保留 Unicode 文本公式。 |
| `render.diagrams` | `auto`、`on`、`off` | `auto` | 渲染完整的 Mermaid 图表（`auto` 跟随 Pi 的 Mermaid 设置）。 |
| `render.html` | `on`、`off` | `on` | 渲染行内与块级 HTML 标签；`off` 原样显示标签。 |
| `render.images` | `on`、`off` | `on` | 为回答中的本地独立图片显示缩略图。 |
| `render.layout` | `on`、`off` | `on` | 绘制带分割线的标题、对齐表格、任务列表与面板。 |
| `render.frames` | `open`、`boxed` | `open` | 省略代码/文本面板左右边框，方便鼠标拖选只复制正文。 |
| `render.cjkBold` | `on`、`off` | `on` | 兼容中文标点后紧跟空格的粗体写法。 |
| `render.fileLinks` | `on`、`off` | `on` | 让反引号里已存在的文件路径（如 `src/main.ts:12`）可以直接点击打开。 |
| `render.placeholders` | `auto`、`on`、`off` | `auto` | 在 Ghostty、Kitty、Rex 中启用 Kitty Unicode 占位符。 |
| `render.browser` | 绝对路径或 `none` | `none` | 指定 Chrome/Chromium 路径；`none` 会自动查找。 |
| `input.mode` | `rich`、`source` | `rich` | 在编辑器里预览已完成块，或始终显示源码。 |
| `input.assist` | `on`、`off` | `on` | 自动续写列表和引用、闭合括号与反引号，并用 `Tab` 补全 LaTeX。 |
| `input.dock` | `on`、`off` | `off` | 在输入框上方额外显示整篇草稿的排版预览。 |
| `attachments.enabled` | `on`、`off` | `on` | 把粘贴、拖入或 `Ctrl+V` 的文件转为可点击的 `[Image #1]` / `[PDF #2]` 标签。 |
| `attachments.files` | `on`、`off` | `on` | 把文档、表格、幻灯片等文件也转为标签；`off` 保留普通路径。 |
| `attachments.mentions` | `on`、`off` | `on` | 把通过 `@` 列表选中的图片转为 `[Image #1]` 标签。 |
| `attachments.sendImages` | `on`、`off` | `on` | 把图片数据发给支持图片的模型。否则有本地路径就发送路径。通过 `@` 选取的图片始终带上路径。 |
| `attachments.compress` | `off`、`high`、`balanced`、`small` | `balanced` | 以下是压缩目标，不是硬性上限：`high` 2576 px / 4.5 MB，`balanced` 2000 px / 1.5 MB，`small` 1568 px / 600 KB。GIF 保持原样。 |
| `attachments.preview` | `on`、`off` | `on` | 在输入框上方显示已附加图片的缩略图。 |
| `attachments.transcript` | `on`、`off` | `on` | 在已发送消息下方保留附件标签与缩略图。 |
| `attachments.maxMB` | `1`–`50` | `20` | 允许附加的单张图片上限（MB）。 |
| `artifacts.enabled` | `on`、`off` | `on` | 向模型提供 `artifact` 工具；`/reload` 后生效。 |
| `artifacts.open` | `side`、`full`、`off` | `side` | 新 artifact 默认在对话旁打开、全屏打开，或等你手动打开。 |
| `artifacts.libraries` | `on`、`off` | `on` | 允许用 `artifact(html)` 创建的页面访问指定的 CDN 和 Google Fonts 域名。在 Pi 中打开本地文件始终不联网。 |
| `artifacts.picture` | `on`、`off` | `on` | 将页面或文件的截图返回给模型。关闭后改为返回文字，模型仍能看到内容。 |
| `keys.viewer` | 快捷键或留空 | `⌃⇧V · Ctrl+Alt+V` | 打开或关闭会话查看器。 |
| `keys.approve` | 快捷键或留空 | `⌃⇧I · Ctrl+Alt+I` | 允许预览工作目录之外的本地草稿图片。 |
| `keys.attachments` | 快捷键或留空 | `⌃⇧A · Ctrl+Alt+P` | 在查看器里打开当前附件。 |
| `update.check` | `on`、`off` | `off` | 启动时每天最多检查一次 npm 新版本。 |

## 工作原理

后台线程负责渲染公式、图表和缩略图。查看器用两个独立的 Chrome 进程分别打开本地文件和模型用 `artifact(html)` 创建的页面，都不使用你日常浏览器的个人资料。

渲染、编辑、附件和查看器如何配合，哪些测试覆盖了这些流程，详见[架构指南（英文）](./docs/architecture.md)。

## 文件、网络与隐私

| 路径 | 内容 | 保留期限 |
| --- | --- | --- |
| `~/.pi/agent/pi-rich-content/config.json` | 改过的设置 | 直到 `reset` 或卸载 |
| `~/.pi/agent/pi-rich-content/state.json` | 已安装版本与更新检查时间戳 | 直到卸载 |
| `~/.pi/agent/pi-rich-content/artifact-state/` | 查看器中各页面保存的本地数据 | 直到页面清除数据或卸载插件 |
| `~/.pi/agent/pi-rich-content/artifacts/<session>/` | 该会话里生成的 HTML artifact 页面 | 跨会话保留，卸载前会先询问 |
| `~/.pi/agent/pi-rich-content/artifacts/<session>/copies/` | 已附加的文档和其他来自项目外的附件的工作副本 | 随会话保留，卸载前会先询问 |

在 Pi 里打开附件或点击本地文件链接，不会把预览发给模型。提交问题时，文件标签会带上本地路径，有时还会注明存放工作副本的会话目录。如果模型调用 `artifact(path)`，它会收到文件路径、渲染错误和截图。即使关闭截图或无法获取截图，模型仍可能收到最多 6,000 个字符的文档正文或 1,500 个字符的页面可见文字。

PDF、Office 和 Markdown 阅读器离线运行。无论是附件、链接指向的文件，还是通过 `artifact(path)` 打开的文件，HTML 和 SVG 在查看器里也不会联网。但其中的脚本可以读取同一目录及其子目录里的非隐藏文件。请把敏感文件放在别处。在其他应用里打开文件或链接时，网络访问由该应用控制。

用 `artifact(html)` 创建的页面也能读取附近的文件，包括会话目录里的工作副本。除非将 `artifacts.libraries` 设为 `off`，否则脚本可以把读到的内容放进发往指定 CDN 和 Google Fonts 域名的 HTTPS 请求中。另外，`/rich preview` 和 `/rich export` 下载远程图片前会先征求你的同意，`/rich update` 和 `update.check` 会访问 npm。

页面可以打开你点击的链接。对于页面自行拼出的地址，查看器可能要求你先确认。可执行文件和安装包（如 `.pkg`、`.terminal`、`.jar`、`.mobileconfig`）始终显示为纯文本。插件会清除页面输出中的终端控制字符。

## 限制

- **单击需要全屏模式：** 常规模式下终端不把鼠标交给 Pi，单击标签没有反应。这时用 `/rich attachments` 或快捷键打开查看器。
- **终端图形能力：** Ghostty、Kitty 和 Rex 支持并排查看器与内联图片；其他终端会退回到文本公式与清晰排版。
- **浏览器依赖：** artifact、文档查看与 Mermaid 图表需要本机装有 Chrome 或 Chromium。
- **RTF 查看：** 原生 RTF 查看仅支持 macOS。

## 卸载

在 Pi 里运行 `/rich uninstall` 即可恢复原生渲染、移除插件及其设置并重载 Pi。删除已保存的 artifact 和工作副本前会先询问你；如果 Ghostty 由插件安装，卸载它之前也会单独询问。若在终端卸载，运行 `pi remove npm:@orbit-labs-ai/pi-rich-content` 并删掉 `~/.pi/agent/pi-rich-content/`。

基于 [MIT](./LICENSE) 协议开源。版权所有 © 2026 Orbit Labs。安装包的 `vendor/` 下各子目录均有 `THIRD_PARTY_NOTICES`。导出的 HTML 也包含所嵌入样式、字体和脚本的许可声明。
