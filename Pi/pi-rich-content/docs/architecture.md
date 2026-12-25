# Changing Pi Rich Content

## Where a change belongs

In the source tree, `architecture.json` defines the import order. A module can depend on lower layers;
a dependency on a peer needs a `uses` entry. Pass a callback down when a lower layer must report an event up.

- **Entry and session.** [The extension](../src/extension.ts) registers Pi events, commands and shortcuts.
  Only a TUI session starts [RichSession](../src/app/session.ts). It connects the features, loads the viewer
  on demand and registers cleanup as it acquires resources. Shutdown cancels the scope before releasing them.
- **Commands.** The command hub delegates actions to the session. Answer commands work on the last
  completed answer; setup owns terminal checks and the lifetime of an approved installation.
- **Input and attachments.** The input field reads a draft, shows it as rows and turns keys into edits; the text
  stays in Pi’s editor. Attachments own the bindings between chips and files or bytes. Neither the rows nor
  their colors are the source of a prompt.
- **Replies.** [The replies of a session](../src/replies/replies.ts) answer to a passage at the prompt or in a side
  conversation. What a quote is, its size and its text for the model exist once, in [quote.ts](../src/replies/quote.ts).
  At the prompt a reply is one more kind of attachment.
- **Viewer and artifacts.** [Placement](../src/pane/place.ts) chooses where to show an item.
  [SessionViewer](../src/viewer/session-viewer.ts) keeps the gallery and outbox in Pi.
  [TerminalDisplay](../src/viewer/terminal-display.ts) runs either on Pi’s screen or in the separate
  [pane program](../src/pane/program.ts). The stages handle each item’s pixels and input in that process.
  The artifact tool owns the model-facing arguments, saved HTML and result, not the viewer.
- **Browser and documents.** The browser owns Chrome, page lifetimes and actions that leave a page.
  Documents supply the HTML, readers and assets. Add a format here, not in the click handler.
- **Rendering.** Markdown lays out tokens and records what each row represents. Pictures schedule work,
  cache results and choose how to paint them using capabilities supplied by the session.
- **Pi and the terminal.** Host adapters check and wrap private Pi methods. The terminal layer owns
  graphics commands, image IDs and the writer shared by the renderers.
- **Files, messages and settings.** [File types](../src/files/types.ts) select the chip kind and reader.
  Message helpers decode Pi content and references. [Settings](../src/settings.ts) declare defaults,
  parsing and presentation once; the linked Pi kit supplies storage, commands and package maintenance.

## Adding a document format

Add one entry to `TABLE` in [file types](../src/files/types.ts): extensions, chip kind, reader, the view it uses,
and a whole-file limit or a range reader. For a shared view, set `syntax` once in the row, not from the name
in the view. `source` enables an explicit source view and a fallback to text on parse failure. The separate
`system` field controls whether the platform may open that type. A new row grants no such permission by default.

A [preparation step](../src/documents/prepare.ts) passes data to the browser as inert JSON. The page cannot
choose a path or submit SQL. The [parser process](../src/documents/parse-worker.mjs) runs only for SQLite,
Parquet, YAML, TOML and source coloring. It has a six-second deadline, a 96 MB old-space limit and a bounded
output pipe. A process rather than a thread contains fatal allocation errors. These limits do not cover all
native allocations; [Parquet](../src/documents/parquet.mjs) bounds slices, page counts and expansion before
decoding. [SQLite](../src/documents/sqlite.mjs) uses a read-only immutable snapshot without trusting its schema.

Reuse a view when possible. A new one exports `openView(stage, options)` and has one literal lazy import in
[the reader](../src/documents/page/reader.mjs). [Rows](../src/documents/page/rows.mjs) keeps numbered lists
and tables to a window of visible rows but copies from the model using row and character offsets. [Article](../src/documents/page/article.mjs) handles sections,
outlines and text search. Pass untrusted markup through [the allowlist](../src/documents/page/markup.mjs);
never adopt document nodes or load their URLs. Use [generated fixtures](../test/support/formats.mjs) in
[the Chrome tests](../test/integration/documents-formats.test.mjs), including damaged and oversized inputs.

