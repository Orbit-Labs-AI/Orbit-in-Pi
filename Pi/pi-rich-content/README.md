# Pi Rich Content

English | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-rich-content?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-rich-content)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-rich-content)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

Open documents, pictures and pages the model makes in a viewer beside the chat. Choose any part of them, or of an answer, and reply to it with a comment or ask about it in a side conversation. Write Markdown that looks finished while you type, and read KaTeX formulas, Mermaid diagrams and tables directly in Pi's terminal.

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
- **Standalone Pi:** the viewer also works with the single-file download of Pi, if `node` is on `PATH`. Without it, Pi saves a generated page and names the file in the chat.
- **Plain terminals:** the viewer opens a private browser window. Tables, headings, HTML, code frames, and Unicode math still render in the terminal; use `/rich preview` or `/rich export` to open an answer in your browser.
- **Update:** `/rich update` installs the newest version and reloads Pi; your settings stay. If Pi Rich Content came with Orbit in Pi, this updates the whole bundle. For long release notes, choose **All notes** (`v`) to read beyond the highlights before you agree. Then run `/reload` in every other Pi window that is open: until then, artifacts and some `/rich` commands do not work there.

## Features

### Open documents, pictures and artifacts beside the chat

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/viewer.en.dark.svg">
  <img alt="A Rex window split into two panes: clicking [Word #1] in Pi on the left opens annual-report.docx in a separate viewer pane on the right, with Select, Open, Dock, More and Close in its title bar and Esc back to the chat; Command and a click open the file in its default app" src="./assets/viewer.en.light.svg" width="840">
</picture>

- **Click a chip to open its file:** in the input field, in the bar above it or in a sent message. Command+click (Ctrl+click on Linux) opens the default app instead. The viewer reads the file where it is, without a copy, and refreshes when it changes. Links to documents in answers open here too; links to source files open in your editor.
- **Chips count through the session,** such as `[Word #1]` and then `[Image #2]` in the next message, also after a reload or resume. The labels are `Image`, `PDF`, `Word`, `Sheet`, `Slides`, `Archive`, `Audio`, `Video`, `Folder` and `File`. When many files or replies wait at the prompt, the bar shows short labels with details for the one at the cursor, and **+N more** lists them all.
- **The model shows you pages you can operate.** Its `artifact` tool opens an interactive HTML, CSS and JavaScript page or any supported file in the viewer. A button in a page can send your choice back as your next message.
- **The latest artifact is one click away.** In fullscreen Pi its title stands in the row below the input field, beside background tasks if you have that plugin. A click opens it, another one hides the viewer. In either terminal mode, press `↓` in an empty input field, choose with `←` or `→` and press `Enter`. The title follows the current branch.
- **Browse everything of the session:** `‹` and `›`, or `Ctrl+N` and `Ctrl+P`, lead through the pictures, documents, artifacts and draft attachments of the current branch. The counter is the place among these items, not the number of a chip. `Ctrl+O` opens the item in its default app.
- **Nothing stays cut off.** **More** in the title bar, or `F1`, has the full title and path, the last notice and every command that found no room. A question from a page, a web address it wants to open or a long path outside the working directory is shown to its end, page by page with `Enter`, before you can agree. `Esc` declines at any time.

### Read a document at any size

With a document focused, press `/` to search (`Enter` and `Shift+Enter` for the next and previous match), `o` for the contents, `g` to jump to a page, a line or a cell such as `B12`, and `+`, `-` and `0` to zoom. Where **Source** appears, `v` switches between the preview and the raw text; a structured file that cannot be parsed opens as raw text with the reason. `Esc` closes what is open inside the viewer first, such as the search, and then returns the keyboard to the chat.

On a small screen, `⋯` or `m` opens the controls that did not fit. Word, PowerPoint and PDF files switch to **Text** when their print would be too small to read, and `v` leads back to the pages. Once you have chosen a view, resizing no longer changes it. Scans without a text layer stay in **Pages**. Long lines of code, logs and trees wrap, and a cell that is cut off shows its full value below the grid when you tap it.

