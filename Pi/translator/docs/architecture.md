# Translator architecture

Translator replaces a Chinese prompt before submission. In the other direction it adds a display copy without changing the assistant message, the tool result or the next model request. A failed translation blocks input but never removes an answer.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/conversation.en.dark.svg">
  <img src="../assets/conversation.en.light.svg" alt="Input supplies the prompt to the main conversation. Output sends the answer translation only to the display." width="840">
</picture>

## Package boundaries

The npm manifest loads `./pi/index.ts`. The same entry works directly as `./Pi/translator/pi/index.ts` in Orbit in Pi. Pi supplies its SDK and terminal components. In an npm package the entry loads JavaScript from `dist/` afresh on each `/reload`. The checkout runs the source directly. The command-line tools and Claude Code bridge keep the source files they import.

The adapters share plain JavaScript under `shared/`. Neither that code nor the standalone CLI needs a running Pi session to load. The Claude Code sandbox imports only plugin-local files. `features.js`, `literals.js` and `recall.js` there mirror the corresponding modules under `shared/`.

| Entry | Responsibility |
| --- | --- |
| `pi/index.ts` | Connect Pi events to input, output, commands, usage and the terminal UI. |
| `claude-code/hooks/register.js` | Wire events to the session controls, transcript rows and answer queue in `session.js`, `rows.js` and `answers.js`. |
| `claude-code/bridge.mjs` | Handle JSON requests and prepare native completions or run the optional Pi backend. |
| `claude-code/records.mjs` | Keep session journals, map rows and coordinate answer leases. |
| `control.mjs` | Change defaults or run the link installer. |
| `cli.mjs` | Translate stdin through an isolated Pi process. |
| `import-history.mjs` | Import completed Pi prompt translations without changing source sessions. |

## Translation and reuse

The shared rules inspect the source before any completion. Chinese prose triggers input translation. English prose triggers display translation. The rules distinguish prose from recognized code, paths, URLs, identifiers and formulas. Ambiguous text is not assumed to be a literal. For input, each run of lines without Chinese prose becomes one ordered marker, including the literals and whitespace between them. Display translation sets aside already-Chinese passages.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/literals.en.dark.svg">
  <img src="../assets/literals.en.light.svg" alt="Each protected occurrence becomes a unique marker in the translation request and is restored locally." width="840">
</picture>

Each marker in the figure represents one occurrence, not one distinct value. Its random prefix cannot occur in the original. Inline markers may move; standalone code blocks in prompts must retain their order. Missing, duplicated or unknown markers fail the translation. A completed response is not a semantic quality check.

A request contains a translation instruction and the masked text, not the running conversation. Prompts are translated as one part. Long masked answers are split near paragraph or line boundaries, targeting 2,000 characters per part without breaking a single line. The shared completion path runs up to four parts at once and restores the separators. It returns no partial display if one part fails.

Pi's adapter passes `retryAssistantCall` and the effective Pi retry policy to the shared completion loop. It disables the provider SDK's own retries and applies `timeoutMs` to each attempt, not to the wait between attempts. A separate Pi process handles its own retries. The core asks once more for an empty or truncated answer, and can try a different model family at the same provider after a refusal. Cancellation and literal errors do not trigger repair requests. The optional language instruction is appended to the submitted English after translation or reuse, not to the cached text.

`shared/history.mjs` keys automatic reuse by exact input and a contract derived from the scanner version and translation prompt, not the package version or the main model. Reuse checks that protected source text still occurs the right number of times. The on-disk lookup reads the newest 8 MiB of the cache. Cache failures are nonfatal; an input journal failure is not.

## Pi lifecycle

