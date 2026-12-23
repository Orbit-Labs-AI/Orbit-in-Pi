# Changing Pi Rich Content

## Where a change belongs

In the source tree, `architecture.json` defines the import order. A module can depend on lower layers;
a dependency on a peer needs a `uses` entry. Pass a callback down when a lower layer must report an event up.

- **Entry and session.** [The extension](../src/extension.ts) registers Pi events, commands and shortcuts.
  Only a TUI session starts [RichSession](../src/app/session.ts). It connects the features, loads the viewer
  on demand and registers cleanup as it acquires resources. Shutdown cancels the scope before releasing them.
- **Commands.** The command hub delegates actions to the session. Answer commands work on the last
  completed answer; setup owns terminal checks and the lifetime of an approved installation.
- **Input and attachments.** The editor projects a draft onto terminal rows. Attachments own the bindings
  between chips and files or bytes. Neither the rows nor their colors are the source of a prompt.
- **Viewer and artifacts.** The viewer owns placement, focus and navigation. Each stage draws one item and
  handles its input. The artifact tool owns the model-facing arguments, saved HTML and result, not the viewer.
- **Browser and documents.** The browser owns Chrome, page lifetimes and actions that leave a page.
  Documents supply the HTML, readers and assets. Add a format here, not in the click handler.
- **Rendering.** Markdown lays out tokens and records what each row represents. Pictures schedule work,
  cache results and choose how to paint them using capabilities supplied by the session.
- **Pi and the terminal.** Host adapters check and wrap private Pi methods. The terminal layer owns
  graphics commands, image IDs and the writer shared by the renderers.
- **Files, messages and settings.** [File types](../src/files/types.ts) select the chip kind and reader.
  Message helpers decode Pi content and references. [Settings](../src/settings.ts) declare defaults,
  parsing and presentation once; the linked Pi kit supplies storage, commands and package maintenance.

## Four paths through the code

### A formula or diagram in an answer

1. Pi calls the Markdown transformer. [The adapter](../src/markdown/adapter.ts) records the message type
   and streaming state for this render and returns the source unchanged.
2. Inline and block renderers identify complete expressions and fences. On a cache miss the row shows
   text or a pending preview. When streaming ends, the adapter revisits blocks Pi might otherwise reuse.
3. [WorkerQueue](../src/pictures/worker-queue.ts) admits a request before any file read. MathJax produces
   formula geometry; the diagram worker lays out Mermaid in its own offline Chrome, separate from pages.
4. A result schedules a repaint of waiting components. The terminal uploads pixels and draws cells.
   For selection, Pi supplies the row positions; [copy roles](../src/markdown/selection.ts) recover the
   code, table cells or LaTeX from that render, not by matching the visible text.

### Typing and suggestions

1. Pi’s native editor owns the text, cursor, paste registry and undo stack. [Key handling](../src/input/editor-keys.ts)
   gives Pi’s bindings, paste handling and completion list precedence.
2. [Typing assist](../src/input/editor-assist.ts) offers a closer or continuation marker on the cursor row.
   Drawing it makes no edit. Typing through a closer, accepting it with movement or writing after a marker
   commits text. An unaccepted suggestion never needs to be stripped on submit or reload.
3. [EditorProjection](../src/input/editor-projection.ts) reuses completed blocks outside the cursor,
   revealing source for editing. It retains the images still in use before admitting new ones on resize.

### An attachment, from paste to working copy

1. [EditorChips](../src/attachments/prompt-editor.ts) asks the store to recognize a paste or image mention.
   It inserts a label such as `[PDF #1]`. The store keeps pasted image bytes and references other files by path.
2. [Attachments](../src/attachments/attachments.ts) transforms interactive input into text references and,
   when enabled and supported, image blocks. A queued batch stays bound until its own message starts.
   Recall reconstructs those bindings from the selected message, even when another prompt has the same text.
3. A [chip group](../src/attachments/chip-links.ts) identifies the occurrence in the draft or a sent message.
   A plain click opens the group at that item beside the chat. Command-click (Ctrl-click outside macOS)
   requests the system app. Viewing does not create a working copy.