| File | What you can do |
| --- | --- |
| PDF, Word, PowerPoint, OpenDocument, legacy `.doc` and `.ppt`, RTF (macOS) | Read pages and slides, unlock password-protected files, and copy text with paragraph breaks. Large PDFs load in parts; long Word and slide files show their first pages while the rest are laid out. |
| Excel, `.xls`, `.ods` | Jump to a sheet or cell. Choose **Sort and filter this sheet** in Contents to work with values, then **Back to sheet** for the original layout. Missing formula results in `.xlsx` and `.xlsm` are calculated for display only. |
| CSV, TSV, SQLite (`.db`, `.sqlite`, `.sqlite3`), Parquet | Sort by column value, filter rows, and copy cells as tab-separated columns (CSV/TSV headers stay fixed at the top). SQLite reads saved ordinary tables without views or pending WAL changes. Database previews end at 32 tables, 256 columns, and 10,000 rows per table within 150,000 cells and 4 MB of values, with a notice when trimmed. |
| Jupyter `.ipynb` | Read Markdown (with KaTeX formulas), code, and saved text, table, image, or error outputs without executing cells. Unreadable outputs are marked in place. |
| JSON, GeoJSON, YAML, TOML, XML, XSD, XSL | Fold nested entries; search expands the matching branch. |
| `.diff`, `.patch` | Compare the old and new lines side by side, or one above the other in a narrow window. Copy one side without the other. |
| Source code, text, and logs | Fold indented blocks and jump to numbered lines. Large files load in ranges with **Earlier** and **Later**; search continues across ranges on `Enter`, and Select All copies the whole loaded range. Text and CSV/TSV also support GB 18030. |
| Markdown, EPUB, `.eml` | Navigate headings or chapters, or read messages and attachment names offline without external images. |
| Folders, ZIP, TAR, TGZ, GZIP | Sort and filter names and sizes without extracting files. Folders show up to 2,000 non-hidden entries; archives stop at 20,000 entries, a 4 MB ZIP directory, or 128 MB of expanded stream data. |
| TTF, OTF, WOFF, WOFF2 | Preview Chinese and Latin samples or type your own test text. |
| Mermaid `.mmd`, `.mermaid`, `.excalidraw`, `.drawio`, `.canvas`, `.dot` | View Mermaid diagrams offline; other drawings render basic shapes, labels, and links (draw.io shows the first graph; DOT supports simple graphs). |
| Pages, Numbers, Keynote | Show the embedded PDF or preview image when saved with one. |
| Pictures, audio, video, HTML, and SVG | Large PNG/JPEG/GIF/WebP photos (up to 64 MB / 50 MP) open as a fitted preview with Exif rotation respected; zoom with the wheel or `+`/`-`, pan by dragging or arrows, `0` to fit, `1` or double-click for 1:1 (the visible area sharpens from the original pixels at rest). Play media or interact with local pages; on macOS, HEIC, TIFF, and PSD open via a temporary PNG preview. |

### Keep the viewer in its own pane or inside Pi

- **One viewer, two places:** by default it has a pane of its own in **Rex**, in **tmux** with graphics passthrough, and in **WezTerm** and **Kitty** with remote control. The dock shares the screen of fullscreen Pi and needs Kitty picture cells outside tmux. Press `⌃⇧E` (`Ctrl+Alt+E` elsewhere), click **Dock** or **Pane** in the title bar, or run `/rich set viewer.place dock`, and the open viewer moves. It is the same page: form entries, scroll position, zoom and the keyboard stay as they were, and a pane returns to its side and width. Pi remembers the choice. In the dock, `Alt+Enter` switches between beside the chat and full screen.
- **Hide it and take it up again:** `⌃⇧V` (`Ctrl+Alt+V` elsewhere) opens the viewer, a waiting artifact first. Pressed again, it hides the viewer, gives the pane back and pauses the page for up to ten minutes; the next press restores both. The keyboard stays with a prompt you are writing. **Close**, or `q` outside a text field, ends the viewer. From the dock, `Ctrl+D` leaves Pi as it does at the prompt, unless your prompt holds text or a text field, a search or a comment in the viewer has the cursor. If the viewer does not answer within a second, the key goes to Pi.
- **It comes back with the session:** leave the viewer open when you quit, and `pi -c`, `pi --resume` or `/resume` bring back the same page at the same reading position, with the keyboard at the prompt. This also holds after a crash or a restart of Rex, and `/reload` keeps the viewer as it is. A viewer you hid or closed stays closed, and one that is open in another Pi stays there.
- **More room for the page:** when a viewer and a background task share a column in Rex, the viewer gets two thirds of the height by default. Drag the divider to change it.
- **While Rex waits for Pi** after a restart, an idle shell holds the viewer's place. To see the page title and **Waiting for Pi** there instead, run `/rich setup rex`. It asks before it adds one rule to Rex's `init.lua`, for this installation's `pi-viewer.mjs --resume` and a session ID, and takes the rule back if Rex refuses it. **Restart** in `/rich status` shows Rex's verdict. If Pi does not return within two minutes, the pane closes; `q` or `Esc` closes it at once and forgets the page.
- **Small windows:** with fewer than 96 columns, a pane opens below the chat. With fewer than 44 rows as well, fullscreen Pi shows the viewer over the chat when you ask for it, and a new artifact waits in the row below the input field, unless `artifacts.open` is `full`. A viewer beside the chat steps aside when the window stays narrow for a second and returns when there is room. One you hid in a large window comes back over the chat in a small one, and one that covers a narrow chat moves beside it once both have room.
- **If a place is not available,** Pi tries the other one and then a private browser window, where the shortcut closes the viewer instead of hiding it. `/rich status` says what was chosen and why. While Rex has zoomed the chat, a new artifact opens in the dock or waits; opening it yourself ends the zoom. With **Show images** off in Pi, nothing opens by itself, but on a local desktop `/rich view` or a click on a file still opens a private window.

