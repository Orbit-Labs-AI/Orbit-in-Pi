# Changing Pi Rich Content

## Where a change belongs

In the source tree, `architecture.json` defines the import order. A module can depend on lower layers;
a dependency on a peer needs a `uses` entry. Pass a callback down when a lower layer must report an event up.

- **Entry and session.** [The extension](../src/extension.ts) registers Pi events, commands and shortcuts.
  Only a TUI session starts [RichSession](../src/app/session.ts). It connects the features, loads the viewer
  on demand and registers cleanup as it acquires resources. Shutdown cancels the scope before releasing them.
- **Commands.** The command hub delegates actions to the session. Answer commands work on the last
  completed answer; setup owns terminal checks and the lifetime of an approved installation. Status uses the kit's
  bottom panel. Setup, removal and fetching remote pictures use its scrolling confirmation.
- **Input and attachments.** The input field reads a draft, shows it as rows and turns keys into edits; the text
  stays in Pi’s editor. Attachments own the bindings between chips and files or bytes. Neither the rows nor
  their colors are the source of a prompt.
- **Replies.** [The replies of a session](../src/replies/replies.ts) answer to a passage at the prompt or in a side
  conversation. A [reply](../src/replies/reply.ts) holds one or more passages and a comment. Its number refers
  to one attachment at the prompt. The [kit](../src/kit/prompt.ts) defines the chip labels and their text for the model.
- **Viewer and artifacts.** [Placement](../src/pane/place.ts) chooses where to show an item.
  [SessionViewer](../src/viewer/session-viewer.ts) keeps the gallery and outbox in Pi.
  RichSession finds the last artifact result on branch changes and updates the kit’s shared row when
  the tool presents a page. Only a click needs the gallery. The display’s current key distinguishes
  restoring that same page from opening it instead of a picture or draft.
  [TerminalDisplay](../src/viewer/terminal-display.ts) and its stages run in one [viewer process](../src/pane/program.ts)
  started by Pi. A terminal pane and the dock in Pi are screens for that process.
  The artifact tool owns the model-facing arguments, saved HTML and result, not the viewer.
- **Browser and documents.** The browser owns Chrome, page lifetimes and actions that leave a page.
  Documents supply the HTML, readers and assets. Add a format here, not in the click handler.
- **Rendering.** Markdown lays out tokens and records what each row represents. Pictures schedule work,
  cache results and choose how to paint them using capabilities supplied by the session. A change to
  `render.*` or the master switch invalidates the chat; shortcuts and artifact settings do not.
- **Pi and the terminal.** Host adapters check and wrap private Pi methods. [Surface](../src/host/surface.ts)
  knows the width left for the chat after the dock takes its share. It reads Pi’s own image and Mermaid
  settings through `pi.getSettings()` at startup, at prompt and agent starts, and when Pi invalidates
  its editor, including on return from a menu. The terminal layer owns graphics commands, image IDs and
  the writer shared by the renderers.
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

[The toolbar](../src/documents/page/toolbar.mjs) moves the same controls between the bar and its menu, so their
state and shortcuts do not change. The reader can place one view over another: Source over Preview, or Text over
Pages. Word, slides and PDF offer the size of their letters and a way to open the text. A manual choice overrides
the automatic switch on resize. A saved place includes the layer: a section of text is not a page of paper.
[The row stack](../src/documents/page/row-lines.mjs) maps logical rows to wrapped lines, so scrolling, finding,
selecting and going back use the same offsets. [The strip below the grid](../src/documents/page/whole-value.mjs)
shows the chosen value without covering the last row.

## Paths through the code

### A formula or diagram in an answer

1. [The hooks](../src/markdown/markdown-hooks.ts) take out of a text what a terminal would obey, before Pi and the
   transformers of extensions add their styles. What character references stand for goes the same way later.
   [The adapter](../src/markdown/adapter.ts) records the message type and streaming state for this render.
   While Rich Content draws diagrams, it splits the word in a Mermaid fence tag for the duration of the
   transformers and restores its spelling before lexing. Otherwise Pi’s earlier transformer parses the
   whole answer on every update.