## Paths through the code

### A formula or diagram in an answer

1. Pi calls the Markdown transformer. [The adapter](../src/markdown/adapter.ts) records the message type
   and streaming state for this render and returns the source unchanged.
2. Inline and block renderers identify complete expressions and fences. On a cache miss the row shows
   text or a pending preview. When streaming ends, the adapter revisits blocks Pi might otherwise reuse.
3. [WorkerQueue](../src/pictures/worker-queue.ts) admits a request before any file read. KaTeX builds
   the boxes of a formula and [the layout](../src/pictures/formula-layout.mjs) turns them into outlines.
   The diagram worker lays out Mermaid in its own offline Chrome, separate from pages. Visible jobs go first
   on their own; off-screen backfill runs from the latest answer up in small batches, giving the oldest waiter
   a turn after three batches from elsewhere so nothing starves. Backfill coalesces repaints for 250 ms unless
   an unpainted picture scrolls into view or reaches half the cache.
4. [Repaints](../src/markdown/repaints.ts) schedules a repaint. An answer on screen or streaming is laid out
   again with each picture; any other waits until all its pictures arrive or 64 are ready, since many answers
   in a long chat wait for the same formulas. Readiness checks use [ByteCache.peek](../src/files/byte-cache.mjs)
   so looking never counts as delivery if an unread picture is later evicted. While Pi lays out the text around a formula, each
   row of its picture is [one character](../src/terminal/kitty-wire.ts) as wide as the picture, which no
   line break or column can cut. Finished rows get its cells, and the terminal uploads the pixels.
   For selection, Pi supplies the row positions; [copy roles](../src/markdown/selection.ts) recover the
   code, table cells or LaTeX from that render, not by matching the visible text.

### Typing and suggestions

1. Pi’s editor owns the text, cursor, paste registry and undo stack, and decides which key means what.
   [The hooks](../src/input/editor.ts) replace what it draws and what a new line, Tab, Backspace or a
   character does. Each of them does the work or calls Pi’s own method, once. After an error they only call Pi; they
   leave the class at the end of the session, because the hooks of others may hang above them by then.
2. [Document](../src/input/document.ts) says what the text means: its [blocks](../src/input/block.ts), the
   quotes and items each line is in, and the [constructs](../src/input/inline.ts) of a paragraph, all with
   their places. A block that did not change is the same object as before, and keeps what was worked out for it.
3. [BlockRows](../src/input/rows.ts) breaks a block into rows. Where a row lies follows from the text and the
   width, never from the cursor, so marks cannot move a line. The cursor decides which marks the
   [pieces](../src/input/pieces.ts) of a row show; they also map the screen to the text and back.
4. [An edit](../src/input/edits.ts) is a function from a document and a cursor to a new draft, and one step of
   Pi’s undo. What nobody typed, such as the marker of the next line or [closing signs](../src/input/closers.ts),
   is [an offer](../src/input/offer.ts): drawn at the cursor and no text until a key takes it, so what Pi’s editor
   holds is what is sent. [One offer](../src/input/keys.ts) exists at a time. It belongs to one place in one text of
   one draft, and any other edit ends it. The keys take only what the field shows.

### An attachment, from paste to working copy

1. [EditorChips](../src/attachments/prompt-editor.ts) asks the store to recognize a paste or image mention.
   It inserts a label such as `[PDF #1]`. The store keeps pasted image bytes and references other files by path.
2. [Attachments](../src/attachments/attachments.ts) transforms interactive input into text references and,
   when enabled and supported, image blocks. A queued batch stays bound until its own message starts.
   Recall reconstructs those bindings from the selected message, even when another prompt has the same text.