### Reply to passages with a comment

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/replies.dark.png">
  <img alt="Two replies wait at Pi's input field, their comments in the rows above it. In the answer, North led in three of four quarters is marked #1. In annual-report.docx beside the chat, North led in each quarter is marked #2, and its comment is open again beside it: Change this to three of four, with Delete, Cancel and Save." src="./assets/replies.light.png" width="840">
</picture>

Drag over text in an answer, a page or a document, and a small bar appears beside it. The text is copied to your clipboard as usual.

- **Write the comment beside the passage:** click **Reply** or press `⌃⇧R` (`Ctrl+Alt+R` elsewhere), write, and press `Enter` (`Shift+Enter` starts a new line). Only a chip such as `[Reply #1]` appears at your cursor. It holds the quotation and the comment, and a row above the input field shows the comment.
- **Open it again where it stands:** until you send it, the passage stays marked with the number of its reply, in answers, pages and documents. Click the marked words, the frame around cells or the number to change the comment there, or click the chip or its row to change it above the input field. `Enter` saves, **Delete** removes the reply with its chip, and `Esc` closes the box; if you have written something, the box first says that the next `Esc` discards it.
- **Choose whole blocks, several at once:** press `⌃⇧X` (`Ctrl+Alt+X` elsewhere), click **Select** in the viewer's title bar or beside a selection, or run `/rich select` in the chat. Point to see what a click will take, click more blocks to add them, click one again to remove it, or drag across a run. `Enter` or **Reply** then takes one comment on all of them, **Ask aside** takes them to a side conversation, **Copy** (`Ctrl+C`) copies them and **Clear** starts over. `Esc` or **Done** ends the mode and keeps your choice.

  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/blocks.dark.png">
    <img alt="Three blocks of annual-report.docx have a frame: the summary, the chart and the table rows of North and West. A bar on the page says 3 blocks and offers Reply, Ask aside, Copy and Clear. The line below the title is marked #1, and its comment, Add the date of the meeting, stands above Pi's input field." src="./assets/blocks.light.png" width="840">
  </picture>