2. Inline and block renderers identify complete expressions and fences. On a cache miss the row shows
   text or a pending preview. When streaming ends, the adapter revisits blocks Pi might otherwise reuse.
   [Block HTML](../src/markdown/html.ts) becomes Markdown, and Pi’s lexer finds the blocks in it. The component
   of the answer draws them like those of a quote, so their pictures, waits and copies are its own.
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
   code, table cells or LaTeX from that render, not by matching the visible text. Pi draws a tab as spaces and
   equal blocks once, so [the written code](../src/markdown/written-code.ts) is read from the source when somebody
   copies: the blocks stand there in the order of their rows.

The first Markdown component of a synchronous drawing checks the terminal geometry. Formulas and diagrams
share the first check of graphics support until the drawing ends; sending still checks that pictures are
enabled. [FormulaRenderer](../src/markdown/formula-renderer.ts) checks Pi’s handling of a wide picture
cell only on first use. [Backgrounds](../src/markdown/background.ts) keep rows Pi already painted to the
right width, repairing any color resets within them. Pi pads short rows but does not clip a child that
drew too much, so the width check still matters.

[Tables](../src/markdown/tables.ts) reserve space for numbers, words and formulas before distributing spare
columns. If the minimum widths do not fit, each record spans several rows. The drawing still assigns each
value its original row and column. Copying, quoting and marks therefore do not depend on the layout.

A new chat width starts a new generation. Pi can keep the colors of code when it rewraps a block,
but even a component that kept its own width must ask for its pictures again. [The terminal](../src/terminal/kitty.ts)
drops the unused placements after the frame. The input field reports what it keeps separately: a keystroke
can lay it out before the chat. A change of height alone affects only answers that asked for a picture or
diagram whose row budget changed, even if the picture is still on its way.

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
   A row break inside a label remembers its range, so [DraftView](../src/input/view.ts) need only
   segment the target row to place the cursor.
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
   Only the draft, recent prompt data and image associations outlive a reload. Each load uses its own recall methods.
3. A [chip group](../src/attachments/chip-links.ts) identifies the occurrence in the draft or a sent message.
   The [numbering sequence](../src/messages/chips.ts) reserves numbers for real attachments, not quoted
   mentions. It replays the active branch to disambiguate older labels without rewriting stored prompts.
   A click opens that label in the session gallery, with unsent attachments at the end. Repeated paths
   and identical images keep distinct positions. Command-click (Ctrl-click outside macOS)
   requests the system app. Viewing does not create a working copy.
   Both pieces of a wrapped label point to that occurrence. [The draft bar](../src/attachments/draft-bar.ts)
   budgets rows before drawing thumbnails, keeping the active label and a way into [the list](../src/attachments/draft-list.ts).
4. On Pi’s `edit` or `write` event, [WorkingCopies](../src/attachments/working-copies.ts) checks references
   on the current branch. For an attached document or outside-project file it blocks the original write
   and gives the model a reusable path under `artifacts/<session>/copies/<original-id>/`.
   Project text and source files stay editable in place. This hook does not intercept shell or converter I/O.

### Choosing whole blocks

[BlockSet](../src/documents/page/block-set.mjs) owns the ordered choices, cursor, parent trail and drag rollback.
Its [view contract](../src/documents/page/block-set.d.mts) deals in local references. Never use a screen coordinate
as the durable identity of a choice. A view supplies its own hit test, movement, containment and span. The terminal
shortcut belongs to the component with keyboard focus. The title and the bar beside dragged text enter the same mode.

- In the chat [ChatSelection](../src/replies/chat-selection.ts) intercepts gestures over the conversation before
  Pi can select text or open a link. [AnswerView](../src/replies/answer-view.ts) locates a Markdown component by row;
  [AnswerParts](../src/replies/answer-parts.ts) reads just that answer. [Block boundaries](../src/markdown/block-rows.ts)
  come from Pi’s layout or, once its weak references have expired, a separate measurement of that component.
  Cell identity is independent of wrapping and the records layout. A saved block names its message, text slot
  and path in the block tree, with a digest of the source before clipping. A different or ambiguous answer is not marked.