3. A [chip group](../src/attachments/chip-links.ts) identifies the occurrence in the draft or a sent message.
   The [numbering sequence](../src/messages/chips.ts) reserves numbers for real attachments, not quoted
   mentions. It replays the active branch to disambiguate older labels without rewriting stored prompts.
   A click opens that label in the session gallery, with unsent attachments at the end. Repeated paths
   and identical images keep distinct positions. Command-click (Ctrl-click outside macOS)
   requests the system app. Viewing does not create a working copy.
4. On Pi’s `edit` or `write` event, [WorkingCopies](../src/attachments/working-copies.ts) checks references
   on the current branch. For an attached document or outside-project file it blocks the original write
   and gives the model a reusable path under `artifacts/<session>/copies/<original-id>/`.
   Project text and source files stay editable in place. This hook does not intercept shell or converter I/O.

### A passage, from selection to the model and back

A reply quotes the same text as Copy. Its location is a way back to the passage, never a way to recreate the quotation.

1. [Selections](../src/host/selections.ts) takes the copy when Pi releases the mouse. It uses the same extractor if
   automatic copying is off. If the selection would copy as other text, the bar goes away.
   [ChatPassages](../src/replies/chat-passages.ts) names the answer and records its time, text, block and offsets for the
   way back. A click checks the letters of the entire candidate. No answer is rendered a second time. Without a selection (including outside fullscreen mode), the [picker](../src/replies/pick.ts) offers the
   clipboard and the completed blocks of the last answer.
2. [Passages](../src/documents/page/passages.js) supplies Copy and Reply in the browser: one function turns what is
   visible between two places into text, for web pages, articles, PDF, Word and slides alike. Readers provide their own
   selection for logical rows or cells. A patch keeps its side and a table remembers row identities. For the chat and
   for pages, [among](../src/documents/page/among.mjs) says which of several equal passages is meant. [The comment field](../src/documents/page/replies.js) sends one snapshot to
   [PageReplies](../src/browser/page-replies.ts); subsequent edits send only the comment. It keeps the draft across
   refreshes and checks its byte budget before submitting. Pages with their own scripts use an isolated world.
3. [PageQuotes](../src/replies/page-quotes.ts) supplies the path and title. The shared [quote formatter](../src/replies/quote.ts)
   keeps whitespace and marks omissions above 6,000 graphemes. The chip and comment remain editable until sent.
   [Local metadata](../src/replies/replied.ts) records the typed prompt and its passages on the current branch.
4. [Asides](../src/replies/asides.ts) forks the current leaf. Only a completed turn can return to the originating
   session. A [mailbox](../src/replies/mailbox.ts) keeps one queue per destination, in insertion order. The kit’s
   exclusive file edit claims the queue before delivery, recovers abandoned claims and discards malformed
   entries with a notice. A busy prompt leaves the queue untouched. The editor, not the provider, is the point of acceptance.

### A photo, from click to original pixels

A local file travels to the pane by path and file stamp ([Photo](../src/pictures/photo.ts)). For a paste
larger than 512 KiB of base64 (up to 64 MB / 50 MP), [Connection](../src/pane/connection.ts) keeps one
private snapshot file across reloads. A small PNG (at most 2 MB and 4 MP) bypasses decoding; every other
photo decodes in an isolated [photo-worker.mjs](../src/pictures/photo-worker.mjs) child process that receives
only checked bytes over stdin—never a path—validates bitstream bounds and Exif orientation in
[raster.mjs](../src/pictures/raster.mjs) (using Photon for WebP and resvg for rendering) and returns only a
fitted PNG preview or a requested upright crop. [TerminalPicture](../src/viewer/terminal-picture.ts) holds
the fitted preview in the terminal during zoom and pan gestures, then replaces its placement with the sharp
original crop 80 ms after movement stops. Hiding, switching items or closing disposes the decoder and deletes
both terminal placements. [PngCache](../src/attachments/png-cache.ts) gives attachment thumbnails
the pixel budget of a 768×768 square, up to 1024 pixels on the long side. Small PNGs that fit pass
through unchanged. Multi-part uploads begin after Pi finishes clearing the old placement.

### A document or artifact, from click to Chrome and back

