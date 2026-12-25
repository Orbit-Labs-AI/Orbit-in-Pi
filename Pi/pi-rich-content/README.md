# Pi Rich Content

English | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-rich-content?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-rich-content)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-rich-content)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

Read documents and interactive artifacts in a viewer beside the chat, or select any passage from an answer or file to reply with comments or ask in a side conversation. Write Markdown in a live-rendered input field, and read KaTeX formulas, Mermaid diagrams, and tables directly in Pi's terminal.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="Pi showing [Word #1] and [Sheet #2] chips, a rendered table and display math formula, and annual-report.docx open beside the chat" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-rich-content
```

## Install

Run `/reload` (or restart Pi), then try `/rich demo` to see rendered math, tables, and diagrams, or `/rich setup` to check what your terminal supports.

- **Requirements:** Node.js 22.19+ on macOS or Linux. The viewer, document readers, and Mermaid diagrams need Chrome or Chromium (discovered automatically, or set `render.browser`). In-terminal pictures need Kitty Unicode placeholders, supported in **Ghostty**, **Kitty**, and **Rex**. On macOS, `/rich setup install` installs Ghostty via Homebrew.
- **Plain terminals:** the viewer opens a private browser window. Tables, headings, HTML, code frames, and Unicode math still render in the terminal; use `/rich preview` or `/rich export` to open an answer in your browser.
- **Update:** run `/rich update` to upgrade in place and reload while keeping your settings, or turn on `update.check` to check npm once a day on startup. When installed as part of Orbit in Pi, an update upgrades the bundle and an uninstall turns off only this plugin.

## Features

### Read documents and artifacts in a viewer beside the chat

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/viewer.en.dark.svg">
  <img alt="A Rex window split into two panes: clicking [Word #1] in Pi on the left opens annual-report.docx in a separate viewer pane on the right, with Reload, Open and Close buttons and Esc back to the chat; Command and a click open the file in its default app" src="./assets/viewer.en.light.svg" width="840">
</picture>

- **Open files where they live:** click any attachment chip in the input field, the bar above it, or a sent message to open the file in the viewer; Command+click (Ctrl+click on Linux) opens it in its default app. Attachments share a sequence across the session (for example, `[Word #1]` followed by `[Image #2]` in the next message). Reloading or resuming continues the sequence; a new chat starts at 1. The labels are `Image`, `PDF`, `Word`, `Sheet`, `Slides`, `Archive`, `Audio`, `Video`, `Folder`, and `File`. Viewing makes no copy and refreshes when the file changes. Document links in answers open in the viewer too; source-file links still open in your editor.
- **Interactive artifacts:** the `artifact` tool lets the model show an interactive HTML/CSS/JS page or any supported file in the viewer. Buttons inside a page can send your choices back as your next message.
- **Pane, dock, or private browser window:** in **Rex** (even outside fullscreen mode), **tmux** (with graphics passthrough), **WezTerm**, and **Kitty** (with remote control), the viewer opens in its own terminal **pane** beside the chat, or below it when narrower than 96 columns. Without a usable split, fullscreen Pi uses its built-in **dock**; plain terminals open a **private browser window**. Set `viewer.place` to choose directly, and run `/rich status` to see what was picked and why. With Pi’s **Show images** off, the viewer no longer opens automatically. On a local desktop, `/rich view` or a file click still opens a private window.
- **Hide, leave, or close the viewer:** press `⌃⇧V` (`Ctrl+Alt+V` on Linux) to open the viewer; if a new artifact is waiting, it opens first. In Rex, tmux, and Pi’s dock, pressing the shortcut again hides the viewer and pauses the page for up to ten minutes (in tmux, the hidden pane waits in a separate window), keeping your scroll position and form entries. A pane returns to the side and size you left it with; keyboard focus returns where it was, staying in the input field while you have text there. `/reload` keeps a separate pane, even when hidden. Click **Close** or press `q` outside a text field to end the terminal viewer; in WezTerm, Kitty, and private browser windows, the shortcut closes it too (reopening after a close starts fresh).
- **Move between items:** a click starts at the chosen attachment. Use `‹` and `›` to browse the current branch, including pictures, documents, artifacts and draft attachments. The counter is the position among all these items, not the attachment number. In a terminal viewer, `Ctrl+N` and `Ctrl+P` switch items, `Ctrl+O` opens the current item in its default app, and `Alt+Enter` switches between side-by-side and full screen in Pi’s dock.

With a document focused, press `/` to search (`Enter` / `Shift+Enter` for next/previous match), `o` for contents, `g` to jump to a page, line, or cell such as `B12`, and `+`, `-`, `0` to zoom. `Esc` closes the innermost open control first (a reply box, the contents menu, or search); when none is open, `Esc` returns the keyboard to the chat and keeps the page open in a separate pane or side-by-side dock. In Pi’s dock, pressing `Esc` over the whole screen—or narrowing the window below 96 columns—closes the view while keeping the page and your entries for ten minutes. Where **Source** appears, press `v` to toggle between preview and raw text; structured text files that fail to parse open as raw text with the reason shown.

| File | What you can do |
| --- | --- |
| PDF, Word, PowerPoint, OpenDocument, legacy `.doc` and `.ppt`, RTF (macOS) | Read pages and slides, unlock password-protected files, and copy text with paragraph breaks. Large PDFs load in parts; long Word and slide files display early pages while the rest finish laying out. |
| Excel, `.xls`, `.ods` | Jump to a sheet or cell. Choose **Sort and filter this sheet** in Contents to work with values, then **Back to sheet** for the original layout. Missing formula results in `.xlsx` and `.xlsm` are calculated for display only. |
| CSV, TSV, SQLite (`.db`, `.sqlite`, `.sqlite3`), Parquet | Sort by column value, filter rows, and copy cells as tab-separated columns (CSV/TSV headers stay fixed at the top). SQLite reads saved ordinary tables without views or pending WAL changes. Database previews cap at 32 tables, 256 columns, and 10,000 rows per table within 150,000 cells and 4 MB of values, with a notice when trimmed. |
| Jupyter `.ipynb` | Read Markdown (with KaTeX formulas), code, and saved text, table, image, or error outputs without executing cells. Unreadable outputs are marked in place. |
| JSON, GeoJSON, YAML, TOML, XML, XSD, XSL | Fold nested entries; search expands the matching branch. |
| `.diff`, `.patch` | Compare old and new lines of unified patches side by side and copy one side cleanly. |
| Source code, text, and logs | Fold indented blocks and jump to numbered lines. Large files load in ranges with **Earlier** and **Later**; search continues across ranges on `Enter`, and Select All copies the whole loaded range. Text and CSV/TSV also support GB 18030. |
| Markdown, EPUB, `.eml` | Navigate headings or chapters, or read messages and attachment names offline without external images. |
| Folders, ZIP, TAR, TGZ, GZIP | Sort and filter names and sizes without extracting files. Folders show up to 2,000 non-hidden entries; archives stop at 20,000 entries, a 4 MB ZIP directory, or 128 MB of expanded stream data. |
| TTF, OTF, WOFF, WOFF2 | Preview Chinese and Latin samples or type your own test text. |
| Mermaid `.mmd`, `.mermaid`, `.excalidraw`, `.drawio`, `.canvas`, `.dot` | View Mermaid diagrams offline; other drawings render basic shapes, labels, and links (draw.io shows the first graph; DOT supports simple graphs). |
| Pages, Numbers, Keynote | Show the embedded PDF or preview image when saved with one. |
| Pictures, audio, video, HTML, and SVG | Large PNG/JPEG/GIF/WebP photos (up to 64 MB / 50 MP) open as a fitted preview with Exif rotation respected; zoom with the wheel or `+`/`-`, pan by dragging or arrows, `0` to fit, `1` or double-click for 1:1 (the visible area sharpens from the original pixels at rest). Play media or interact with local pages; on macOS, HEIC, TIFF, and PSD open via a temporary PNG preview. |

### Reply to a passage or ask in a side conversation

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/replies.dark.png">
  <img alt="Two replies wait in Pi's input field, each with a comment: [Reply #1] from the answer and [Reply #2] from page 1 of annual-report.docx, marked #2 in the document. On the right, North led in each quarter is selected with a comment box open beside it reading Change this to three of four." src="./assets/replies.light.png" width="840">
</picture>

Select text in an answer, page, or document to open a small action bar beside it. Text still copies to your clipboard as usual.

- **Reply with a comment:** click **Reply** or press `⌃⇧R` (`Ctrl+Alt+R` on Linux). An answer selection lands in your input field as `[Reply #1]`, ready for your comment behind it; in the viewer, write the comment beside the passage and press `Enter` (it stays marked with its number until sent). Collect multiple replies across answers and documents and send them in one message. Edit, undo, or queue them like normal text; delete a chip to drop its passage, or click one to jump back.
- **A reply quotes the copy.** The selection is saved when you release the mouse or use the shortcut. You get the same text as Copy: line breaks, tabs between cells, LaTeX for formula pictures, and of a table only the cells you selected. Hidden text, Markdown markers, frames and unselected headers are not added. The model reads whose words they are, the quotation, then your comment. An earlier answer is named by its prompt; documents add the page, the cells (`Orders!B2:C4`) or the lines. If the same words stand there more than once, the line around or above them says which are meant, such as `in “North 42”` or `after “South”`. Above 6,000 characters the middle is omitted and marked. A changed file never replaces your quote; if the viewer cannot verify the passage, it leaves it unmarked. Viewer comments over 128 KiB stay open for editing.
- **Ask in a side conversation:** click **Ask aside** or press `⌃⇧Q` (`Ctrl+Alt+Q` on Linux) to fork the current branch as it stands now, without adding to the main chat. It opens beside the chat in Rex, or over it elsewhere. Once the answer finishes, press `⌃⇧Q` (or `/rich aside`) to send the last answer back—or select a passage and click **Send back**—and close the side conversation once delivered. Each return waits its turn if the chat is closed or the prompt holds a command; only one open copy of that session receives it.
- **Without a selection (including outside fullscreen mode):** where nothing is selected—or outside fullscreen mode, where Pi cannot see terminal text selections—`⌃⇧R` / `/rich reply` and `⌃⇧Q` / `/rich aside` list your clipboard (quoted exactly as copied) and the completed parts of the last answer (paragraphs, headings, lists, quotes, formulas, tables, and code, quoted as the model wrote them). Turn off `replies.bar` to hide the action bar while keeping the shortcuts.

A side conversation sends the conversation history on its first prompt, using the same model, tools, and instructions so providers with prompt caching can discount the shared prefix. Each side conversation is saved as its own session named `Aside: …` and appears in `/resume`.

### Write Markdown as it will look

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/editor.dark.png">
  <img alt="Pi's input field rendering a Markdown draft live: a heading, a bullet with the cursor inside **Q2 numbers** showing only its asterisks, an inline KaTeX fraction formula, a task checkbox, a quote, a highlighted SQL code block, and the shortcut hint ⌃⇧S for source on the bottom border" src="./assets/editor.light.png" width="840">
</picture>

- **Rendered everywhere, no jumping lines:** headings, lists, tasks, quotes, tables, code, and formulas render live in the input field no matter where the cursor sits. Only the marks of the construct under the cursor appear (`**`, `##`, `$…$`), and rows never shift up or down. `Up` and `Down` keep your visual column across formulas, links, and images, and clicks land on the character hit.
- **Continue structure anywhere:** `Shift+Enter` or `Ctrl+J` continues lists, tasks, and quotes anywhere in the draft, updates later numbers as you type, exits an empty item by one level, and keeps indentation in code blocks. Offered markers appear dim and are never sent unless you type behind them. An offered closing bracket stands dim beside the cursor and counts once you type it or press `→`.
- **Move items, not spaces:** `Tab` and `Shift+Tab` indent or outdent a list item together with its children; outside a nested item, `Shift+Tab` keeps Pi's thinking-level toggle, and `Tab` still completes file paths and LaTeX commands inside formulas. `Backspace` at the start of an item, quote, or heading removes its marker first, and steps back one level in code indentation.
- **Switch to source anytime:** press `⌃⇧S` (`Ctrl+Alt+S` on Linux) to toggle between rendered view and Markdown source. The bottom border of the input field reminds you of the key whenever the draft contains Markdown, and the choice persists in `input.mode`.

### Read formulas, diagrams, and tables in the terminal

- **Inline visuals in the chat:** display and inline math (`$…$`, `$$…$$`), Mermaid diagrams, aligned tables, HTML tags (`<details>`, `<kbd>`, `<sup>`, `<table>`), CJK bold punctuation, and side-border-free code frames (`render.frames = open`) render directly in answers.
- **Broad LaTeX and multilingual text:** KaTeX typesets terminal formulas alongside common extras (`\norm`, `\abs`, `\mathds{1}`, `\ce`, `\pu`, `\cancelto`, `multline`, `eqnarray`), text in any script installed on the machine (such as `n_{\text{样本}}`), and right-aligned equation numbers. Inline formulas that would be too small or wide take rows of their own inside the paragraph, list item, heading, or table cell.

### Keep original files intact and resize large pictures

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/attachments.en.dark.svg">
  <img alt="Two rows: report.docx stays in its folder while the viewer reads it in place and the model edits a working copy; 3456 px screenshot.png is resized under the balanced preset targeting 2000 px and 1.5 MB before going to the model as [Image #1]" src="./assets/attachments.en.light.svg" width="840">
</picture>

- **Protect attached originals:** when the model uses Pi's `edit` or `write` on an attached document or an attached file outside the project, Pi blocks the change and directs it to one reusable working copy per file in the session folder. Project text and source files stay editable in place. (Pi asks the model to use copies for conversions too, though it cannot intercept shell commands or external tools.)
- **Thumbnails and image size targets:** thumbnails appear above the input field and below sent messages. For pasted, dropped, `Ctrl+V`, or `@`-picked images, `balanced` targets 2000 px on the longest side and 1.5 MB after base64 encoding. GIFs bypass compression; if resizing fails or takes longer than 15 seconds after submit, Pi may receive the original bytes.

## Commands and settings

### Commands

`/rich` completes every subcommand, setting key, and value.

| Command | Action |
| --- | --- |
| `/rich`, `/rich status` | Show active renderer capabilities, viewer placement, terminal graphics, and settings summary. |
| `/rich on`, `/rich off` | Turn rich rendering, editing, and paste on or off without uninstalling. |
| `/rich view [demo]` | Open the viewer on the session's pictures, diagrams, documents, and artifacts (or a demo). |
| `/rich attachments [clear]` | Open the gallery at the draft or latest attachments, or clear stored draft attachments. |
| `/rich reply` | Reply to selected text, or pick your clipboard or a part of the last answer. |
| `/rich aside` | Ask about a passage in a side conversation, or send an answer back from one. |
| `/rich copy [all\|last\|<n>]` | Copy code, tables, or formulas from the last answer without borders. |
| `/rich source` | Show the last answer as raw Markdown. |
| `/rich preview [demo]`, `/rich export [demo]` | Open the last answer (or demo) in your browser, or save it as a private HTML file. |
| `/rich setup [install]` | Check terminal graphics support; `install` adds Ghostty via Homebrew on macOS. |
| `/rich demo [math\|blocks]` | Insert local visual samples into the chat (never sent to the model). |
| `/rich repaint` | Clear visual caches and re-send every picture to the terminal. |
| `/rich settings` | Open every setting in Pi's settings list. |
| `/rich set <key> <value>`, `/rich reset <key>\|all` | Change one setting or restore defaults. |
| `/rich update`, `/rich uninstall`, `/rich help` | Upgrade in place, remove the package and data, or list every subcommand. |

### Settings

Only changed settings are saved in `~/.pi/agent/pi-rich-content/config.json`. Almost all take effect right away.

| Key | Values | Default | Effect |
| --- | --- | --- | --- |
| `general.enabled` | `on`, `off` | `on` | Master switch; `off` restores native Pi rendering, editing, and paste. |
| `prompt.latex` | `on`, `off` | `on` | Ask the model to write formulas as `$...$` and `$$...$$`. |
| `render.math` | `auto`, `text` | `auto` | Typeset formulas as images when supported, or keep Unicode text math. |
| `render.diagrams` | `auto`, `on`, `off` | `auto` | Render complete Mermaid diagrams (`auto` follows Pi's Mermaid setting). |
| `render.html` | `on`, `off` | `on` | Render inline and block HTML tags; `off` shows literal tags. |
| `render.images` | `on`, `off` | `on` | Show thumbnails for standalone local images in answers. |
| `render.layout` | `on`, `off` | `on` | Draw ruled headings, aligned tables, task lists, and panels. |
| `render.frames` | `open`, `boxed` | `open` | Omit side borders on code/text frames so drag-selection copies only content. |
| `render.cjkBold` | `on`, `off` | `on` | Render CJK bold spans followed by full-width punctuation and a space. |
| `render.fileLinks` | `on`, `off` | `on` | Make existing file paths in backticks (e.g. `src/main.ts:12`) clickable. |
| `render.placeholders` | `auto`, `on`, `off` | `auto` | Use Kitty Unicode placeholders on Ghostty, Kitty, and Rex. |
| `render.browser` | absolute path, `none` | `none` | Explicit Chrome/Chromium path; `none` discovers it automatically. |
| `input.mode` | `rich`, `source` | `rich` | Show the draft rendered live or as Markdown source; toggled by `keys.source`. |
| `input.assist` | `on`, `off` | `on` | Smart line breaks, `Tab`/`Shift+Tab`, and `Backspace` for lists, quotes, and code; auto-close brackets/backticks and complete LaTeX on `Tab`. |
| `input.dock` | `on`, `off` | `off` | Show a separate rendered preview of the whole draft above the input field. |
| `attachments.enabled` | `on`, `off` | `on` | Turn pasted, dropped, or `Ctrl+V` files into clickable chips. |
| `attachments.files` | `on`, `off` | `on` | Turn documents, spreadsheets, slides, and other files into chips; `off` keeps plain paths. |
| `attachments.mentions` | `on`, `off` | `on` | Turn images picked from the `@` list into `[Image #1]` chips. |
| `attachments.sendImages` | `on`, `off` | `on` | Send image bytes to models that accept them; otherwise send local paths (`@`-picked images always include paths). |
| `attachments.compress` | `off`, `high`, `balanced`, `small` | `balanced` | Size targets (not hard caps): `high` 2576 px / 4.5 MB, `balanced` 2000 px / 1.5 MB, `small` 1568 px / 600 KB. GIFs stay unchanged. |
| `attachments.preview` | `on`, `off` | `on` | Show thumbnails of attached images above the input field. |
| `attachments.transcript` | `on`, `off` | `on` | Show attachment chips and thumbnails under sent user messages. |
| `attachments.maxMB` | `1`–`50` | `20` | Maximum accepted image file size in MB. |
| `replies.bar` | `on`, `off` | `on` | Show **Reply** and **Ask aside** beside selections in the chat, pages, and documents. |
| `artifacts.enabled` | `on`, `off` | `on` | Offer the `artifact` tool to the model; applies after `/reload`. |
| `viewer.place` | `auto`, `pane`, `dock`, `window` | `auto` | Prefer a separate pane, Pi's dock, or a private browser window; falls back if unavailable. |
| `artifacts.open` | `side`, `full`, `off` | `side` | Open new artifacts automatically (beside or below the chat, or full screen in Pi's dock), or wait until opened. |
| `artifacts.libraries` | `on`, `off` | `on` | Allow `artifact(html)` pages to load approved CDNs and Google Fonts; local files stay offline. |
| `artifacts.picture` | `on`, `off` | `on` | Return a screenshot of the page or file to the model; `off` sends text and errors instead. |
| `keys.viewer` | shortcut, empty | `⌃⇧V · Ctrl+Alt+V` | Show or hide the viewer; close it where hiding is unavailable. A waiting artifact comes first. |
| `keys.approve` | shortcut, empty | `⌃⇧I · Ctrl+Alt+I` | Approve previews of local draft images outside the working directory. |
| `keys.source` | shortcut, empty | `⌃⇧S · Ctrl+Alt+S` | Switch the input field between rendered view and Markdown source. |
| `keys.attachments` | shortcut, empty | `⌃⇧A · Ctrl+Alt+P` | Open the gallery at the draft or latest attachments. |
| `keys.reply` | shortcut, empty | `⌃⇧R · Ctrl+Alt+R` | Reply to selected text, or pick from the last answer or clipboard. |
| `keys.aside` | shortcut, empty | `⌃⇧Q · Ctrl+Alt+Q` | Ask about selected text or a picked passage in a side conversation, or send its answer back. |
| `update.check` | `on`, `off` | `off` | Check npm once a day on startup for a newer release. |

## How it works

Lazy background workers render formulas, diagrams, and thumbnails only when needed and retire when idle. The viewer pane starts on first use in its own process so scrolling and clicks never wait on Pi's main thread; a private Unix socket exchanges only the selected item, tool reports, replies, and button messages, never live video frames. Local files and generated `artifact(html)` pages run in separate, profile-free Chrome processes. The comment bar runs apart from the page's own scripts, which can neither read comments nor forge replies.

For module layers, data flows, limits, and regression test contracts, see the [architecture guide](./docs/architecture.md).

## Files, network and privacy

| Path | Contents | Lifetime |
| --- | --- | --- |
| `~/.pi/agent/pi-rich-content/config.json` | Changed settings | Until `reset` or uninstall |
| `~/.pi/agent/pi-rich-content/state.json` | Installed version and update-check timestamp | Until uninstall |
| `~/.pi/agent/pi-rich-content/artifact-state/` | Local storage saved by pages in the viewer | Until the page clears it or uninstall |
| `~/.pi/agent/pi-rich-content/artifacts/<session>/` | Saved HTML artifacts generated in that session | Kept across sessions; uninstall asks first |
| `~/.pi/agent/pi-rich-content/artifacts/<session>/copies/` | Working copies of attached documents and out-of-project files | Kept with the session; uninstall asks first |
| Pi's session folder | Side conversations, named `Aside: …`; beside each message with replies, your prompt as typed and where its passages stand | Until you delete the session |
| `~/.pi/agent/pi-rich-content/letters/` | Answers sent back from side conversations, and comments that wait for an input field holding a command | Until they reach the input field of their chat, or uninstall |
| System temp `pi-rich-{preview,viewer,page,visual}-*` | Local frame PNG, pane socket, Chrome profiles, and previews | Removed on close or exit; swept on next startup after a crash |

- **What goes to the model:** clicking an attachment or file link sends nothing to the model. Submitting file chips sends local paths (and working-copy paths when created). Submitting replies sends each quoted passage along with its file title and path, and its page, cells or lines. When the model calls `artifact(path)`, it receives the path, page errors, and a screenshot (or up to 6,000 characters of document text / 1,500 characters of visible page text when pictures are off or unavailable).
- **Offline readers and isolated parsing:** document readers load on demand and stay offline. YAML, TOML, SQLite, Parquet, and source syntax coloring parse in a short-lived bounded Node.js subprocess, and macOS document conversion skips linked resources. Local HTML and SVG files stay offline in the viewer, though their scripts can read non-hidden files in and below their own folder, so keep sensitive files elsewhere.
- **Network access:** pages created with `artifact(html)` can read nearby files (including session working copies) and, unless `artifacts.libraries` is `off`, can contact `cdn.jsdelivr.net`, `unpkg.com`, `cdnjs.cloudflare.com`, `cdn.tailwindcss.com`, `cdn.plot.ly`, `code.jquery.com`, and Google Fonts over HTTPS. Separately, `/rich preview` and `/rich export` ask before fetching remote images, and `/rich update` / `update.check` contact npm. Opening files or links in external apps uses those apps' own network settings.
- **Terminal and link safety:** clicked links open directly, while URLs constructed by page scripts ask for confirmation first. Executables and installers (`.pkg`, `.terminal`, `.jar`, `.mobileconfig`) stay plain text, and terminal control sequences are stripped from page output. Compatible local terminals transfer viewer frames via a private temporary PNG (`frame.png`); SSH sessions send frames inline over the terminal instead.

## Limits

- **Clicks need fullscreen mode:** in regular mode the terminal keeps mouse events to itself, so clicking chips in Pi does nothing; use `/rich attachments`, `/rich view`, or their shortcuts instead.
- **Replies and side conversations:** only text and table/sheet cells can be quoted (not images or charts). In a private browser window, use the bar buttons because shortcuts belong to the terminal. Side conversations require a saved session that has started and do not work under `--no-session`.
- **Viewer panes and remote hosts:** terminal splits require a supported local split command and Kitty Unicode placeholders; the plugin never turns on remote control or edits tmux settings. Over SSH or without a graphical desktop, no remote window opens, though the `artifact` tool still reports the page.
- **Formulas:** scripts outside KaTeX's bundled fonts (such as Chinese or Cyrillic) need an installed system font (serif preferred), or that formula stays text. Display formulas wider than the terminal shrink to fit, and `\includegraphics` is disabled.
- **Browser and platform requirements:** Chrome or Chromium must be installed for the viewer, document reading, and Mermaid diagrams. RTF, HEIC, TIFF, and PSD previews require macOS. Oversized, deeply nested, or damaged files show an error explaining why.

## Uninstall

Run `/rich uninstall` in Pi to restore native rendering, remove the package and its settings, and reload Pi. It asks before deleting saved artifacts and working copies, or removing a copy of Ghostty it installed. From a shell, run `pi remove npm:@orbit-labs-ai/pi-rich-content` and delete `~/.pi/agent/pi-rich-content/`.

Licensed under the [MIT](./LICENSE) license. Copyright © 2026 Orbit Labs. The installed package includes `THIRD_PARTY_NOTICES` under each `vendor/` subfolder, and exported HTML embeds notices for its styles, fonts, and scripts.