- The browser’s [block picker](../src/documents/page/block-picker.js) takes events before the page. It asks
  [elements](../src/documents/page/element-blocks.js) or the current reader view for its blocks:
  [rows](../src/documents/page/row-blocks.mjs), [cells](../src/documents/page/cell-blocks.mjs) or
  [pages](../src/documents/page/page-blocks.mjs). A choice holds a quotation even when its view is no longer mounted.
  Each view’s `quote` supplies a range, rows or its own text. [Passages](../src/documents/page/passages.js) sets
  `block: true` in the anchor for a frame instead of word highlights. On a redraw or a file change, `again` resolves
  the anchor; an unmatched block keeps its quotation but has no frame. Add new views here, not in the event handlers.
- [PictureSelection](../src/viewer/picture-selection.ts) inverts the [camera](../src/viewer/camera.ts) using the same
  rounded crop and placement as the terminal, or the continuous geometry of a rendered preview. Regions travel in
  upright source pixels with a picture identity, not a second copy of its bytes. Pictures and answers share the
  [action bar](../src/replies/block-bar.ts). A picture hands a comment to the chat editor.
- The [list](../src/replies/pick.ts) works without a pointer or fullscreen. It builds the answer text and the
  offsets of its blocks once, and finds disambiguating context only for committed choices.

### A passage, from selection to the model and back

A reply quotes the same text as Copy. Its location is a way back to the passage, never a way to recreate the quotation.

1. [Selections](../src/host/selections.ts) takes the copy when Pi releases the mouse. It uses the same extractor if
   automatic copying is off. Pi knows a selection by its rows. When something above it gets taller or the width changes,
   it is selected again where its anchor finds the same words, and goes with its bar when they are not there any more.
   [ChatPassages](../src/replies/chat-passages.ts) names the answer and records its time, text, block and offsets for the
   way back. [DrawnText](../src/replies/drawn-text.ts) counts these in the order one reads, so that they hold at every
   width: without rules, frames and bars, a cell of a table before the next one, a formula as one letter. `find` says
   in which columns of which rows a passage stands in a layout, if the same letters still do; `show` selects it. This
   exact text selection reads the original rows. Without a selection (including outside fullscreen mode), the
   [picker](../src/replies/pick.ts) offers the clipboard and the completed blocks of the last answer.
2. Two scripts answer two questions for everything in the browser. What is the text between two places? `written` in
   [page-text.js](../src/documents/page/page-text.js) reads what is drawn, for web pages, articles, PDF, Word and slides
   alike, so Copy and Reply give the same. Where is a passage, and is it still the same one?
   [passages.js](../src/documents/page/passages.js) makes one of any range (`passageIn`) and looks for it again
   (`find`): at its old place while the text of its pages has not changed; else under the same heading, right behind the
   nearest text that stood only there. Only what has no such text before it goes by what is behind it, and a line that is
   a statement goes by itself. An anchor says all that in named fields. Readers of rows and cells answer for themselves (`between`, `chosen`, `choose`, `rects`): a
   patch keeps its side and a table remembers row identities. A view over the document has a `layer`, which the anchor
   names, and `other` leads from one to the other when a label asks for it. For the chat and for pages,
   [among](../src/documents/page/among.mjs) says which of several equal passages is meant.
   [The comment field](../src/documents/page/replies.js) sends one snapshot to
   [PageReplies](../src/browser/page-replies.ts); subsequent edits send only the comment. That takes a comment once,
   checks its size and that a shortcut, click or key of the user asked for it, and only then has the field closed. It
   keeps the draft across refreshes. Pages with their own scripts use an isolated world, which hears presses and keys
   for the bar before the page does. An isolated world shares the document, though: a script of the page can write into
   the field that has the keyboard, read its selection and hear an input method. The
   [field](../src/documents/page/comment-field.js) therefore has a frame of its own inside the closed bar, and takes the
   keyboard back from everything but a press of the user on a field of the page. Our scripts for every frame skip this one.