1. [SessionViewer](../src/viewer/session-viewer.ts) receives a clicked file or the artifact tool’s result.
   The tool marks HTML it writes to the session folder as generated. Files passed by path, clicked links and
   attachments have no such permission. Older results without this marker open offline.
2. [The launcher](../src/pane/launch.ts) uses the shared Rex side strip, or a supported split command.
   Pi hands the selected item to that process. In fullscreen Pi with Kitty placeholders, the fallback is
   the in-process dock; without this, [a private Chrome window](../src/pane/window.ts) shows the page
   itself. The first Rex split checks its own anchor; the strip reads the layout only when there are
   other panes to join. Only a live tool-call event can warm a viewer before the HTML is complete.
   While it is being written, the headless browser prepares a blank target for the first file. Rendering
   a transcript never does. A refused split lets the session retry the action on a new display, not
   permanently replace the terminal preference.
3. The viewer chooses a stage and a private Chrome process. Generated pages and local files use separate
   processes because Chrome applies its proxy and DNS rules to every window in a process.
   [PageServer](../src/browser/page-server.ts) answers intercepted requests with the document, reader assets
   or permitted resources. The reader can request ranges of the original PDF.
4. [FilePage](../src/browser/page.ts) streams frames to the stage. The stage maps terminal cells and keys
   back to page input. The tool receives problems and a screenshot or text. Hiding stops the stream immediately.
   [PageActivity](../src/browser/page-activity.ts) keeps the page running through pending loads and reports,
   then saves storage before freezing a hidden window. Reopening the same page preserves its state. During input
   [Screencast](../src/browser/screencast.ts) acknowledges frames at once. A local terminal that accepts the
   [file probe](../src/terminal/kitty-file.ts) reads one private PNG. Until it confirms a read, only the latest
   replacement waits; a refusal or missing reply returns to inline transfers.
5. A qualifying gesture can send a message, save a download or open an address. `Outbox` holds a message
   while Pi cannot accept it. `Downloads` chooses an unused filename. An address the page invents may
   require confirmation in the viewer before the system browser opens it.

### The chat and the pane

[The socket protocol](../src/pane/protocol.ts) uses newline-delimited UTF-8 JSON. Each frame carries
`v: 1` and a checked `type`. [Connection](../src/pane/connection.ts) accepts one peer through a Unix
socket in a private temporary directory. On `ready` the listener is closed and the directory removed.
Pi sends `configure`, then `warm`, `show` or `present`. Only the selected item and its position travel;
`select` asks Pi for another item. `marks` lists the passages that wait at the prompt.
A `report` matches a `present` by ID. Screenshots of the page for
the model travel this way, never the stream of terminal frames or the user’s pointer events.

[ChatLink](../src/viewer/chat-link.ts) carries a page’s `send`, a selection’s `quote`, notices and the viewer’s
shortcut: what that key does is decided once, in SessionViewer, wherever it is pressed.
A browser window accepts gestures from a binding in an isolated world, not ordinary page JavaScript.
Pi keeps the outbox and decides when to deliver messages. The viewer exits on `quit`, terminal hangup
or socket loss. Pi retires a process that stops answering `ping`. During `/reload` a bounded
[handoff](../src/pane/reload.ts) keeps the live connection for the same session (expiring after 15 seconds)
and replaces the callbacks, keeping any waiting artifact or dismissed state. It queues up to 32 actions or 512 KiB until the new listener attaches. `Esc` first lets a document dismiss open controls or a reply box; otherwise it asks the launcher to focus the chat in a pane (leaving the pane and Chrome running), releases focus in a side-by-side dock, or closes a full-screen dock while keeping its page for ten minutes.