- **What counts as a block:** in answers, also across several, paragraphs, headings with their section, lists and items, tables, rows and cells, code, formulas, diagrams and quotations. On pages also small cards, buttons and links, which a click then takes instead of using them. In documents a paragraph, a function, an entry with its children, a hunk of a patch, a slide or a shape on it, a chart, and a rectangle of cells. On a picture or a scanned page you drag a region; the model gets its position in the picture, not a second image. In Word and PDF a click beside the words takes the nearest block or cell; the margin takes the page.
- **By keyboard:** `↑` and `↓` go to the neighbors, `←` to the block around and `→` back inside; in a table the arrows go from cell to cell, and in the viewer beyond the first one to the whole row or column. `Space` takes a block, and `Shift` with an arrow extends the choice. On a picture, press `Space` at two opposite corners.
- **Without a selection,** `⌃⇧R` and `⌃⇧Q` list what you can answer to: the replies at your prompt, the clipboard and the parts of the last answer. Tick some with `Space` and press `Enter`. Outside fullscreen mode, where Pi cannot see what you select in the terminal, this list is the way, and `⌃⇧X` opens it too.
- **Send them together:** write what holds for all of them around the chips. The model reads your words first, then each reply, so a leading `/skill:name` works. A chip pasted twice sends its quotation once. Deleting a chip removes the reply, and undo brings it back. After sending, the transcript shows every comment with its sources; click a source to return to the passage. Recalled with `↑`, from the queue, or through `/tree` or `/fork`, a message has its replies to edit again.
- **The model reads what you see:** **Select** copies and quotes paragraphs from answers and PDFs without the line breaks added by the window or page. A PDF doesn’t say which breaks those are. A break stays where the next word still had room, as in a list, an address or code. Short labels and aligned equations can keep their line breaks too. The same goes for a reply to a few lines you select by dragging within a paragraph of an answer. Pi’s own Copy after a drag is unchanged. The model gets the original line breaks, indentation, tabs between cells, LaTeX for formulas and only the cells you selected. It never gets hidden text, Markdown marks, frames or headers you left out. With it go whose words they are and where they stand: the page, the lines, the cells as the file counts them (`Orders!B2:C4`), or the path of an entry (`$.items[0].rate`, `/shop/book[2]`). Where the same words occur more than once, the line around or above them says which are meant. A label ending in `…` shows only the start of the passage. All passages of a reply share 6,000 characters, at least 160 each; a longer one loses its middle, with a mark. Of a sheet, the first 10,000 filled cells are read.
- **Marks stay on their passage:** a file that changes never changes your quotation. Its mark appears where the passage still stands under its heading and behind the same words, and never on equal words elsewhere.
- **What you write is not lost:** if you close the viewer, start another session or the viewer stops while you write, your words come to the prompt as a reply. A comment for a side conversation that cannot start comes to the prompt too. While the prompt holds a command, comments wait in a queue. Only a comment over 128 KiB, or one whose last block you took away, cannot go to the prompt: the viewer warns you before closing would lose it. A fork to a point before the artifact you are commenting on asks you to save or discard the comment first.

`Alt` with a click also takes a block, where the terminal passes `Alt` on. In tmux, press to preview and release to take. In a private browser window, whose shortcuts belong to the browser, use the bar or `Alt` with a click. Turn off `replies.bar` to do without the bar; the shortcuts keep working.

### Ask in a side conversation

Click **Ask aside** or press `⌃⇧Q` (`Ctrl+Alt+Q` elsewhere) to ask about a passage without adding to the chat. This forks the current branch into a session of its own, beside the chat in Rex and over it elsewhere. When the answer is there, `⌃⇧Q` sends it back to the prompt of the main chat, or select a part of it and click **Send back**. The side conversation then closes. An answer waits if the chat is closed or its prompt holds a command, and only one open copy of the chat receives it.

The first question sends the history of the conversation again, with the same model, tools and instructions, so a provider with prompt caching can discount it. Each side conversation is saved as `Aside: …` and appears in `/resume`.

### Write Markdown as it will look

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/editor.dark.png">
  <img alt="Pi's input field rendering a Markdown draft live: a heading, a bullet with the cursor inside **Q2 numbers** showing only its asterisks, an inline KaTeX fraction formula, a task checkbox, a quote, a highlighted SQL code block, and the shortcut hint ⌃⇧S for source on the bottom border" src="./assets/editor.light.png" width="840">
</picture>

- **Rendered everywhere, no jumping lines:** headings, lists, tasks, quotes, tables, code, and formulas render live in the input field no matter where the cursor sits. Only the marks of the construct under the cursor appear (`**`, `##`, `$…$`), and rows never shift up or down. `Up` and `Down` keep your visual column across formulas, links, and images, and clicks land on the character hit.
- **Continue structure anywhere:** `Shift+Enter` or `Ctrl+J` continues lists, tasks, and quotes anywhere in the draft, updates later numbers as you type, exits an empty item by one level, and keeps indentation in code blocks. Offered markers appear dim and are never sent unless you type behind them. An offered closing bracket stands dim beside the cursor and counts once you type it or press `→`.
- **Move items, not spaces:** `Tab` and `Shift+Tab` indent or outdent a list item together with its children; outside a nested item, `Shift+Tab` keeps Pi's thinking-level toggle, and `Tab` still completes file paths and LaTeX commands inside formulas. `Backspace` at the start of an item, quote, or heading removes its marker first, and steps back one level in code indentation.
- **Switch to source anytime:** press `⌃⇧S` (`Ctrl+Alt+S` elsewhere) to toggle between rendered view and Markdown source. The bottom border of the input field reminds you of the key whenever the draft contains Markdown, and the choice persists in `input.mode`.