3. [PageQuotes](../src/replies/page-quotes.ts) supplies the path and title. The [reader](../src/replies/reply.ts)
   preserves whitespace and shares 6,000 graphemes among passages, with a minimum allowance of 160 per passage.
   It marks each omission. An edit names the number and the passages.
   If either no longer matches the draft, saving adds a new reply and deleting leaves the draft alone.
   A viewer can hand the comment off to a different process. If neither the prompt nor the queue takes it there,
   the chat reopens it as unsaved. A second failure while the box is in use shows the words in a warning instead.
   A side conversation that fails to start returns its comment by the same route. While a comment is written, the page
   reports it to the chat (`writing`), which puts it at the prompt when the viewer or the session ends. A page that ends by
   itself hands it over as a reply.
4. A comment is written and changed in a box, with the same keys and words in the chat and in the browser.
   [Replies](../src/replies/replies.ts) opens the [comment box](../src/replies/comment-box.ts) over the chat, beside the
   passage or above the prompt; outside fullscreen mode it is a widget above the prompt, since an overlay would be
   drawn into what scrolls away. The box holds the passages and what is typed, and hands both to `WaitingReplies`.
   [ChatMarks](../src/host/chat-marks.ts) paints the passages and their numbers into the rows Pi has laid out, in every
   frame. Marks therefore follow scrolling, width and a growing answer, are not in what is copied, and leave the mouse
   to Pi: a click that no link or component took is looked up in the cells that were painted. In the browser,
   [reply-marks.js](../src/documents/page/reply-marks.js) colors, frames and numbers the passages. The state of its box
   lives in the page, so it outlasts a move of the viewer.
5. The [store](../src/attachments/store.ts) owns the reply. The editor holds only a chip, so undo can restore a
   removed reply. The [bar](../src/attachments/draft-bar.ts) and the viewer read the same draft. Pi may replace
   the field after a dialog or an external edit; a chip not yet drawn comes back with the restored text.
6. On submission the [kit](../src/kit/prompt.ts) writes the prompt first and appends each distinct reply once.
   The session event bus orders expansion before translation, regardless of extension load order. Translator
   sees the user's words and comments; the heads, quotations, paths and notes go back unchanged.
   When a message starts, [local metadata](../src/replies/replied.ts) records the numbered passages, their
   locations, and the length of any image hints Pi appended. The transcript matches the quotation exactly and reads the comment from the message.
   [Recall](../src/attachments/recall.ts) prefers the original on a translation card for that message ID.
7. [Asides](../src/replies/asides.ts) forks the current leaf. Only a completed turn can return to the originating
   session. A [mailbox](../src/replies/mailbox.ts) keeps one queue per destination, in insertion order. The kit’s
   exclusive file edit claims the queue before delivery, recovers abandoned claims and discards malformed
   entries with a notice. Retrying the same answer from the same chat replaces its pending letter.
   A busy prompt leaves the queue untouched. The editor, not the provider, is the point of acceptance.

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
2. [RemoteDisplay](../src/pane/remote.ts) starts a viewer only on demand. [The launcher](../src/pane/launch.ts)
   checks Rex’s zoom and opens a pane in the shared strip, or uses the terminal’s split command. The dock
   needs fullscreen Pi and Kitty placeholders. Pi tries the requested place first, then the other, then
   [a private Chrome window](../src/pane/window.ts). A refused split affects this opening, not the saved preference.
   A live tool call can warm the browser before the HTML is complete. Drawing an old transcript cannot.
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

### One viewer, two screens

[The title and help line](../src/viewer/bars.ts) share a plan for the available cells. [More and questions](../src/viewer/above.ts)
use the kit’s list and reader on top of the stage. More lists the same actions as the title bar, with the
original title, path, status and last notice. A question takes precedence and allows an affirmative answer
only after its last line has been shown. A click and a key use the same check.

