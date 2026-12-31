# Changelog

English | [简体中文](./CHANGELOG.zh-CN.md)

## 0.1.13 — 2027-01-01

- Only the version number changed to match the bundle.

## 0.1.12 — 2026-12-29

- Only the version number changed to match the bundle.

## 0.1.11 — 2026-12-29

- **Run `/reload` in every Pi that was open during this update.** Until then, artifacts, `/rich copy`, `/rich reply`, `/rich status`, `/rich setup` and `/rich preview` fail there with “Cannot find module”, because the old version looks for files that the update has replaced. From this version on, such a window tells you to run `/reload`.

### Replies and comments

- **Reply to several blocks at once.** Press `⌃⇧X` (`Ctrl+Alt+X` outside macOS), run `/rich select` or click **Select**, and take paragraphs, cells, code, formulas or diagrams across answers, or blocks of a web page, Markdown, a Word file, slides, a spreadsheet, a PDF or a picture. Then write one comment on all of them, ask aside or copy them, by mouse, touch or keyboard.
- **Write a comment beside its passage, and open it again there.** A small box now opens at the selected words of an answer too, and only a chip such as `[Reply #1]` goes into your prompt. Until you send it, the passage stays marked with that number, in answers, pages and documents. Click the words, the number or the chip to change or delete the comment, instead of rewriting it in the input field.
- **What you write is not lost.** A comment Pi cannot take stays open; after a pause, **Ask aside** used to close the field and send nothing. If you close the viewer, start another session or the viewer stops while you write, your words come to the prompt, as they do when a side conversation cannot start. If they cannot, because the comment is over 128 KiB or its last block is gone, the viewer warns you before it closes. A draft that goes along to another session keeps its quotations.
- **A page cannot touch your comment.** Before, its scripts could change or read what you were writing, or take the keyboard away. The bar now also works in pages that stop every click, in dialogs and above full-screen parts.
- **Quotations say exactly what you selected.** When you copy or quote a paragraph with Select, the line breaks added by the chat or a PDF page stay out. Lists, addresses and code keep theirs, as do short labels and aligned equations on a PDF page. Chinese from a PDF has no stray blanks, and no radicals that only look like its characters. A shortened label ends in `…` instead of cutting off a word or part of an emoji without warning. Copy and Reply no longer leave out words of a web page: “Alice did not sign” could become “Alice sign”. Code keeps the indentation you selected. A spreadsheet quote names its cells, such as `A2:C3` even with a blank column A, and an entry of JSON, YAML, TOML or XML its path, such as `$.items[0]["unit.price"]`. Beyond 10,000 filled cells, the quote says where it was cut.
- **Marks and labels find their passage.** After a change of the file, a mark no longer appears on equal words elsewhere. A label leads back into code, headings, quotations and tables at every width of the chat, and to the view its passage is from, such as **Source**.
- The model reads your instructions before the replies, so a leading `/skill:name` works. After sending, the transcript shows every comment in full, with a link to each passage.
- `replies.bar` now lists all three buttons: **Reply**, **Ask aside** and **Select**.
- A selection in the chat stays with its words when a formula above it arrives or the width changes. A drag in the viewer ends wherever you let go of the button.

### Viewer

- **Move the open viewer between its own pane and Pi.** Press `⌃⇧E` (`Ctrl+Alt+E` elsewhere), click **Dock** or **Pane** in its title bar, or set `viewer.place`. The same page goes along, with form entries, scroll position and zoom, and Pi remembers the choice. The value `auto` is gone: `pane`, the default, does the same.
- **The viewer comes back with its session.** Leave a page open when you quit, and a resumed session shows it again at the same place, also after a crash or a restart of Rex, without taking the keyboard. If you allow it with `/rich setup rex`, Rex shows the title of the page while it waits for Pi, instead of a shell.
- **Open the latest artifact with one click.** Its title stands in the row below the input field; another click hides the viewer. Without a mouse, press `↓` in an empty input field.
- **Hiding gives the terminal its pane back,** also in WezTerm and Kitty, and the dock survives `/reload`. In a window that becomes narrow, a viewer beside the chat steps aside until there is room. On a phone, a new artifact waits below the input field instead of covering the chat.
- **One viewer for the Mac and the phone.** A viewer you hid in a large window comes back over the chat in a small one, and in its pane in the large one again. One that covers a narrow chat moves beside it as soon as both have room.
- **Nothing is cut off on a small screen.** **More** in the title bar, or `F1`, has the full title, path, last notice and every command. A question from a page and the address it wants to open can be read to the end before you agree; their end used to be missing.
- **A new artifact opens where you can see it.** It no longer opens unseen behind a chat that Rex has zoomed. Where the dock is not available, Pi tries a pane before a browser window. After a refused split, a change of another setting no longer closes the viewer.
- **Artifacts no longer overwrite one another** when their titles differ only in punctuation or capitals or after 60 letters, or when two branches use the same title. After `/tree`, the shortcut and `/rich view` stay with the artifacts of the current branch.
- The viewer also works with the standalone Pi download, as long as Node.js is on `PATH`.
- Pictures and diagrams follow the settings of the running Pi at once, and `attachments.transcript` also changes messages you have already sent. A missing `@sample.png` no longer opens `sample.png` instead.

### Documents

- **Word, PowerPoint and PDF files open as text where their pages would be too small to read.** `v` leads back to the pages, and your own choice stays when you resize the window.
- **Document controls fit a phone.** What has no room is behind `⋯` (or `m`). Long lines of code, logs and trees wrap, a patch puts the old lines above the new ones, password prompts and long error messages fit, and a search survives turning the screen.
- **Tap a cell to read all of it** below the grid. Numbers in data tables align on the right. A sorted sheet keeps the row numbers of the file, `g` goes to the row with that number, and columns without a name of their own get their letter.
- Task lists in Markdown files, notebooks and exported answers show each box in front of its words, without a bullet.

### Chat and input field