4. On Pi’s `edit` or `write` event, [WorkingCopies](../src/attachments/working-copies.ts) checks references
   on the current branch. For an attached document or outside-project file it blocks the original write
   and gives the model a reusable path under `artifacts/<session>/copies/<original-id>/`.
   Project text and source files stay editable in place. This hook does not intercept shell or converter I/O.

### A document or artifact, from click to Chrome and back

1. [SessionViewer](../src/viewer/session-viewer.ts) receives a clicked file or the artifact tool’s result.
   The tool marks HTML it writes to the session folder as generated. Files passed by path, clicked links and
   attachments have no such permission. Older results without this marker open offline.
2. The viewer chooses a stage and a private Chrome process. Generated pages and local files use separate
   processes because Chrome applies its proxy and DNS rules to every window in a process.
   [PageServer](../src/browser/page-server.ts) answers intercepted requests with the document, reader assets
   or permitted resources. The reader can request ranges of the original PDF.
3. [FilePage](../src/browser/page.ts) streams frames to the stage. The stage maps terminal cells and keys
   back to page input. The tool receives problems and a screenshot or text. Hiding stops the stream and
   saves page storage; reopening an unchanged live page preserves its state.
4. A qualifying gesture can send a message, save a download or open an address. `Outbox` holds a message
   while Pi cannot accept it. `Downloads` chooses an unused filename. An address the page invents may
   require confirmation in the viewer before the system browser opens it.

## What must not break

Test paths below start at `test/` in the source tree. Run an area with `npm test -- streaming`.

| Contract | Regression test |
| --- | --- |
| Failed startup and late shutdown cannot leave hooks or open a preview. | `integration/session-hooks.test.mjs` |
| Streaming and one-shot answers agree; copying the last block preserves its contents. | `integration/streaming.test.mjs` |
| Every visible image has pixels, including after a resize or writer change. | `integration/kitty-lifecycle.test.mjs` |
| Reload and undo cannot send an untyped closer. | `e2e/editor-roundtrip.test.mjs` |
| A queued prompt or undo restores its own attachments. | `integration/attachments-drafts.test.mjs` |
| Same-named originals get distinct copies; retries preserve edits. | `integration/attachments-working-copies.test.mjs` |
| Visible work progresses without starving older jobs; failed shutdown is reported. | `integration/visual-scheduling.test.mjs` |
| A late restart cannot resume a hidden page. | `integration/pages-lifecycle.test.mjs` |
| Page messages, external links and downloads need a user action. | `integration/pages.test.mjs` |
| The packed plugin uses the shipped Mermaid script. | `package/visual-mermaid.test.mjs` |

## Limits and why they exist

- **Typing latency.** `MAX_DRAFT` in [references.ts](../src/pictures/references.ts) bounds synchronous
  parsing. Longer prompts remain editable as source. `attachments.maxMB` limits the image bytes read on paste.
- **Rendering pressure.** Queue limits cover jobs and bytes, not just cache entries. New geometry replaces
  queued geometry for the same picture. Shutdown waits at most `SHUTDOWN_MS` for a worker to retire;
  an unverified stop must not start a replacement.
- **Terminal space.** Docking needs fullscreen mode and room for both chat and panel. Pages need Kitty
  placeholder cells so Pi can lay out text beside them. Without them, use the external viewer.
  [KittyTransport](../src/terminal/kitty.ts) budgets stored bytes and transmitted pixels separately.
- **Browser work.** Whole responses and ranges have separate byte limits so a large PDF need not fit in
  memory. [PageBrowser](../src/browser/pages.ts) evicts unused windows and stops idle Chrome.
  Only generated HTML uses `artifacts.libraries`. HTML and SVG can read non-hidden files in and below their folder.

After updating a browser build, run `node scripts/vendor-xlcalc.mjs` for a changed workbook worker, then
`node scripts/vendor-notices.mjs` from the plugin's source directory. The latter reads the upstream maps,
downloads the exact packages and license texts, and writes the notices under `vendor/`. Its `--check`
mode and the package tests check coverage offline. Set `RICH_TEST_NON_LOOPBACK=1` only to include a
non-loopback interface in the browser's UDP test.
