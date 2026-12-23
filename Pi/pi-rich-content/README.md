# Pi Rich Content

English | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/pi-rich-content?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/pi-rich-content)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/pi-rich-content)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

Read attached documents and interactive artifacts right beside the chat, and see LaTeX formulas, Mermaid diagrams, tables, and thumbnails rendered directly inside Pi's terminal.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="Pi showing [Word #1] and [Sheet #2] chips, a rendered table and display math formula, and annual-report.docx open in the side viewer" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/pi-rich-content
```

## Install

Run `/reload` (or restart Pi), then run `/rich demo` to see rendered math, tables, and diagrams, or `/rich setup` to check what your terminal supports.

- **Requirements:** Node.js 22.19+ on macOS or Linux. Inline pictures, diagrams, and the side viewer need Chrome or Chromium (auto-discovered, or set `render.browser`) and a terminal with Kitty Unicode placeholders (**Ghostty**, **Kitty**, or **Rex**; run `/rich setup install` on macOS to install Ghostty with Homebrew).
- **Update:** run `/rich update` in Pi to upgrade in place and reload while keeping your settings. Turn on `update.check` to check npm once a day at startup. Installed as part of Orbit in Pi, an update replaces the whole bundle, and an uninstall switches off only this plugin.
- **Plain terminals:** without Kitty graphics, tables, headings, HTML, code frames, and Unicode math still render in the terminal; use `/rich preview` or `/rich export` to open answers in your browser.

## Features

### Click any attachment or document to read it beside the chat

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/viewer.en.dark.svg">
  <img alt="A click on [Word #1] in a sent message opens annual-report.docx beside the chat; the link summary.pdf in the answer and [PDF #1] in the input box open the same way, and Command and a click open the file in its default app" src="./assets/viewer.en.light.svg" width="840">
</picture>

- **Open files without leaving Pi:** click any attachment chip in the input box, the bar above it, or sent messages to open the file beside the chat; Command+click (Ctrl+click on Linux) opens it in its default app. Attachments in one message share one sequence (for example `[Word #1]`, `[Sheet #2]`), using the labels `Image`, `PDF`, `Word`, `Sheet`, `Slides`, `Archive`, `Audio`, `Video`, `Folder`, and `File`.
- **Read office files, code, and media in the viewer:** opens PDF, Word, PowerPoint, Excel, CSV/TSV, OpenDocument, legacy `.doc`/`.xls`/`.ppt`, RTF (macOS), web pages, Markdown, source code, pictures, audio, video, and folders — with page jump, zoom, search, password prompt, and GB 18030 support. Drag over text or cells in Word, slides, or spreadsheets to copy them with paragraphs and columns preserved.
  If an Excel spreadsheet (`.xlsx` or `.xlsm`) has formulas without saved results, the viewer calculates them for display without changing the file.
- **Read files where they live:** attaching or viewing never copies your files; the viewer reads them in place and reloads when they change. Documents linked in an answer open in the viewer too, while source files still open in your editor.
- **Let the model show pages or documents:** the `artifact` tool lets the model display interactive HTML/CSS/JS pages or any supported file right beside the chat, and a button inside a page can send choices back as your next message.
- **Browse everything in one viewer:** press `⌃⇧V` (`Ctrl+Alt+V` on Linux) to open or close the viewer. With the viewer focused, use `Ctrl+N` and `Ctrl+P` to move between items and `Alt+Enter` to switch between side-by-side and full screen.

### Protect original files and set size targets for pictures

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/attachments.en.dark.svg">
  <img alt="Two rows. report.docx stays in its folder, the viewer reads it in place, and the model edits a working copy. screenshot.png with 3456 pixels is resized under the preset balanced, which aims at 2000 pixels and 1.5 MB, and goes to the model as [Image #1]." src="./assets/attachments.en.light.svg" width="840">
</picture>

- **Keep your original files intact:** when the model tries to use Pi’s `edit` or `write` on an attached document or an attached file outside the project, Pi blocks the change and points it to a reusable copy in the session folder. Project text and source files are edited in place as usual. The model is also asked to use a copy for conversions, but Pi cannot enforce this for shell commands or external converters.
- Pi shows thumbnails above the editor and below sent messages. For pasted, dropped, `Ctrl+V` or `@`-picked pictures, `balanced` targets a longest side of 2000 px and 1.5 MB after base64 encoding. GIFs bypass compression. If resizing fails or takes more than 15 seconds after you submit, the plugin may pass the original bytes to Pi.

### Render math, diagrams, tables, and rich input in the terminal

- **Typeset LaTeX and Mermaid inline:** display and inline math (`$…$`, `$$…$$`), Mermaid diagrams, aligned tables, HTML tags (`<details>`, `<kbd>`, `<sup>`, `<table>`), CJK bold punctuation, and side-border-free code frames (`render.frames = open`) render right in the transcript.
- **Type Markdown and LaTeX comfortably:** `input.mode = rich` renders completed blocks while you type, and `input.assist` closes brackets/backticks and completes LaTeX on `Tab` without changing what you send.

## Commands and settings

### Commands

`/rich` completes every subcommand, setting key, and value.

| Command | Action |
| --- | --- |
| `/rich`, `/rich status` | Show active renderer capabilities, terminal graphics, and settings summary. |
| `/rich on`, `/rich off` | Turn rich rendering, editing, and paste on or off without uninstalling. |
| `/rich view [demo]` | Open the viewer on the session's pictures, diagrams, documents, and artifacts (or a demo). |
| `/rich attachments [clear]` | Open draft or latest attachments in the viewer, or clear stored draft attachments. |
| `/rich copy [all\|last\|<n>]` | Copy code, tables, or formulas from the last answer without borders. |
| `/rich source` | Show the last answer as raw Markdown. |
| `/rich preview [demo]`, `/rich export [demo]` | Open the last answer (or demo) in your browser, or save it as a private HTML file. |
| `/rich setup [install]` | Check terminal graphics support; `install` adds Ghostty via Homebrew on macOS. |
| `/rich demo [math\|blocks]` | Insert local visual samples into the transcript (never sent to the model). |
| `/rich repaint` | Clear visual caches and re-send every picture to the terminal. |
| `/rich settings` | Open every setting in Pi's settings list. |
| `/rich set <key> <value>`, `/rich reset <key>\|all` | Change one setting or restore defaults. |
| `/rich update`, `/rich uninstall`, `/rich help` | Upgrade in place, remove the package and data, or list every subcommand. |

### Settings

Only changed settings are saved in `~/.pi/agent/pi-rich-content/config.json`. Almost all changes apply right away.

| Key | Values | Default | Effect |
| --- | --- | --- | --- |
| `general.enabled` | `on`, `off` | `on` | Master switch; `off` restores native Pi rendering, editing, and paste. |
| `prompt.latex` | `on`, `off` | `on` | Ask the model to write formulas as `$...$` and `$$...$$`. |
| `render.math` | `auto`, `text` | `auto` | Typeset math as sharp images when supported, or keep Unicode text math. |
| `render.diagrams` | `auto`, `on`, `off` | `auto` | Render complete Mermaid diagrams (`auto` follows Pi's Mermaid setting). |
| `render.html` | `on`, `off` | `on` | Render inline and block HTML tags; `off` shows literal tags. |
| `render.images` | `on`, `off` | `on` | Show thumbnails for standalone local images in answers. |
| `render.layout` | `on`, `off` | `on` | Draw ruled headings, aligned tables, task lists, and panels. |
| `render.frames` | `open`, `boxed` | `open` | Omit side borders on code/text frames so terminal drag-selection copies only the content. |
| `render.cjkBold` | `on`, `off` | `on` | Render CJK bold spans followed by full-width punctuation and a space. |
| `render.fileLinks` | `on`, `off` | `on` | Make existing file paths in backticks (e.g. `src/main.ts:12`) clickable. |
| `render.placeholders` | `auto`, `on`, `off` | `auto` | Use Kitty Unicode placeholders on Ghostty, Kitty, and Rex. |
| `render.browser` | absolute path, `none` | `none` | Explicit Chrome/Chromium binary; `none` discovers it automatically. |
| `input.mode` | `rich`, `source` | `rich` | Preview completed rich blocks inside the editor, or always show raw text. |
| `input.assist` | `on`, `off` | `on` | Continue lists/quotes, close brackets/backticks, and complete LaTeX on `Tab`. |
| `input.dock` | `on`, `off` | `off` | Show a separate rendered preview of the whole draft above the editor. |
| `attachments.enabled` | `on`, `off` | `on` | Turn pasted, dropped, or `Ctrl+V` files into clickable `[Image #1]` / `[PDF #2]` chips. |
| `attachments.files` | `on`, `off` | `on` | Turn documents, spreadsheets, slides, and other files into chips; `off` keeps plain paths. |
| `attachments.mentions` | `on`, `off` | `on` | Turn images picked from the `@` list into `[Image #1]` chips. |
| `attachments.sendImages` | `on`, `off` | `on` | Send image data to models that accept it. Otherwise send a local path if available. An `@`-picked image includes its path either way. |
| `attachments.compress` | `off`, `high`, `balanced`, `small` | `balanced` | Size targets, not limits: `high` 2576 px / 4.5 MB, `balanced` 2000 px / 1.5 MB, `small` 1568 px / 600 KB. GIFs stay unchanged. |
| `attachments.preview` | `on`, `off` | `on` | Show thumbnails of attached images above the editor. |
| `attachments.transcript` | `on`, `off` | `on` | Show attachment chips and thumbnails under sent user messages. |
| `attachments.maxMB` | `1`–`50` | `20` | Maximum accepted image file size in MB. |
| `artifacts.enabled` | `on`, `off` | `on` | Provide the `artifact` tool to the model; applies after `/reload`. |
| `artifacts.open` | `side`, `full`, `off` | `side` | Open new artifacts beside the chat, full screen, or only when you open them. |
| `artifacts.libraries` | `on`, `off` | `on` | Allow pages created with `artifact(html)` to contact approved CDN and Google Fonts hosts. Files always open offline in Pi. |
| `artifacts.picture` | `on`, `off` | `on` | Return a screenshot of the page or file to the model. With pictures off, the model still receives text and errors. |
| `keys.viewer` | shortcut, empty | `⌃⇧V · Ctrl+Alt+V` | Open or close the session viewer. |
| `keys.approve` | shortcut, empty | `⌃⇧I · Ctrl+Alt+I` | Approve previews of local draft images outside the working directory. |
| `keys.attachments` | shortcut, empty | `⌃⇧A · Ctrl+Alt+P` | Open current attachments in the viewer. |
| `update.check` | `on`, `off` | `off` | Check npm once a day on startup for a newer release. |

## How it works

Background workers render formulas, diagrams and thumbnails. The viewer uses separate, private Chrome processes for local files and pages the model creates with `artifact(html)`. Neither uses your browser profile.

See the [architecture guide](./docs/architecture.md) for how rendering, editing, attachments and the viewer fit together, and which tests cover them.

## Files, network and privacy

| Path | Contents | Lifetime |
| --- | --- | --- |
| `~/.pi/agent/pi-rich-content/config.json` | Changed settings | Until `reset` or uninstall |
| `~/.pi/agent/pi-rich-content/state.json` | Installed version and update-check timestamp | Until uninstall |
| `~/.pi/agent/pi-rich-content/artifact-state/` | Local storage saved by pages in the viewer | Until the page clears it or you uninstall |
| `~/.pi/agent/pi-rich-content/artifacts/<session>/` | Saved HTML artifacts generated in that session | Kept across sessions; uninstall asks before deleting |
| `~/.pi/agent/pi-rich-content/artifacts/<session>/copies/` | Working copies of attached documents and other attachments from outside the project | Kept with the session; uninstall asks before deleting |

Opening an attachment or following a local file link in Pi does not send the model a preview. When you submit a prompt, file chips include local paths and may also name the session folder for working copies. If the model calls `artifact(path)`, it gets the file path, rendering errors and a screenshot. With pictures off or unavailable, it can still receive up to 6,000 characters of document text or 1,500 characters of visible page text.

PDF, Office and Markdown readers work offline. HTML and SVG files also stay offline in the viewer, whether attached, linked or passed to `artifact(path)`. Their scripts can read non-hidden files in the same folder and its subfolders. Keep sensitive files elsewhere. Opening the file or a link in another app uses that app’s network settings.

Pages created with `artifact(html)` can read nearby files too, including working copies in the session folder. Unless `artifacts.libraries` is `off`, their scripts can include what they read in HTTPS requests to the approved CDN and Google Fonts hosts. Separately, `/rich preview` and `/rich export` ask before fetching remote images, and `/rich update` and `update.check` contact npm.

A page can open a link you click. The viewer may ask you to confirm an address the page constructed. Executable files and installers such as `.pkg`, `.terminal`, `.jar` and `.mobileconfig` stay plain text. The plugin strips terminal control characters from page output.

## Limits

- **A click needs fullscreen mode:** in regular mode the terminal keeps the mouse to itself, and a click on a label does nothing. Open the viewer with `/rich attachments` or its shortcut there.
- **Graphics terminals:** Ghostty, Kitty, and Rex support the side viewer and inline pictures; other terminals fall back to text math and structured layouts.
- **Browser required for viewer and Mermaid:** Chrome or Chromium must be installed for artifacts, document viewing, and Mermaid diagrams.
- **RTF viewing:** native RTF viewing is available on macOS only.

## Uninstall

Run `/rich uninstall` in Pi. It restores native rendering, removes the package and its settings, and reloads Pi. It asks before deleting saved artifacts and working copies or removing a copy of Ghostty it installed. To remove from a shell instead, run `pi remove npm:@orbit-labs-ai/pi-rich-content` and delete `~/.pi/agent/pi-rich-content/`.

Licensed under the [MIT](./LICENSE) license. Copyright © 2026 Orbit Labs. The installed package includes `THIRD_PARTY_NOTICES` under each `vendor/` subfolder. Exported HTML carries the notices for the styles, fonts and scripts it embeds.