- **Tables stay readable in a narrow chat.** They turn into lists of fields before a number or a heading breaks apart, and number columns align on the right. Titles of code blocks wrap, also those written as `title="…"`.
- **Copying keeps every cell and every tab.** Empty cells at either end used to be left out, which moved the others, and empty rows vanished. Code comes back with its tabs and in whole lines at every width, also from quotes, lists and HTML. A line or frame alone copies nothing.
- **HTML blocks lose nothing.** `&lt;b&gt;` shows as text instead of vanishing, code stays in its quote or list item, formulas work in table cells, and names of pictures may have spaces and brackets. Formulas and pictures in them appear as soon as they are ready.
- **Text can no longer give your terminal commands.** Escape sequences in answers, pages and files that color what follows, clear the screen or write the clipboard are left out, as are the bell and marks that turn the order of letters around. Hebrew, Arabic and emoji stay as they are.
- Quotes and lists within each other in a narrow chat, and HTML with thousands of unfinished tags, no longer freeze Pi.
- Many attachments and replies fold into short labels and **+N more**, and each half of a label that wraps opens its item.
- You can read the full question before confirming setup, removal or image previews. It lists every host for web images and every path for draft images outside the working directory.
- `/rich status` opens at the bottom of the chat, like `/rich settings`. Tap **diagnostics** to read the whole report, including long warnings, without a keyboard.

### Speed

- **Long chats redraw less.** With 300 answers, changing the height of the window takes 1 ms instead of 400. While an answer with a Mermaid diagram arrives, drawing it takes half the work, because Pi no longer reads all of it again for every piece. Another width no longer colors the code anew, and 1,200 code blocks with tabs are laid out in 17 ms instead of 263. When you quit fullscreen Pi, Rich Content no longer redraws every formula and picture for the terminal.
- The viewer opens faster. On an M-series Mac, a click brings the first picture after 0.47 seconds instead of 0.61, and a hidden viewer is back after 33 ms instead of 56.
- The list of parts to reply to opens at once, also for a very long answer.

### Shared by the Orbit plugins

- **Settings at every window size.** `/rich settings` and `/rich help` fit any window from 32 columns by 10 rows up, by keys, mouse or touch. Enter or a tap switches a setting or lists its choices, `→` explains it and shows its full value, and a value you have to type comes into the input field with its command. A choice that is cut off opens in full before you can take it.
- **Updates.** Before you agree, the update command shows highlights for each plugin and offers **All notes** (`v`) for a long release. The first new session after an update shows what changed since your last version, once, whether you used `/rich update`, `pi update` or `pi install` with a version. `/rich update` also updates a second copy, such as one for a project, leaves a newer one alone, and says what it did after Pi has reloaded. In Orbit in Pi, `update.check` now looks for a newer bundle; it did nothing there before. If you pin several plugins to the same new version, their shared notes appear once.
- **Uninstalling.** If Pi Rich Content is installed on its own and in Orbit in Pi, `/rich uninstall` removes only the copy in use and leaves settings and data to the other. A copy loaded from a folder or with `pi -e` no longer removes the npm installation of the same name. On a short screen you can read the question to its end, as that of an update, before Enter agrees.
- **After a Rex restart.** When the `/rich view` pane shares a column with a background task, the page gets twice the height of the task unless you move the divider. Pi checks the old pane again before closing it.
- **Rex panes.** A pane opens about 60 ms sooner, and beside Pi even if you moved an earlier one to another tab. Closing panes while Rex quits no longer starts a second Rex server that takes over your sessions.
- **Faster start.** The npm package now contains compiled JavaScript, so Pi starts and reloads faster, above all the first time after an installation.
- **Leave Pi from the dock.** `Ctrl+D` now ends Pi while the dock has the keyboard, too. It still belongs to the viewer when the cursor is in a text field, a search or a comment there, and does not quit Pi while your prompt holds text.
- When you click **Close** or use the shortcut to hide the dock, you can type at the prompt straight away without losing the first keys.
- An empty field for formatted text in a page takes your first letter, also a `q`, which used to close the viewer.
- `Ctrl+=`, `Ctrl+-` and `Ctrl+R` in a page count once. In terminals that also report when a key is let go, such as Rex, they zoomed two steps and loaded the page twice.
- **Quitting Pi.** Pi waits up to two seconds for all Orbit plugins to stop, even if `rex` or the viewer no longer answers. Before, a viewer in a pane of its own could keep it for 30 seconds.

## 0.1.2 — 2026-12-25

- Attachments count up across messages, including after a reload or resume. Clicking a chip or thumbnail opens the session gallery at that attachment, with earlier files, pictures, artifacts and the current draft a step away. Repeated numbers in older chats are fixed for display without changing saved messages.
- Switching from a small picture to a larger one no longer leaves the viewer blank when the terminal clears the previous picture during upload.
- Wide screenshot previews keep more text detail within the same pixel budget. Small PNGs that fit are shown without resampling.

## 0.1.1 — 2026-12-25