[Connection](../src/pane/connection.ts) accepts one viewer on a private Unix socket and removes the
listening address after the handshake. [The protocol](../src/pane/protocol.ts) checks the version and shape
of each newline-delimited UTF-8 JSON message. Pi sends the selected item and its gallery position, never
the entire gallery. A report answers a request by ID. The chat owns navigation, pending replies and delivery.
It also copies selections through Pi's clipboard helper and fits linked images for private windows.
The [viewer](../src/pane/main.mjs) needs Node.js even when Pi is a standalone executable. Without it
the artifact tool still saves the file and reports the missing runtime instead of trying other splits.

- A [pane](../src/pane/pi-viewer.mjs) lends its terminal device over a second, short-lived listening
  address. The viewer opens the device and uses Pi’s alternate-screen TUI directly. The pane reports
  changes of size and hangs up when Pi closes the socket. Keys, mouse events and graphics never pass
  through the chat in this mode.
- In [the dock](../src/pane/dock-view.ts), Pi sends input, size changes, image receipts and clear events
  to the viewer. [Drawing](../src/pane/drawing.ts) returns graphics commands and only the rows that
  changed. The frame tells Pi when a search field, a question or a comment needs Escape. Pi can therefore
  return the keyboard to the editor before it dispatches another key from the same read. The key that ends
  Pi (`app.exit`) belongs to the viewer only while something on show takes text. The viewer waits for
  the last click to land before answering. If it goes away or takes more than a second, Pi passes the key
  to the chat. Pi handles the toggle and the Close button locally so neither can swallow the next key.
  [The panel](../src/pane/dock.ts) owns the divider, focus and fullscreen overlay. The stack sets the
  panel width before Pi measures the chat, so a resize takes one layout.

[Moving](../src/pane/process.ts) replaces the screen and its picture slots, not the page or the stage.
Pi waits for the new screen before releasing the old one. Moves are serialized and the latest request
wins. A rejected split leaves the previous screen in place. A dock that hides or closes first gives the
chat its columns and the keyboard back. Hiding stops page frames, releases the screen
and keeps the viewer for ten minutes. A side viewer temporarily hidden by a narrow screen comes back
when there is room. Rex and tmux report the last side, share and keyboard owner.

During `/reload` or a fork of this session, a bounded [handoff](../src/pane/reload.ts) detaches the
old Pi callbacks, queues up to 32 actions or 512 KiB, and lets the new session mount its own dock.
It expires after 15 seconds. Switching to an unrelated session closes the viewer. The viewer also exits
on socket loss, and Pi retires a process that stops answering `ping`. If Pi exits before the viewer has
ended, a small shell wakes it, should it be suspended, and kills it after three seconds, should it hang.
Until then it saves what its pages keep in `localStorage`.

A page that does not answer for five seconds when it should go to sleep is stuck in a script. Only the end of its
window stops that, so it is closed and opens anew on return. Quitting waits one second for a page to save its storage.
A `closed` message, sent before the browser ends, prevents automatic reopening;
unexpected disconnects are reported and remain eligible for automatic opening. A report-only process
ends after inspection. Opening that page during inspection redirects the check to the visible viewer.

### Returning after a restart

[SavedView](../src/viewer/saved-view.ts) writes one atomic record per saved session, outside the
transcript. Closing or hiding removes it. On quit Pi checks the last Rex layout and releases its
claim. When a pane hangs up, a running Rex that no longer has the block means the user closed it;
an unreachable server can be shutting down too. A crash leaves a process ID and start time to check.

After the first frame, [Reopening](../src/app/reopening.ts) claims an unchanged record under the
kit’s file lock before opening anything. It never brings a second viewer to another Pi. A gallery item
must match the recorded file, not just an attachment number. Only the session can identify a generated
page; a saved local path can reopen on its own, with no access to libraries. The model sees no call.
A [page script](../src/documents/page/spot.js) reports the position after scrolling pauses. The
[page session](../src/browser/page-session.ts) runs this script and the reply bar in the top frame,
isolated from the scripts of HTML and SVG files. Readers supply the page, sheet, section or row rather
than a fraction of a document whose size may still be unknown.