### Read formulas, diagrams, and tables in the terminal

- **Inline visuals in the chat:** display and inline math (`$…$`, `$$…$$`), Mermaid diagrams, aligned tables, HTML (`<details>`, `<kbd>`, `<sup>`, `<table>`, `<pre>`) with the formulas, pictures, and code in it, CJK bold punctuation, and side-border-free code frames (`render.frames = open`) render directly in answers.
- **Narrow chats:** when there isn't enough room for the column headings and numbers, a table shows each row as a list of fields. Numeric columns align on the right unless you specify an alignment. Long code block titles wrap, including names written as `title="report.ts"` after the language.
- **Broad LaTeX and multilingual text:** KaTeX typesets terminal formulas alongside common extras (`\norm`, `\abs`, `\mathds{1}`, `\ce`, `\pu`, `\cancelto`, `multline`, `eqnarray`), text in any script installed on the machine (such as `n_{\text{样本}}`), and right-aligned equation numbers. Inline formulas that would be too small or wide take rows of their own inside the paragraph, list item, heading, or table cell.
- **Copy what was written:** in fullscreen mode, a selection over code gives its lines with their tabs, and a long line in one piece however narrow the chat is. A table gives its rows with tabs between the cells and keeps empty cells in place; a formula gives its LaTeX.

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
| `/rich`, `/rich status` | Show renderer capabilities, viewer placement, terminal graphics and settings at the bottom of the chat. Tap **diagnostics** or press `d` for details; tap **PgUp** and **PgDn** to page through them. |
| `/rich on`, `/rich off` | Turn rich rendering, editing, and paste on or off without uninstalling. |
| `/rich view [demo]` | Open the viewer on the session's pictures, diagrams, documents, and artifacts (or a demo). |
| `/rich attachments [clear]` | Open the gallery at the draft or latest attachments, or clear stored draft attachments. |
| `/rich select` | Start or end block selection in the chat. Outside fullscreen mode, tick parts of the latest answer. |
| `/rich reply` | Reply to selected text, or pick your clipboard, a part of the last answer, or a reply at your prompt to change it. |
| `/rich aside` | Ask about a passage in a side conversation, or send an answer back from one. |
| `/rich copy [all\|last\|<n>]` | Copy code, tables, or formulas from the last answer without borders. |
| `/rich source` | Show the last answer as raw Markdown. |
| `/rich preview [demo]`, `/rich export [demo]` | Open the last answer (or demo) in your browser, or save it as a private HTML file. |
| `/rich setup [install\|rex]` | Check terminal graphics and Rex restart support. `install` adds Ghostty via Homebrew on macOS; `rex` asks before adding the viewer's trust rule. |
| `/rich demo [math\|blocks]` | Insert local visual samples into the chat (never sent to the model). |
| `/rich repaint` | Clear visual caches and re-send every picture to the terminal. |
| `/rich settings` | Open every setting, to read and to change by keys, mouse or touch. |
| `/rich set <key> <value>`, `/rich reset <key>\|all` | Change one setting or restore defaults. |
| `/rich update`, `/rich uninstall`, `/rich help` | Install the newest version, remove the plugin and its data, or list every subcommand. |

### Settings