- `pi/words.mjs` decides what of a prompt goes to the translator, and turns the English into the prompt Pi gets. It keeps chips, command names and the paths of existing files out of the translation.
- `input` skips extension-generated messages. Pi expands skills and templates after this hook: their names stay local and their arguments translate. If the template has positional arguments, ordered markers keep them apart; quoting lets a translated argument contain spaces. For a translated prompt, it records the original and the English before returning a transformed input with the original attachments. A pending queue entry is not yet evidence of delivery.
- Pi Rich Content expands attachments before Translator, regardless of load order. The kit's `unfold` separates the user's words, chips and reply comments from the quoted passages and file references. Only the former become cache keys, journal entries and cards. The scanner protects chips and existing local paths, and gives the chip of each quotation a line of its own so that it stays above its comment; the kit restores the current attachments around the English, with the optional instruction before any file references. The live transform identifies that instruction for the reply renderer; the card keeps only a flag.
- Input model requests overlap. Each input hook, including a bypass, waits for the preceding one before handing the prompt back to Pi. The terminal keeps additional idle submissions in a private list until the run finishes. When that list is available, Translator shows them above the editor, runs commands of extensions at once and passes the rest through Pi's normal steering path at `agent_start`. Pi refuses a prompt that names no queue once a run is active. In a terminal session `steerLatePrompts` therefore makes what the user typed steer a run that started during its translation. Messages of other extensions neither wait for a translation nor hold one up. A cancellation or failure returns unsent text to the editor.
- During history refill, `pi/history.mjs` pairs cards with the user row IDs among the entries Pi already read. This leaves freshly typed English alone and avoids rereading the session file. Each load owns its method wrappers and restores the methods it still owns on shutdown. A pending fork carries only the original and translated text and any unsent prompts to the next editor.
- `message_start` and `message_end` identify the delivered user row by text and image count, allowing Pi's own image notes. Ambiguous matches get no card. The next ordered request or completion event can attach the card after Pi has stored the message.
- `pi/controls.mjs` replays only the saved overrides for this branch when a session starts or the branch changes. It updates them after a successful settings write. The switch bar and the translation share the file defaults read for that event. UI modules load on demand; the model list opens clipped values in full before applying them.
- `pi/answers.mjs` reads the stored assistant reply at `turn_start` or `agent_end`. This avoids rewriting context or subscribing to events that stop Pi keeping its prompt cache warm. With Output off, Translator does not read the answer text. With Output on, the language check passes the literal boundaries and segments to masking. Output cards use custom entries, not model-visible messages.
- Only the parameter schema of Pi's example `subagent` tool opts in. `tool_call` prepares supported subagent tasks as a batch before changing arguments. A parent publishes only hashes and lengths of prepared tasks to matching JSON children. `tool_execution_end` reads completed reports without mutating results.
- `pi/scope.mjs` invalidates pending work on branch navigation and session replacement. `pi/job.mjs` ties cancellation to that scope and gives each translated text a journal, model attribution and retry status. A completed answer has its own cancellation signal so stopping the producing turn does not discard its display translation.

`pi/model.mjs` records each reply with usable counters via `pi.appendUsage`, with kind `translator` and the direction in `note`. This happens before text validation, including for unsuccessful attempts. Pi's footer and Metrics read the same native usage entries. `/translator usage` filters them across all branches; it never adds the usage on cards or in journals. See [usage limits](../pi/README.md#usage).

## Claude Code lifecycle

The plugin exchanges JSON over standard input and output with a Node worker. Native mode calls Claude Code's isolated completion API in the plugin, not a nested Claude process. An end marker detects cut-off replies when the API supplies no stop reason. With `claudeBackend: "pi"` the worker instead uses `pi/backend.mjs`, with extensions, tools, MCP, context discovery and session persistence disabled.

| Operation | Result |
| --- | --- |
| `config` | Effective Claude settings, persistence mode and input lock. |
| `input`, `output`, `task-display` | A skip, failure, completed translation or prepared requests with a continuation for native mode. |
| `finish` | Check the continuation, session, contract and responses, then return a retry or the final result. |
| `link`, `rows`, `ids` | Associate translations with row IDs and recover display data on resume or fork. |
| `history` | Restore matching originals in Claude Code's prompt history. |
| `lease` | Coordinate competing copies of the plugin translating the same answer. |

The plugin lets Claude Code collect the typed prompt for history, then replaces the corresponding stored user row before submission. Queued image prompts may need direct replacement. Prompt originals and translations of completed replies are drawn against message or content-block IDs. System notices are transcript metadata, not system prompts. Task previews are associated with tool or child IDs and never replace tool results.

A pending answer can outlive the turn. Plugin state and short-lived file locks prevent duplicate work across reloads. A lock contains a process ID and the completion marker is empty; neither contains prompt text. The worker cleans up old markers on subsequent requests.

## Settings and records

Built-in defaults are overlaid with common configuration, the selected host's values, then branch or session changes. `TRANSLATOR_DISABLE=1` is the final input lock. `TRANSLATOR_PI_BYPASS=1` exits the Pi entry before registration. Configuration writes lock the target, recheck its contents and replace it atomically.

The [file inventory](../README.md#files-network-and-privacy) distinguishes host records, separate journals and the shared cache. A journal entry marked `started` does not imply a successful submission. The files are plain text, not a security boundary. Session deletion does not cascade into the shared cache.