In Rex the pane reports a resume command for the session, not the short-lived socket. The
[optional rule](../src/setup/rex.ts) trusts one installed script and one UUID. On restart that
script waits for Pi. Without the rule Rex leaves a shell. Pi [checks](../src/kit/rex/leftover.ts)
that it is the waiting program or an unused shell, whatever its prompt looks like. It checks again
before and after opening the replacement in the same split, then closes the old block. The [strip](../src/kit/rex/strip.ts) gives a
viewer two rows per task row in a shared column, unless the user moved the divider. Other
plugins [save](../src/kit/rex/saved.ts) pane IDs for the same session and Rex chat. The viewer
uses its existing record instead. Only Pi starts the viewer. A waiting pane times out without deleting the record.

## What must not break

Test paths below start at `test/` in the source tree. Run an area with `npm test -- streaming`.

| Contract | Regression test |
| --- | --- |
| Failed startup and late shutdown cannot leave hooks or open a preview. | `integration/session-hooks.test.mjs` |
| Streaming and one-shot answers agree; copying the last block preserves its contents. | `integration/streaming.test.mjs` |
| A copy of code or of a table is what was written, at every width and wherever it stands. | `integration/selection-copy.test.mjs` |
| HTML is drawn, awaited and copied like the Markdown that says the same. | `integration/html.test.mjs` |
| Text of an answer gives the terminal no commands, wherever it stands and however it is written. | `integration/hostile-text.test.mjs` |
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
| A label leads to its own passage at every width, not to one that says the same; a prompt with replies comes back as it was written. | `integration/selected-quote.test.mjs`, `integration/reply-chips.test.mjs` |
| Several answer blocks make one comment. Resize and compact tables preserve the selected cells. | `integration/chat-selection.test.mjs`, `integration/selected-quote.test.mjs`, `e2e/replies.test.mjs` |
| Block selection leaves page controls inert; the current document view names each chosen block. | `integration/block-mode.test.mjs`, `integration/block-views.test.mjs`, `unit/block-set.test.mjs` |
| A picture region is in upright pixels after zooming, panning or an Exif turn. | `integration/stage-still.test.mjs`, `integration/photos.test.mjs` |
| A passage of a page has the words the browser itself copies, and is marked only where it still is the same one. | `integration/passages.test.mjs` |
| Cells, rows and entries have the names their file gives them, also sorted, filtered or cut. | `integration/passages-cells.test.mjs` |
| A comment opens again at its marked words, its number and its chip, in an answer, a page and every kind of document; written words go only after a warning. | `integration/comment-box.test.mjs`, `integration/page-comments.test.mjs` |
| A comment quotes the version of a file it was written about. | `integration/documents-replies.test.mjs` |
| An answer from a side conversation goes to the chat it was asked from, and is kept until it is there. | `integration/mailbox.test.mjs`, `e2e/asides.test.mjs` |
| A page can neither add a comment, read one nor send something because of one; a comment goes out once, or stays in its field, and survives a new version of its file. | `integration/page-replies.test.mjs` |
| Every kind of document names the place of a passage, marks it and finds it again. | `integration/passages-kinds.test.mjs`, `integration/documents-replies.test.mjs` |
| A side conversation leaves the chat as it is, begins its request like it and knows nothing that is said later. | `integration/asides.test.mjs`, `e2e/asides.test.mjs` |
| Visible work progresses without starving older jobs; failed shutdown is reported. | `integration/visual-scheduling.test.mjs` |
| A height change reflows only answers with a new picture allowance. Dock widths leave no obsolete pictures. | `integration/chat-changes.test.mjs` |
| What a scroll brings into view is drawn next, and shown even if its pictures came unnoticed. | `integration/worker-batches.test.mjs` |
| A visible viewer comes back once; a hidden one or a pane closed by the user stays gone. | `e2e/viewer-resume.test.mjs`, `e2e/viewer-return.test.mjs` |
| An idle shell can be replaced; a pane in use cannot. Rex must accept the restart rule. | [kit test](../../kit/test/integration/leftover.test.mjs), `integration/setup-rex.test.mjs`, `integration/waiting-pane.test.mjs` |
| A new Chrome page finds the reader’s place in a web page, text, a table, a PDF or an Office document. | `integration/documents-spot.test.mjs` |
| Document controls, wrapped lines and selected cells remain usable at phone widths. | `integration/documents-narrow.test.mjs` |
| A long address, message or path can be read to the end before approval. | `integration/viewer.test.mjs`, `integration/viewer-pages.test.mjs`, `integration/session-viewer.test.mjs` |
| The same form keeps its entries, scroll and page identity across both screens. The viewer survives reload and exits when Pi vanishes. | `e2e/viewer-pane.test.mjs` |
| A hidden form keeps its entries even when other reports would evict it. | `integration/viewer-pages.test.mjs` |
| A pane returns to the side, size and keyboard the user left it with, however quick the presses. | `integration/viewer-launch.test.mjs` |
| Neither the dock, a viewer that hangs nor a Rex that does not answer keeps the user in Pi. | `integration/viewer-dock.test.mjs`, `e2e/viewer-quit.test.mjs` |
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
- **Terminal space.** The dock needs fullscreen mode. Its overlay can use the whole screen.
  A split requires a command that can open another pane with Kitty placeholder cells. The first split
  goes below Pi if there is not room for 56 chat and 40 viewer columns. Below 44 rows in that case, fullscreen Pi can use the overlay,
  but nothing opens there by itself: somebody may be writing in the chat it would cover. In tmux, check
  passthrough before opening, and wrap just the graphics commands. Otherwise use the private window.
  [KittyTransport](../src/terminal/kitty.ts) budgets stored bytes and transmitted pixels separately.