- **Viewer in a separate pane beside the chat.** In Rex (even outside fullscreen mode), tmux (with graphics passthrough), WezTerm and Kitty (with remote control), the viewer opens in its own terminal split beside the chat, or below it when narrower than 96 columns. Without a usable split, fullscreen Pi uses its built-in dock and plain terminals open a private Chrome window. Set `viewer.place` to choose directly; `/rich status` shows what was picked and why. The pane runs outside Pi, follows Pi's theme and keeps its state, waiting artifact and queued button presses across `/reload`. Resuming a saved session does not open the viewer; turning off Pi's **Show images** stops automatic opening while still letting `/rich view` or a file click open a private window on a local desktop; over SSH, `artifact` still reports pages to the model without opening a remote window.
- **Hide the viewer and pick up where you left off.** In Rex, tmux and Pi's dock, the viewer shortcut (`⌃⇧V` / `Ctrl+Alt+V`) hides the viewer and pauses the page for up to ten minutes, keeping your scroll position and form entries (returning a hidden pane in real Rex on macOS took 13–26 ms with 300 answers, already drawn; 56 ms median in 4-run pairs). A pane returns to the side and size you left it with (including zoomed tmux panes), returns the keyboard to whoever had it without pulling it away from a prompt you are typing in, resumes playing audio or video, reloads files changed while away (showing "Updated") and finishes downloads started right before hiding (notifying the chat where they were saved). If a new artifact arrives while you are using a page, it waits and the shortcut shows it first. `Esc` closes open document controls or a reply box first, then returns the keyboard to the chat while keeping the page open in a pane or side-by-side dock; in Pi's dock, `Esc` over the whole screen or a narrow window closes the view while keeping the page and entries for ten minutes. Click **Close** or press `q` outside a text field to end the viewer; in WezTerm, Kitty and private browser windows, the shortcut closes it too.
- **Faster viewer opening and interaction.** Compatible local terminals read frames from a single private temporary PNG instead of base64 text on every frame (SSH and other terminals keep inline transfers), unchanged frames are skipped, wheel turns coalesce cleanly, hidden pages pause once active reads finish, and Chrome's first blank page is prepared while the model writes an artifact. On a quiet M-series Mac (macOS arm64), click-to-first-picture measured 360 ms cold / 95 ms warm for HTML, 449 / 212 ms for PDF, 576 / 330 ms for Word and 462 / 218 ms for Excel; interaction latency measured 15–18 ms (wheel 15 ms, click 15 ms, key 16 ms, drag 18 ms, slowest 33 ms) at 59 pictures/s while scrolling (PDF 56, Excel 43, Word 31 pictures/s), with quiet pages using 0.1 ms/s of the plugin and sending no frames. Pages stuck in an endless script can now be hidden or closed cleanly without keeping a CPU core busy or blocking `/quit`. Dragging to select text in a page or document works from any point inside a letter, and dragging on already-selected text starts a new selection.
- **Large photos open right away and sharpen at rest.** In the pane and dock, large photos decode in a separate process into a fitted preview with Exif rotation respected, keeping Pi responsive. On macOS (median of 3 runs in the packed plugin), a 12 MP JPEG opened in 955 ms in the pane (489 ms in the dock) and a 48 MP JPEG in 1,349 ms (674 ms in the dock). Zoom with the wheel or `+`/`-`, pan by dragging or arrows, or press `1` / double-click for 1:1; once movement stops, the visible area is sharpened from the original pixels. Attachment thumbnails also decode at thumbnail size instead of full-size PNGs.
- **Reply to passages with comments.** Select text in an answer, page or document and click **Reply** or press `⌃⇧R` (`Ctrl+Alt+R` on Linux) to insert `[Reply #1]` at your prompt, or write a comment beside the passage in the viewer and send several replies together. Each reply quotes the exact text Copy would produce—line breaks, tabs between cells, LaTeX for formula pictures and only the selected cells of a table—never hidden page text, Markdown markers, frames or unselected headers. The model receives whose words they are (naming earlier answers by their prompt), the document's page, cells or lines, and surrounding text when the same words repeat; passages above 6,000 characters visibly omit the middle. Click a chip to return to the passage, even after resuming, without replacing your quote if the file changed.
- **Ask in a side conversation.** Click **Ask aside** or press `⌃⇧Q` (`Ctrl+Alt+Q` on Linux) to fork the current branch into its own saved session (`Aside: …`, with the same model, tools and instructions) beside the chat in Rex or over it elsewhere, without adding to the main chat. Once the answer finishes, press `⌃⇧Q` or click **Send back** to queue the last answer or your selection back to the original chat's prompt in order (waiting if the chat is closed or holds a command). Without a selection (including outside fullscreen mode), `⌃⇧R` / `/rich reply` and `⌃⇧Q` / `/rich aside` list your clipboard and the completed parts of the last answer. `replies.bar` hides the bar without disabling shortcuts.
- **Live-rendered input field.** The input field stays rendered wherever the cursor sits, instead of falling back to Markdown source when you move into the text or write more than 16 KB. Only the marks around the cursor appear, lines never shift up or down, `Up` and `Down` keep your visual column across formulas, links and pictures, and clicks land on the character hit.
- **Structure-aware editing and source toggle.** `Shift+Enter` or `Ctrl+J` continues lists, tasks and quotes anywhere in the draft, updates later numbers as you type, exits an empty item by one level and keeps indentation in code blocks. Offered markers and closing brackets appear dim and are never sent unless accepted. `Tab` and `Shift+Tab` indent or outdent a list item with its children; `Backspace` at the start of an item, quote or heading removes its marker first and steps back one level in code indentation. Press `⌃⇧S` (`Ctrl+Alt+S` on Linux, configurable via `keys.source`) to switch between rendered view and Markdown source; the choice persists in `input.mode`.
- **KaTeX formulas in the terminal.** KaTeX replaces MathJax for terminal formulas as well as Markdown previews. Every KaTeX command works alongside common extras (`\norm`, `\abs`, `\mathds{1}`, `\ce`, `\pu`, `\cancelto`, `multline`, `eqnarray`). Formulas can include text in any script installed on your machine (such as `\text{准确率}` or `n_{\text{样本}}`), including bold and right-to-left scripts, preferring a serif font. `\tag{…}` and numbered environments show right-aligned numbers counted across each answer, and `\\` breaks lines outside tables.
- **More readable inline formulas and 0.1.0 formula fixes.** Inline formulas render larger so fractions and sums stay readable; one that would still be too small or wide takes rows of its own inside its paragraph, list item, heading or table cell. Line breaks and unreadable neighboring formulas no longer turn the rest of a paragraph's math into plain text. Fixed bugs from 0.1.0: formulas that shift content outside their picture (such as `\moveright 1em{b}`) no longer crash Pi; formulas at the start of quotes or headings in fullscreen mode no longer stay blank; copying takes multi-row formulas once as LaTeX, keeps adjacent formulas (`$x$$y$`), copies only the selected cells of a table and leaves out the line drawn under a heading; text after a formula in a quote keeps the quote's color.
- **Formulas as strong as the text around them.** The hairlines of the formula font are about a pixel wide on a screen and looked pale beside the terminal's text, although both have the same color. Outlines are now slightly heavier, on light and dark backgrounds, and bold symbols still stand out. Tables without a frame have one continuous rule below the header; the short one below each title looked like the bar of a fraction in a narrow table.
- **Faster streaming, resizing and reopening.** On a quiet M-series Mac (macOS arm64, `scripts/benchmark.mjs`), reopening 60 answers with 419 formulas dropped from 3.4 s, 36 redraws and 2.3 s on the main thread to 455 ms, 2 redraws and 0.21 s on the main thread; the first formula dropped from 102–105 ms to 35 ms; streaming dropped to 1.08× Pi alone; and history redraws measured 1.8× Pi alone after a resize and 1.7× after a theme change. Answers and the input field share one lazy formula worker that starts only for math and stops when idle. Reopened chats draw visible pictures first, then off-screen formulas from the latest answer upward in small batches so paging up right after reopening shows them in 50–95 ms (down from 670–750 ms under load); resizes keep images the terminal still holds.
- **More document formats.** Open Jupyter notebooks (`.ipynb`, with saved output and Markdown formulas), collapsible JSON/GeoJSON/YAML/TOML/XML trees, side-by-side `.diff`/`.patch` files, SQLite and Parquet tables, EPUB books, `.eml` mail, ZIP/TAR/TGZ/GZIP listings without unpacking, TTF/OTF/WOFF/WOFF2 font samples, Mermaid (`.mmd`/`.mermaid`) and drawing files (`.excalidraw`/`.drawio`/`.canvas`/`.dot`), iWork previews (`.pages`/`.numbers`/`.key`), and on macOS HEIC, TIFF and PSD images.
- **Unified document controls and faster, safer opening.** Documents share `/` find, `g` jump, `o` contents, `+`/`-`/`0` zoom and `v` or **Source** for raw text. Broken structured text files fall back to raw text with the reason shown, and damaged or empty documents say so in plain words instead of showing a blank page. Code and logs support folding, ranged loading for large files and cross-screen copy; tables sort numbers and sizes by value and copy in columns. Parsing runs in a bounded subprocess, macOS conversion skips linked files, Word and slide decks display early pages while later ones finish laying out, PDFs read smaller ranges and Excel calculation starts alongside reader loading.
- **Smaller installation.** Clean npm installs on macOS arm64 dropped from 256.9 MB across 26,476 files (168 packages, 62.5 MB downloaded) to 49.4 MB across 1,177 files (10 packages, 19.4 MB downloaded; the plugin's own tarball is 16.4 MB, up from 5.6 MB as it bundles runtime browser assets). Removed MathJax and Puppeteer (diagrams connect to Chrome directly, and WebP previews no longer load Mermaid), reused the existing Pi installation as an optional peer, omitted unused Office, KaTeX and highlight.js files at pack time and embedded each math font once as WOFF2 in exported HTML.

## 0.1.0 — 2026-12-24

### Security

- Local HTML and SVG files now stay offline in the viewer, including attachments, linked files and files opened with `artifact(path)`. Scripts can still read non-hidden files in and below the same folder. `artifacts.libraries` applies only to pages created with `artifact(html)`.

### Added

- **Read attachments beside the chat.** Click a label such as `[PDF #1]` in the input box, the bar above it or a sent message. Thumbnails work the same way. Command+click (Ctrl+click on Linux) opens the file in its usual app.
- **Read documents in the viewer.** Open PDFs, Word, PowerPoint, Excel, CSV and TSV, OpenDocument, legacy `.doc`, `.xls` and `.ppt` files, web pages, Markdown, source code, pictures, audio, video and folders. On macOS you can also read RTF.
- Jump to a page, zoom, search or enter a document password. Copy text with paragraph breaks and cells in columns. Large PDFs load a page at a time. The viewer also reads GB 18030 text and tables.
- When Excel formulas have no saved results, the viewer calculates values for cells and charts without changing the file. If it cannot calculate a formula, it shows the formula itself.
- The model can show a report or spreadsheet with `artifact`. Links to documents in answers open in the viewer, too. Links to source files still open in your editor.

### Changed

- The package includes third-party notices and links to the source of elkjs. Exported HTML includes notices for its embedded styles, fonts and scripts.
- Attaching or viewing a file makes no copy. The viewer reads the original and follows changes. It opens beside the chat when there is room and uses the full screen otherwise.
- For attached documents and files attached from outside the project, Pi blocks `edit` and `write` on the original and directs the model to one working copy per file and session. Project text and source files are still edited in place.
- `/rich help` now explains each subcommand separately.
- Markdown documents can now contain up to 3,000 formulas and 2 MB of text, up from 128 formulas and 256 KB.
- The installation takes less space because it includes only the parts of Mermaid and the PDF reader needed for display.

### Fixed

- `/reload` keeps draft attachments, their undo history and the links in sent messages. Undo no longer adds a suggested bracket or list marker after a reload.
- Prompt history, `/tree` and sent labels keep each picture tied to its own file, even when two prompts have the same text or two files contain the same picture.
- Ending a session cancels unsent artifact replies and prompts still waiting for image compression.
- Canceling an artifact update before it starts leaves the saved page and the viewer alone. Switching pages no longer lets one page save a download after you click another.
- The viewer reports missing files and pages that stop responding after a click. Closing a page during a reload no longer keeps Chrome running.
- If Pi cannot read your settings, it explains the problem and uses defaults without overwriting the file.
- In full screen, copying through the end of an answer keeps the last table row tab-separated and omits the last code border. Two identical display formulas in the selection are both copied.
- Resizing the editor or a long conversation no longer loses formulas or their formatting. Switching terminals frees the old images. New formulas and pictures keep appearing even in very long sessions.
- `render.placeholders` now applies to pictures and diagrams as well as formulas. Visible previews load first, and `/rich repaint` can restart a stalled renderer.
- After a change of font size or display, untouched pages redraw at the new resolution. Pages you have used keep their state until you reload them.

## 0.0.31 — 2026-12-22

### Security

- **A page can no longer open an address of its own choosing.** Any click or key in an artifact let it open whatever it liked, so a hostile page could carry the contents of the files beside it out in an address such as `https://attacker.example/?d=API_KEY…`. Now only a link you click opens at once. Any other address is shown to you first and opens only if you say yes, and so is a link the page put together itself after it had read a file.
- **What a page says can no longer control your terminal.** An error, a question, a message or the text of an artifact could carry terminal commands, for example one that replaces your clipboard without a click. They ran again whenever that row was drawn, also in a resumed session. Control characters are now removed before they reach the terminal, the session or the model, and rows of earlier sessions are cleaned when they are drawn.
- A click on empty space, or a key while no field has the focus, no longer lets a page send a message to the model or save a file. Buttons, links, fields, pictures and text still do.
- A path in backticks or a sent file chip becomes a link only if it names a document, picture, audio or video file, archive, text or source file, or an ordinary folder. Files that the system runs, installs or connects to without being marked as executable, such as `setup.terminal`, `installer.pkg`, `tool.jar` or `wifi.mobileconfig`, looked like any other code and opened with one click. They now stay plain text, and `o` in the viewer does not open them either.
- Files that an artifact saves are marked as downloads on macOS, so the system warns before it opens an app or a script among them.

### Fixed

- **What you type is what is sent.** The typing assistant added a second `$`, `*` or `_` to shell variables, globs and names such as `_private`. It also left a closing bracket behind after a smiley `:(`, a range `[0, 1)`, `(call foo(bar) and baz)` or a link pasted into brackets, and doubled the markers of a list or quote you typed out yourself. `$`, `*` and `_` are no longer paired. A closing bracket or backtick it adds is typed over as before, and goes if you send, move away or write on without it. So does a list marker with nothing after it, and three backticks no longer bring a second fence. Lists now also continue after a line with a shell variable such as `$HOME`.
- **New formulas are always typeset, however long the session.** After 128 different formulas, new answers showed their math as plain text. After a resume the oldest answers had images and the newest did not, and a new font size, theme or window width turned older formulas into text for good. Now the formulas that were off screen the longest make room, and come back when you scroll to them. After a resume the newest are typeset first, a resize keeps the images it has, and one answer can hold more than 64. In regular mode, where the terminal scrolls on its own, only the oldest turn into text once its share is full, and `/rich status` says how many.
- **A prompt that you take back sends its attachments again.** After ↑ and Enter, `[PDF #1]` and `[Image #2]` still stood in the text, but no path and no picture went out, and nothing said so; `/tree`, `/fork` and `/new` lost pictures the same way. The attachments now come back with the text, and never the ones of another prompt with the same number. If one is gone, its chip is named before you send.
- **Every diagram and picture is drawn, however many there are at once.** After a resume, a resize or a new font size, a session with more than 8 diagrams or 9 pictures showed the rest as "unavailable" for good. They now wait for their turn, the latest first, and all appear; one answer can hold 64 diagrams instead of 8. A picture that was made again under the same name is shown as it is now.
- **The model sees the whole page.** If a page placed its content freely, such as a full-screen canvas, a board below a toolbar or a dialog, the model got a strip of 120 pixels and "No errors", and repaired what was not broken. The picture now reaches down to the lowest thing one can see.
- **What an artifact sends while Pi compacts is no longer lost.** The viewer said "Sent to the chat", but Pi had refused the message. It now waits until Pi is done, and "Sent to the chat" appears only once the message is there.
- **A dialog no longer hides behind a full-screen picture.** A question of Pi or an extension opened unseen below it and took the keys, so Enter could answer "Yes". The viewer now steps aside and comes back after your answer.
- Large pictures are scaled down instead of refused, in answers, drafts and the viewer. A full-screen screenshot of a MacBook (5.9 megapixels) failed with "check Chrome, syntax and rendering limits", and so did many photos shown large on a high-resolution screen. Files of up to 32 MB and 50 megapixels are shown now, and a session has no 24 MB total for them any more.
- When a diagram or picture is not shown, the message names the real reason: no such file, outside the working directory, on the web, too large, no Chrome, or a source Mermaid does not accept.
- Two open Pi windows keep each other's settings. A window wrote the settings it had read when it started, plus the one you changed there, so `/rich set render.frames boxed` in one window was gone after a change of any other setting in the second. A change now applies to the settings file as it is at that moment. If the file cannot be read, nothing is changed; once you have repaired it, settings can be changed again without `/reload`.
- Pages with an animation need about half the processor time: 16 pictures a second instead of 36 while you use the page, and 6 instead of 16 once you have not touched it for 30 seconds.
- Leaving fullscreen mode closes the panel beside the chat. It still counted as open, so the next press of ⌃⇧V (Ctrl+Alt+V on Linux and Windows) did nothing, and its page went on running unseen.
- Emoji and rare Chinese characters typed into a page arrive as they are, not as `����`.
- A picture over the whole screen keeps its proportions on terminals with more than 240 columns or 100 rows; at 430 columns it was 1.8 times too wide. A page on a screen with more than 297 columns is shown in the middle; it came out garbled.
- A new page written without `<html>` around it runs even if its script contains HTML text such as `"<html>…"`. A line was inserted into that text and broke the script.
- An artifact without a title no longer fails. It takes the page's own title, else its first heading, else "Artifact".
- Updating or uninstalling could undo package changes that another Pi session made while a question was open or npm was running. Those changes are now kept. If the registration of Pi Rich Content itself changed meanwhile, the command asks you to run it again.

### Changed

- A question of a page takes the rows it needs instead of being cut at the end of the line. Enter or `y` agrees to an address only after the question has been there for a second, so a key you were typing opens nothing.
- What the model is told about artifacts is now true: a page beside the chat can be as narrow as 360 pixels, a picture comes only for models that can see, and with `artifacts.libraries off` there are no libraries.

## 0.0.30 — 2026-12-22

### Added

- **Artifacts: the model can show interactive pages beside the chat.** With its new `artifact` tool it writes a page, such as a chart, a comparison, a form or a simulation, and the page opens next to the chat at your screen's resolution. Click, drag, scroll and type in it while you go on talking. A button of the page can send its state to the model as your next message. The model sees the rendered page and its errors, and its edits show at once.
- Pages run in a private headless Chrome that has nothing of your browser and reaches no host except well-known ones for libraries and fonts. `artifacts.open` sets where new pages open, `artifacts.libraries off` removes their network, and `artifacts.enabled off` removes the tool. Artifacts need Chrome or Chromium and a terminal with Kitty placeholders (Ghostty, Kitty or Rex).
- **One viewer for every picture of the session.** ⌃⇧V (Ctrl+Alt+V on Linux and Windows) opens what the model read, captured or made while it worked, attachments, diagrams and artifacts. The arrow keys go through all of them, also in a resumed session, and in fullscreen mode a click on a picture in the transcript opens it. The wheel zooms where the pointer is, and the terminal scales the picture itself, so zooming is immediate.
- The viewer opens beside the chat or on the whole screen. `f` switches between the two.

### Changed

- `/rich view` shows the whole session instead of the last answer, and the viewer and attachment shortcuts open the same viewer. A draft with pictures or diagrams still comes first.
- `/rich uninstall` asks before it deletes artifacts.

### Fixed

- Formulas, thumbnails and pictures are sharp and keep their proportions in a tab that was in the background when Pi started, such as one Rex restored, and after the font size or display changed. Pi asks the terminal for the size of its characters only once, and such a tab answers with a guess.

## 0.0.29 — 2026-12-22

### Fixed

- **A long line of code no longer freezes Pi or ends it.** Each row of a wrapped line repeated every color before it and was cut out of the whole line again: minified JSON of 40,000 characters took 2.3 seconds at every update, and 160,000 characters took all of Pi's memory, which ended the session. They now take 0.04 and 0.14 seconds, as they do in Pi alone.
- A large block of HTML is converted in one pass: 160,000 characters take 0.1 seconds instead of 0.5.

## 0.0.28 — 2026-12-22

Requires Pi 1.11.0 or newer: Pi 1.11 changed the editor layout that the rich input field draws into, so 0.0.27 fell back to plain source there.

### Fixed

- **Markdown and LaTeX render in the input field again.** On Pi 1.11 the field showed only source and Pi reported "Rich input is unavailable".
- Diagrams, answer images and text formulas that wait for the end of an answer now appear when it ends. They stayed as source or a label until something else repainted the message.
- Copying from an answer that had streamed in Pi's fullscreen mode gives clean code, tables and LaTeX. The frames and borders came along, because Pi keeps finished blocks between updates and their copy marks were lost.
- One formula that did not fit its line turned every inline formula of that answer into text. Now only its own paragraph, cell or heading does.
- Prose in lists wraps at words instead of being cut in the middle of one.
- Links open what Pi opens: a line suffix (`src/main.ts:12`) or percent-encoding no longer breaks the link, and a link to a file that does not exist is text that shows its target instead of a click that does nothing.
- On terminals with images but without Kitty placeholders, a finished display formula no longer turns into a stray character while the answer goes on.

### Added

- **Paths in `code` open their file.** `src/main.ts:12` in backticks opens the file when it exists, in answers and prompts. It looks like any other code, and programs are never linked. `render.fileLinks` turns it off.
- **Images picked with `@` become chips.** Pi 1.11 inserts the plain path of a file chosen from the `@` list; for an image it now becomes `[Image #N]`, so the model sees the picture and gets its path. Undo brings the plain path back, and `attachments.mentions` turns it off.
- A click on a sent chip or image caption opens its file.
- Formulas inside table cells are images where they fit.
- Pi's **Show link URLs** setting also applies to HTML links.

### Changed

- **As light as Pi itself.** An unchanged message costs a few comparisons per frame, and a streamed token draws only the block it changes. With 3,000 messages and tool rows, a frame took 1.9 ms and now takes 0.3 ms (Pi alone: 0.2 ms).
- In the input field a key draws only the block it changes, formulas keep their pixels instead of being sent to the terminal again with every key, and the draft stays rendered while the `@` list is open. The field shows up to 32 formula images instead of 8, and blocks that hold a chip render too.
- Prompts over 16,384 characters cost what they cost without the plugin.

### Removed

- What only Rich Markdown (before 0.0.19) needed: its settings, folders, demo entries, installer copies and the `RICH_MARKDOWN_BROWSER` variable. Its npm packages no longer exist.
- The CJK bold repair for Pi older than 1.4. `render.cjkBold` still bolds labels such as `**结论： **Passed`.

## 0.0.27 — 2026-12-18

### Fixed

- Only the matching user message releases submitted attachments. Equal-length images with a shared header keep distinct previews, and compression stops showing as pending when it finishes.
- Relative attachments must resolve inside the working directory. Paste an absolute path to attach an outside file. Live previews survive cleanup, and updates stop the renderer before reloading.

## 0.0.26 — 2026-12-17

### Changed

- **Release notes after every update.** Pi shows Pi Rich Content's release notes at the first start after an update, like its own "What's New". Updates pin a version (`npm:…@<version>`), and Pi took every newly pinned version for a new install and recorded it without showing anything. `/rich update` now moves Pi's record to the new source and lists what changed since the installed release before it asks; an update made with `pi install npm:…@<version>` shows the notes it skipped once, at the next start in a new session.

## 0.0.25 — 2026-12-17

### Changed

- `/rich uninstall` stops the visual browser and math workers first, then unregisters the package and stops when Pi could not record that, and removes only this user's temporary directories that no running Pi uses.

### Security

- HTML character references in answers can no longer produce terminal escape sequences (an OSC 52 clipboard write, for one), and HTML links are checked like Markdown links.
- Footnote labels can no longer inject markup into `/rich preview` or get around the remote-image prompt.
- Only trailing reference lines that name an existing local absolute path become chips (the lines this extension appends have that form); any other `[PDF #1: …]` line stays visible text, and `o` in the viewer opens only existing local files (on Windows through `rundll32`, not `cmd`).

### Fixed

- A user message with a non-PNG image no longer makes Pi repaint forever on terminals with Kitty graphics.
- Attachments go once their draft is sent, so a later `[Image #1]` never uploads an old file, and text from extensions or RPC clients never attaches draft files.
- File paths pasted into other editors (extension dialogs, `/rich source`) stay paths instead of becoming chips.
- A failing update check can no longer crash Pi; it reads npm 12's answer, uses Pi's `npmCommand` setting and runs at most once a day, also when it fails.
- A pasted `file://` URL whose decoded path holds a line break or control character is not taken as an attachment, so it cannot add lines to the prompt.
- A `config.json` that did not load (a newer schema, a syntax error) is never replaced by `/rich set` or `/rich reset`.
- `/rich update` uses Pi's `npmCommand` setting.
- A chip deleted before sending takes its file with it, and a send that waits in Pi's queue no longer clears the attachments of the draft written meanwhile.
- A reference line becomes a chip only when its path exists, and `o` opens only an existing regular file that is not a program.
- 33 or more converted images on a Kitty-graphics terminal no longer start an endless repaint.
- `/rich uninstall` stops the workers before npm removes the package's files, and changes nothing when they cannot be stopped; it also removes the widgets when no reload follows.
- `/rich uninstall` waits until Pi is idle, and changes nothing when `settings.json` is read-only (before, npm had already removed the package when the settings write failed).
- Prompts queued while Pi compacts each send their own images: a new draft no longer takes over the chip number of a queued prompt, and sending one prompt no longer drops the next one's attachments.
- `o` in the viewer reveals folders (on macOS without launching app bundles), opens symlinked documents and documents on exFAT or SMB mounts, and says when it refuses a path.
- Converted transcript images stay under 128 MB, and `/rich repaint` converts again the ones shown as text past that bound.
- A prompt without chips queued during compaction ahead of one with images no longer drops the later prompt's images.
- A sent message's file chip shows the folder the file is in, and image captions carry the chip numbers the message uses.
- One paste makes at most 16 chips in all; a relative path that is a symlink out of the project stays text and its file is not read.
- A queued prompt sent again from the editor keeps one reference line per file.
- `/rich uninstall` removes the temporary folders of a Pi that has exited at once, not only after an hour; `/rich copy` and `/rich update` no longer end in an error when the session changed meanwhile; the visual viewer opens again after its browser cleanup could not be verified.

## 0.0.24 — 2026-12-13

### Fixed

- The private browser that draws Mermaid diagrams denies every browser permission (clipboard, camera, microphone, location, notifications, sensors and the rest) to every page it could open. The earlier setting, made through an API Puppeteer has deprecated, applied only to an address no page uses, so a page on a real origin in that browser would have been granted clipboard writing, sensors and wake lock. The diagram page itself has no origin, so it was already refused most of them.
- Copying a table in Pi's fullscreen mode gives its rows as tab-separated cells, so it pastes into a spreadsheet. The copy used to carry the table's borders and rules (`╭─┬─╮`, `│`), and a wrapped cell came out split across several lines.

## 0.0.23 — 2026-12-12

### Changed

- On Pi 1.4.0 and later, whose own parser already bolds CJK text, Pi Rich Content leaves that to Pi and only bolds labels such as `**说明： **正文`, where a space follows the colon. Rich rendering now bolds exactly what Pi bolds. Earlier Pi releases keep the full recovery.
- The master switch is now the setting `general.enabled`, so every setting follows the `<group>.<name>` scheme. An existing `enabled` choice moves on the first start, and `/rich set enabled …` still works.
- Previews and exports are titled "Pi Rich Content" instead of the old "Rich Markdown", remote images in a preview are fetched as `Pi-Rich-Content/<version>`, and a browser chosen through the environment is read from `PI_RICH_CONTENT_BROWSER` (`RICH_MARKDOWN_BROWSER` still works).
- If Pi Rich Content installed Ghostty, `/rich uninstall` now asks about removing Ghostty before showing a single confirmation with all the steps.

### Fixed

- **Long sessions stay fast.** Every repaint measured every row of every answer again, so a session of 1,000 answers spent about 12.5 ms per frame on answers that had not changed (Pi itself needs 0.02 ms). Unchanged answers now return their rows as they are: about 0.2 ms for the same session.
- **A finished formula, thumbnail or diagram repaints only the answers waiting for it.** Each one used to make the whole transcript render again (about 120 ms in a session of 1,000 answers).
- `/rich preview` and `/rich export` bold CJK text the way the terminal does. They used plain CommonMark, so `**“引用”**正文` and `**加粗：**说明` kept their asterisks and `**注意：**请先**备份**数据` nested one bold span inside another. Previews now use the same CJK-friendly emphasis rules as Pi (`marked-cjk-friendly` 0.1.2).
- Character references in answers show as their characters: `Tom &amp; Jerry`, `5 &gt; 3`, `&mdash;` and `&#124;` in a table cell no longer appear literally. Code spans and code blocks keep them as written, and a reference to a control character shows as `�` instead of reaching the terminal.
- `/rich copy` offers display formulas written as `\[…\]` and `math` fences, and no longer mistakes `$$` lines inside a code block for a formula, which shifted the numbers of the items after it. Items are numbered in the order they appear in the answer.
- Copying in Pi's fullscreen mode copies what you selected, not the frame around it. Formula images used to paste as runs of invisible placeholder characters, code lines that wrapped came out split mid-word with the panel's indentation, and the selection carried the panel rules and quote bars. Now formulas copy as `$…$` or `$$…$$`, a wrapped code line copies whole and exactly as written, and rules and quote bars are left out.
- Formula images come back after the terminal changes. A formula whose image had left the cache stayed as text until `/reload`, and after enough resizes no new formula got an image at all. Resizing the terminal, changing its cell size or switching the theme now lets every formula be typeset again.
- A settings refresh that finished after `/reload`, `/new` or `/resume` no longer fails with "Cannot read properties of undefined (reading 'getShowImages')".
- Sending waits at most 15 seconds for an image that is still being compressed, then sends the pasted bytes; a compression that never finished used to block the send. Captions of sent images keep their file names and sizes when another extension rewrites the prompt text, for example after a translation, and the draft is only cleared once Pi actually starts the message.

## 0.0.22 — 2026-12-11

Slashes Pi startup latency and idle memory usage with lazy TUI/command loading, explicit MathJax TeX imports, on-demand math worker startup, and smarter settings refresh.

### Changed

- Load TUI renderer modules lazily on interactive `session_start` and defer `/rich` command/UI modules until invoked, dramatically reducing cold startup latency (especially in non-TUI/RPC/subagent runs).
- Import only the 13 configured MathJax TeX packages in `src/math-worker.mjs` instead of `AllPackages.js`, and start the math worker on first formula render rather than prewarming on every TUI startup.
- Skip redundant full-TUI repaints in `#refreshSettings()` when Pi's image and Mermaid settings have not changed.
- Standardized Pi package catalog metadata (`homepage`, `bugs`, `keywords`, and `pi.image` gallery preview URL in `package.json`) and added package badges to both READMEs.

## 0.0.21 — 2026-12-08

### Fixed

- `/rich preview` and `/rich export` failed with "Preview could not be generated" when an answer opened with display math (`$$…$$` or `\[…\]`) and also had footnotes. The footnote extension now reads the first block, as it requires.

### Changed

- Thumbnails render 12% faster. Formula rendering and answer redraws perform as before; typing assistance takes an extra 0.6 µs per key.

### Upgrading from 0.0.20

- Run `pi update npm:@orbit-labs-ai/pi-rich-content` or `/rich update`, then `/reload`.

## 0.0.20 — 2026-12-07

A documentation fix.

### Fixed

- Fixed the link to the architecture notes in the guide.

## 0.0.19 — 2026-12-07

Rich Markdown is now **Pi Rich Content**: the plugin covers what you read and what you send, so it is named for content rather than Markdown.

### Added

- Typed attachment chips. Pasted, dropped or Ctrl+V files of any type become `[Image #N]`, `[PDF #N]`, `[Word #N]`, `[Sheet #N]`, `[Slides #N]`, `[Archive #N]`, `[Audio #N]`, `[Video #N]`, `[Folder #N]` or `[File #N]` chips instead of paths. Files other than images are sent as references to their local paths, which the transcript hides behind their chips; `attachments.files` turns this off.
- Image compression before sending, through Pi's own image pipeline: `attachments.compress` chooses `balanced` (default, 2000 px and 1.5 MB), `high` (2576 px and 4.5 MB), `small` (1568 px and 600 KB) or `off`. Results are cached by content, GIFs stay untouched, and sending waits for a compression still in progress.
- HTML in answers (`render.html`): inline tags are styled in place, block HTML is drawn like Markdown, and `<sup>`/`<sub>` use Unicode superscripts and subscripts where possible. Scripts and styles never run.
- `/rich copy [all|last|<n>]` copies the last answer, a code block, a table or a display formula to the clipboard without frames or terminal colors.
- `render.frames`: code and text panels are open by default (no side borders), so selecting them in the terminal copies only their content; `boxed` keeps full boxes.
- The attachment viewer opens the selected attachment in its default app with `o` (macOS, Linux and Windows).
- `/rich help`.

### Changed

- The npm package is `@orbit-labs-ai/pi-rich-content`, the command is `/rich` and data lives in `~/.pi/agent/pi-rich-content/`. The first start moves `~/.pi/agent/rich-markdown/` there, and sessions keep rendering their old demo entries.
- Settings use schema 3 with one naming scheme: `paste.*` became `attachments.*` (`paste.attach` is now `attachments.sendImages`) and `render.cjkLabels` became `render.cjkBold`. Existing files convert on start.
- Shortcuts follow the platform. macOS defaults to ⌃⇧V (viewer), ⌃⇧I (approve images) and ⌃⇧A (attachments), because Option types characters in macOS terminals; Linux and Windows keep Ctrl+Alt+V, Ctrl+Alt+I and Ctrl+Alt+P. Every hint is shown in the platform's notation. Shortcuts you set yourself are kept.
- CJK bold follows the CJK-friendly emphasis amendment: `**…**` pairs that CommonMark rejects next to CJK letters or full-width punctuation, such as `**“引用”**正文`, render as bold, while code, URLs and escapes stay literal.
- Completion of `/rich` no longer offers the word already typed, so Enter runs a complete command.

### Upgrading from 0.0.18

- Run `pi install npm:@orbit-labs-ai/pi-rich-content` and `pi remove npm:@orbit-labs-ai/pi-rich-markdown`, then `/reload`. Settings and the version record move automatically. `@orbit-labs-ai/pi-rich-markdown` receives no further releases.

## 0.0.18 — 2026-12-07

### Added

- A start-up warning when settings still register the earlier unscoped package, which would load a second copy; the warning names the `pi remove` command.

### Fixed

- To upgrade an existing installation, run `pi update npm:@orbit-labs-ai/pi-rich-content`, then `/reload`.

## 0.0.17 — 2026-12-07

### Added

- Image paste is built in. Pasted, dropped and Ctrl+V image files become `[Image #N]` chips that delete as one unit, and sending attaches their bytes (or their local paths for models without image input). Thumbnails appear above the editor and below sent messages, including resumed sessions; Ctrl+Alt+P opens a full-size viewer and `/rich-markdown attachments [clear]` manages them. This replaces the standalone image-paste extension.
- One settings model for every feature: `/rich-markdown settings` opens Pi's settings list, `set <key> <value>` changes a value and `reset <key>|all` restores defaults. New switches cover Mermaid mode, answer images, layout, CJK label repair, Kitty placeholders, the browser path, image paste and all three shortcuts. The command completes subcommands, keys and values.
- `/rich-markdown update` upgrades in place through Pi's package manager and reloads; `update.check` optionally looks for a new release once a day.
- `/rich-markdown uninstall` removes the package registration, settings, the version record, files left by older releases and leftover temp directories, and offers to remove the Ghostty that `setup install` installed.

### Changed

- The npm package is `@orbit-labs-ai/pi-rich-markdown`; `/rich-markdown update` moves registrations from the old name.
- Settings live in `~/.pi/agent/rich-markdown/config.json` and only changed values are stored. `rich-markdown.json` from earlier releases is converted on the first start: `draft` became `input.dock`, `math unicode` became `render.math text`.
- `/rich-markdown math`, `input`, `assist`, `draft`, `prompt` and `images on|off` are replaced by `set`; use Pi's /settings for Show images. `clear-images` is now `repaint`.
- Invalid setting values fall back to their defaults with a warning instead of turning the renderer off.
- The README and `docs/architecture.md` describe the current features, settings and architecture.

### Fixed

- The lockfile takes DOMPurify 3.5.1 for Mermaid, which fixes GHSA-qm7q-q8h9-jg8q and GHSA-hrxw-jjj6-2g2j.

### Removed

- The guided installer (`install.sh`, `npm run setup`). The next start deletes its copies under `~/.pi/agent/local/rich-markdown-*` and its settings backups unless a copy is still registered.

### Upgrading from 0.0.16

- Run `pi install npm:@orbit-labs-ai/pi-rich-content`, then `/reload`. Settings migrate automatically.
- Delete `~/.pi/agent/extensions/image-paste.ts` and `~/.pi/agent/local/image-paste/` if you used the standalone extension; while it is present the built-in paste stays off, so images are not attached twice.

## 0.0.16 — 2026-12-03

- The formula and thumbnail caches share one worker queue (`src/worker-queue.ts`); output is unchanged.

## 0.0.15 — 2026-12-02

- `npm run link-host-types` links the Pi SDK and TUI into `node_modules/` for editors and language servers.
- `ws` 8.23.1 for the headless-browser driver fixes GHSA-37g9-w4hg-h9qr.

## 0.0.14 — 2026-12-02

- Static-analysis cleanup across every module, worker and script, without output changes.

## 0.0.13 — 2026-12-02

- Direct Rex sessions use Kitty Unicode placeholders for math, Mermaid and images, and `/rich-markdown setup` recognizes Rex.
- Rich input leaves blocks with `[Image #N]` markers as source.

## 0.0.12 — 2026-11-27

- Repaints reuse Pi's cached rows.

## 0.0.11 — 2026-11-06

- Pi 1.5.0 and later are accepted; compatibility comes from runtime API and hook-ownership checks instead of a version list.

## 0.0.10 — 2026-10-29

- The license names Orbit Labs as the copyright holder.

## 0.0.9 — 2026-10-28

- First public npm package with an exact file list and a package-local MIT license.
- Math, thumbnail and visual workers load from `node_modules`.

## 0.0.8 — 2026-10-23

- Pi 1.4.0 support for rendering, rich input and typing assistance.

## 0.0.7 — 2026-10-19

- Full Mermaid 12.2.0 rendering through an installed Chrome or Chromium, fitted local images, `/rich-markdown view` and the Ctrl+Alt+V zoom viewer.
- Live Markdown and LaTeX inside the input field, typing assistance (lists, paired delimiters, LaTeX completion) and the optional draft dock with Ctrl+Alt+I approval of outside images.

## 0.0.6 — 2026-10-18

- Status overlay with diagnostics; `/rich-markdown setup install` installs Ghostty through Homebrew after confirmation.

## 0.0.5 — 2026-10-18

- Inline and display LaTeX as Kitty placeholder images on Ghostty and Kitty, also while streaming.
- LaTeX prompt guideline and the `setup` and `source` commands.

## 0.0.4 — 2026-10-17

- Added structured text math, colored cards, Markdown layouts, terminal Mermaid, local thumbnails, CJK label repair and HTML previews.

## 0.0.3 — pre-release

- Full-row colored backgrounds, terminal Mermaid and local raster thumbnails.

## 0.0.2 — pre-release

- Richer Markdown layouts and private browser previews.

## 0.0.1 — pre-release

- Added terminal rendering and MathJax formulas.