The viewer keeps its stage while away and closes after ten minutes unless shown again. Hiding unmounts
the dock and stops file watching and page frames. A connection is one viewer from the wish to open it until
its end, and opening is the first of its moves: what is sent or pressed before the pane is there waits its turn,
also across reload, and of several presses the last one counts. A move the terminal refuses leaves the viewer
where it is, and the next press tries again. The launcher remembers the side, the share of the space and the
keyboard the user left the pane with. Whether there is still room beside the chat depends on its width, which Rex
tells it some time after a move: within a second of one, the window counts as it was. Rex keeps what a detached
pane draws, so there the viewer hears of `visibility` while nobody sees it: after it was detached and before it
returns. tmux drops the pictures of a hidden pane, so there it hears of it after both moves.

A page that does not answer for five seconds when it should go to sleep is stuck in a script. Only the end of its
window stops that, so it is closed and opens anew on return. Quitting waits one second for a page to save its storage.
In the dock, losing its place (Esc over the whole screen, a narrow window, regular mode) ends the view but not the page.
A `closed` message prevents automatic reopening;
unexpected disconnects are reported and remain eligible for automatic opening. A report-only process
ends after inspection. Opening that page during inspection redirects the check to the visible viewer.

## What must not break

Test paths below start at `test/` in the source tree. Run an area with `npm test -- streaming`.

| Contract | Regression test |
| --- | --- |
| Failed startup and late shutdown cannot leave hooks or open a preview. | `integration/session-hooks.test.mjs` |
| Streaming and one-shot answers agree; copying the last block preserves its contents. | `integration/streaming.test.mjs` |
| Every visible image has pixels, including after a resize or writer change. | `integration/kitty-lifecycle.test.mjs` |
| The terminal sets every command of the installed KaTeX, with the ink where a browser puts it. | `integration/math-commands.test.mjs` |
| A formula looks the same whatever its worker drew before, with text in any script. | `integration/formula-text.test.mjs` |
| A picture of a formula stays in one piece at every width, wherever it stands. | `integration/formula-layout.test.mjs` |
| Every equation has its own number, also among equal ones and while an answer streams. | `integration/kitty-math.test.mjs` |
| No row moves when marks show, and every place on the screen finds its place in the text. | `integration/editor-map.test.mjs` |
| What the field shows is what is sent, whatever one types, moves, pastes and undoes. | `integration/editor-sent.test.mjs` |
| A key lays out only the block it changes; what is typed key by key is what is sent. | `integration/editor.test.mjs` |
| Reload and undo cannot send an untyped closer. | `e2e/editor-roundtrip.test.mjs` |
| A queued prompt or undo restores its own attachments. | `integration/attachments-drafts.test.mjs` |
| Same-named originals get distinct copies; retries preserve edits. | `integration/attachments-working-copies.test.mjs` |
| A reply quotes the exact copy, separators included; resizing cannot change its meaning. | `integration/selected-quote.test.mjs` |
| A label leads to its own passage, not to one that says the same; a prompt with replies comes back as it was written. | `integration/selected-quote.test.mjs`, `integration/reply-chips.test.mjs` |
| A comment quotes the version of a file it was written about. | `integration/documents-replies.test.mjs` |
| An answer from a side conversation goes to the chat it was asked from, and is kept until it is there. | `integration/mailbox.test.mjs`, `e2e/asides.test.mjs` |
| A page can neither add a comment, read one nor send something because of one; a comment survives a new version of its file. | `integration/page-replies.test.mjs` |
| Every kind of document names the place of a passage, marks it and finds it again. | `integration/documents-replies.test.mjs` |
| A side conversation leaves the chat as it is, begins its request like it and knows nothing that is said later. | `integration/asides.test.mjs`, `e2e/asides.test.mjs` |
| Visible work progresses without starving older jobs; failed shutdown is reported. | `integration/visual-scheduling.test.mjs` |
| What a scroll brings into view is drawn next, and shown even if its pictures came unnoticed. | `integration/worker-batches.test.mjs` |
| The viewer survives reload without taking over Pi and exits when Pi vanishes. | `e2e/viewer-pane.test.mjs` |
| A hidden form keeps its entries even when other reports would evict it. | `integration/viewer-pages.test.mjs` |
| A pane returns to the side, size and keyboard the user left it with, however quick the presses. | `integration/viewer-launch.test.mjs` |
| A page stuck in a script can be hidden and closed, and does not go on unseen. | `integration/pages-lifecycle.test.mjs` |
| Two chats stay independent; a second, malformed or stalled peer cannot take over. | `integration/viewer-connection.test.mjs` |
| A browser window cannot send a message by scripting a click. | `integration/viewer-window.test.mjs` |
| A late restart cannot resume a hidden page. | `integration/pages-lifecycle.test.mjs` |
| A 1:1 photo crop shows the original pixels, and no stale picture follows a switch or hide. | `integration/photos.test.mjs` |
| Duplicate frames cost no terminal bytes, and a slow transfer never loses the newest picture. | `unit/screencast.test.mjs`, `integration/kitty-slot.test.mjs` |
| Page messages, external links and downloads need a user action. | `integration/pages.test.mjs` |
| The packed plugin uses the shipped Mermaid script. | `package/visual-mermaid.test.mjs` |
| The tarball and its runtime dependencies fit the install budget, and the packaged readers work without development files. | `package/package.test.mjs` |