- **Browser work.** Whole responses and ranges have separate byte limits so a large PDF need not fit in
  memory. [PageBrowser](../src/browser/pages.ts) evicts unused windows and stops idle Chrome.
  Only generated HTML uses `artifacts.libraries`. HTML and SVG can read non-hidden files in and below their folder.

## Packing and third-party notices

The checkout imports npm packages as installed. When packing, `orbit.vendor` copies browser assets, including the
Office parsers but not the alternative worker-mode canvas builds. For `orbit.bundle` the packer builds each dependency's
imported entry points together, so extensions share the engine they register with. Only the staged npm copy imports those
builds. In npm packages, Pi's entry and the workers load the same JavaScript files from `dist/`, with a separate
module instance per extension load or worker. This keeps the engine code out of Pi's TypeScript loader without
packing it twice. The formula worker needs the TrueType fonts; exported HTML embeds WOFF2 instead. Platform binaries stay with npm.

Pi supplies its own modules to the extension, not to its children. In a checkout the viewer reads the
pinned npm alias `viewer-tui`. In a tarball `orbit.bundle` includes only the [terminal entries](../src/pane/tui.mjs)
and their width tables, with both licenses. No native clipboard or keyboard helper is required by the
supported graphics panes. When adopting a new Pi release, match the alias to its `@earendil-works/pi-tui`
in both manifests and lockfiles, check the entry paths and width dependency, and refresh the notices.
[The package test](../test/package/release.test.mjs) compares the pin with the installed Pi.

After updating a browser build, run `node scripts/vendor-xlcalc.mjs` for a changed workbook worker, then
`node scripts/vendor-notices.mjs` from the plugin's source directory. The latter reads the upstream maps,
downloads the exact packages and license texts, and writes the notices under `vendor/`. Its `--check`
mode and the package tests check coverage offline. Set `RICH_TEST_NON_LOOPBACK=1` only to include a
non-loopback interface in the browser's UDP test.