Only changed settings are saved in `~/.pi/agent/pi-rich-content/config.json`. Almost all take effect right away. Pi's own **Show images** setting applies too, and with `render.diagrams = auto` its Mermaid setting.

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
| `attachments.preview` | `on`, `off` | `on` | Preview attachments above the input field. Reply comments stay visible when this is off. |
| `attachments.transcript` | `on`, `off` | `on` | Show attachment chips and thumbnails under sent messages, including earlier ones. |
| `attachments.maxMB` | `1`–`50` | `20` | Maximum accepted image file size in MB. |
| `replies.bar` | `on`, `off` | `on` | Show **Reply**, **Ask aside** and **Select** beside text selections in the chat, pages, and documents. |
| `artifacts.enabled` | `on`, `off` | `on` | Offer the `artifact` tool to the model; applies after `/reload`. |
| `viewer.place` | `pane`, `dock`, `window` | `pane` | Prefer a separate pane or Pi's dock, or open a private browser window. |
| `artifacts.open` | `side`, `full`, `off` | `side` | Open new artifacts automatically (beside or below the chat, or full screen in Pi's dock), or wait until opened. |
| `artifacts.libraries` | `on`, `off` | `on` | Allow `artifact(html)` pages to load approved CDNs and Google Fonts; local files stay offline. |
| `artifacts.picture` | `on`, `off` | `on` | Return a screenshot of the page or file to the model; `off` sends text and errors instead. |
| `keys.viewer` | shortcut, empty | `⌃⇧V · Ctrl+Alt+V` | Show or hide the viewer. A waiting artifact comes first. |
| `keys.place` | shortcut, empty | `⌃⇧E · Ctrl+Alt+E` | Move the viewer between its own pane and fullscreen Pi's dock. |
| `keys.approve` | shortcut, empty | `⌃⇧I · Ctrl+Alt+I` | Approve previews of local draft images outside the working directory. `Enter` pages through all paths before you can agree. |
| `keys.source` | shortcut, empty | `⌃⇧S · Ctrl+Alt+S` | Switch the input field between rendered view and Markdown source. |
| `keys.attachments` | shortcut, empty | `⌃⇧A · Ctrl+Alt+P` | Open the gallery at the draft or latest attachments. |
| `keys.select` | shortcut, empty | `⌃⇧X · Ctrl+Alt+X` | Choose blocks in the chat or viewer. |
| `keys.reply` | shortcut, empty | `⌃⇧R · Ctrl+Alt+R` | Reply to selected text, or pick from the last answer or clipboard. |
| `keys.aside` | shortcut, empty | `⌃⇧Q · Ctrl+Alt+Q` | Ask about selected text or a picked passage in a side conversation, or send its answer back. |
| `update.check` | `on`, `off` | `off` | Check npm once a day on startup for a newer release. |

## How it works

Lazy background workers render formulas, diagrams, and thumbnails only when needed and retire when idle. Pi starts a viewer process on first use. It reads input and draws directly in a separate pane. When docked, Pi forwards keys and mouse events over a private Unix socket and receives changed rows and graphics commands. Local files and generated `artifact(html)` pages run in separate, profile-free Chrome processes. The comment bar runs apart from the page's own scripts, which can neither read comments nor forge replies.

For module layers, data flows, limits, and regression test contracts, see the [architecture guide](./docs/architecture.md).

## Files, network and privacy

| Path | Contents | Lifetime |
| --- | --- | --- |
| `~/.pi/agent/pi-rich-content/config.json` | Changed settings | Until `reset` or uninstall |
| `~/.pi/agent/pi-rich-content/state.json` | Installed version, update-check timestamp and the path of any Rex file the plugin edited | Until uninstall |
| `~/.pi/agent/pi-rich-content/viewer/<session>.json` | Open item, pane or dock, reading position, and the running Pi's process ID and start time. Table positions include sorting and filter text. | Until you hide or close it, or it has been unused for 30 days |
| `~/.pi/agent/pi-rich-content/artifact-state/` | Local storage saved by pages in the viewer | Until the page clears it or uninstall |
| `~/.pi/agent/pi-rich-content/artifacts/<session>/` | Saved HTML artifacts generated in that session | Kept across sessions; uninstall asks first |
| `~/.pi/agent/pi-rich-content/artifacts/<session>/copies/` | Working copies of attached documents and out-of-project files | Kept with the session; uninstall asks first |
| Pi's session folder | Side conversations, named `Aside: …`; comments in the message, with the quoted passages and their locations saved alongside it | Until you delete the session |
| `~/.pi/agent/pi-rich-content/letters/` | Answers sent back from side conversations, and comments that wait for an input field holding a command | Until they reach the input field of their chat, or uninstall |
| System temp `pi-rich-{preview,viewer,page,visual}-*` | Local frame PNG, pane socket, Chrome profiles, and previews | Removed on close or exit; swept on next startup after a crash |

- **What goes to the model:** clicking an attachment or file link sends nothing to the model. Submitting file chips sends local paths (and working-copy paths when created). Submitting replies sends each passage with its source and location, including the title and path for files, the page, cells or lines for documents, and pixel coordinates for picture regions. When the model calls `artifact(path)`, it receives the path, page errors, and a screenshot (or up to 6,000 characters of document text / 1,500 characters of visible page text when pictures are off or unavailable).
- **Offline readers and isolated parsing:** document readers load on demand and stay offline. YAML, TOML, SQLite, Parquet, and source syntax coloring parse in a short-lived bounded Node.js subprocess, and macOS document conversion skips linked resources. Local HTML and SVG files stay offline in the viewer, though their scripts can read non-hidden files in and below their own folder, so keep sensitive files elsewhere.
- **Network access:** pages created with `artifact(html)` can read nearby files (including session working copies) and, unless `artifacts.libraries` is `off`, can contact `cdn.jsdelivr.net`, `unpkg.com`, `cdnjs.cloudflare.com`, `cdn.tailwindcss.com`, `cdn.plot.ly`, `code.jquery.com`, and Google Fonts over HTTPS. Separately, `/rich preview` and `/rich export` list all image hosts and ask before fetching remote images (including any public HTTPS redirects), and `/rich update` / `update.check` contact npm. Opening files or links in external apps uses those apps' own network settings.
- **Terminal and link safety:** clicked links open directly, while URLs constructed by page scripts ask for confirmation first. Executables and installers (`.pkg`, `.terminal`, `.jar`, `.mobileconfig`) stay plain text. What an answer, a page, or a file says is only shown: escape sequences and control characters in it cannot color what follows, write your clipboard, ring, or turn the order of letters around. Compatible local terminals transfer viewer frames via a private temporary PNG (`frame.png`); SSH sessions send frames inline over the terminal instead.

## Limits

- **Quitting fullscreen Pi:** Pi prints the chat in its own formatting, without new previews from Rich Content. For long sessions, set Pi’s `fullscreenExitOutput` to `resume-hint` to print only the command to resume.
- **Clicks need fullscreen mode:** in regular mode the terminal keeps mouse events to itself, so clicking chips in Pi does nothing; use `/rich attachments`, `/rich view`, or their shortcuts instead.
- **Replies and side conversations:** a region of a picture is passed on as its position, and a chart as its labels and data, not as a new image. Words that a web component keeps in a closed shadow tree cannot be read, so they are missing in a copy and in a reply. As in any browser, a drag that begins on a link selects nothing. Side conversations require a saved session that has started and do not work under `--no-session`.
- **Reading position:** Pi remembers the last pause in scrolling. Documents reopen at a page, sheet, section or line; web pages use relative scroll positions. A changed layout can shift the result. A restart reloads the page, so unsaved form input and running scripts do not survive. This record stays on disk, outside the transcript and model input.
- **Viewer panes and remote hosts:** terminal splits require a supported local split command and Kitty Unicode placeholders; the plugin never turns on remote control or edits tmux settings. Over SSH or without a graphical desktop, no remote window opens, though the `artifact` tool still reports the page.
- **Formulas:** scripts outside KaTeX's bundled fonts (such as Chinese or Cyrillic) need an installed system font (serif preferred), or that formula stays text. Display formulas wider than the terminal shrink to fit, and `\includegraphics` is disabled.
- **Browser and platform requirements:** Chrome or Chromium must be installed for the viewer, document reading, and Mermaid diagrams. RTF, HEIC, TIFF, and PSD previews require macOS. Oversized, deeply nested, or damaged files show an error explaining why.

## Uninstall

Run `/rich uninstall` while Pi is idle. It lists what it will delete and asks first. Then it closes the viewer, removes the package, its settings and the Rex rule of `/rich setup rex`, and reloads Pi, which draws as before. It asks separately about saved artifacts and working copies, and about a Ghostty it installed. In Orbit in Pi it switches off only Pi Rich Content. If you have Pi Rich Content on its own as well, it removes only the copy in use and keeps the data for the other.

By hand, run `pi remove npm:@orbit-labs-ai/pi-rich-content`, delete `~/.pi/agent/pi-rich-content/` and remove `resume.trust.pi_viewer` from Rex's `init.lua` if you added it.

Licensed under the [MIT](./LICENSE) license. Copyright © 2026 Orbit Labs. The installed package includes the bundled dependencies' licenses and notices under `vendor/`. Exported HTML embeds notices for its styles, fonts, and scripts.