## Limits and why they exist

- **Typing latency.** The lexer slows down faster than a text grows, so [inline.ts](../src/input/inline.ts) reads
  a paragraph in parts of `MAX_PART` characters. They end with a line, and marks do not pair across that end. A
  single line longer than `MAX_LINE` is data and stays as written. `node scripts/benchmark.mjs typing` times a
  key. `attachments.maxMB` limits the image bytes read on paste.
- **Rendering pressure.** Queue limits cover jobs and bytes, not just cache entries. New geometry replaces
  queued geometry for the same picture. Shutdown waits at most `SHUTDOWN_MS` for a worker to retire;
  an unverified stop must not start a replacement.
- **Formulas.** [The layout](../src/pictures/formula-layout.mjs) gives the classes of KaTeX's stylesheet their
  meaning, and uses functions KaTeX keeps to itself. Its version is pinned: read the changes to the stylesheet
  before you update it, and rely on the test that compares the ink with Chrome. Outlines come from resvg, which reads
  a font file again for each glyph and gives a syllable the width of its widest glyph; [the fonts](../src/pictures/formula-fonts.mjs)
  draw all missing glyphs at once and correct the widths. Equations with numbers are drawn anew in each render,
  since [their numbers](../src/markdown/equation-numbers.ts) depend on what stands before them.
- **Terminal space.** Only the Pi dock needs fullscreen mode and room for both chat and panel.
  A split requires a command that can open another pane with Kitty placeholder cells. The first split
  goes below Pi if there is not room for 56 chat and 40 viewer columns. In tmux, check
  passthrough before opening, and wrap just the graphics commands. Otherwise use the private window.
  [KittyTransport](../src/terminal/kitty.ts) budgets stored bytes and transmitted pixels separately.
- **Browser work.** Whole responses and ranges have separate byte limits so a large PDF need not fit in
  memory. [PageBrowser](../src/browser/pages.ts) evicts unused windows and stops idle Chrome.
  Only generated HTML uses `artifacts.libraries`. HTML and SVG can read non-hidden files in and below their folder.

## Packing and third-party notices

The checkout imports npm packages as installed. When packing, `orbit.vendor` copies browser assets, including the
Office parsers but not the alternative worker-mode canvas builds. For `orbit.bundle` the packer builds each dependency's
imported entry points together, so extensions share the engine they register with. Only the staged npm copy imports those
builds. The formula worker needs the TrueType fonts; exported HTML embeds WOFF2 instead. Platform binaries stay with npm.

After updating a browser build, run `node scripts/vendor-xlcalc.mjs` for a changed workbook worker, then
`node scripts/vendor-notices.mjs` from the plugin's source directory. The latter reads the upstream maps,
downloads the exact packages and license texts, and writes the notices under `vendor/`. Its `--check`
mode and the package tests check coverage offline. Set `RICH_TEST_NON_LOOPBACK=1` only to include a
non-loopback interface in the browser's UDP test.
