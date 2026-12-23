# Translator architecture

Translator replaces a Chinese prompt before submission. In the other direction it adds a display copy without changing the assistant message, the tool result or the next model request. A failed translation blocks input but never removes an answer.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/conversation.en.dark.svg">
  <img src="../assets/conversation.en.light.svg" alt="Input supplies the prompt to the main conversation. Output sends the answer translation only to the display." width="840">
</picture>

## Package boundaries

The npm manifest loads `./pi/index.ts`. The same entry works directly as `./Pi/translator/pi/index.ts` in Orbit in Pi. Pi supplies its SDK and terminal components. The entry uses Pi’s synchronous loader for the local modules so `/reload` also picks up changed dependencies.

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

The shared rules inspect the source before any completion. Chinese prose triggers input translation. English prose triggers display translation. The rules distinguish prose from recognized code, paths, URLs, identifiers and formulas. Ambiguous text is not assumed to be a literal. Display translation additionally sets aside already-Chinese passages.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/literals.en.dark.svg">
  <img src="../assets/literals.en.light.svg" alt="Each protected occurrence becomes a unique marker in the translation request and is restored locally." width="840">
</picture>

Each marker in the figure represents one occurrence, not one distinct value. Its random prefix cannot occur in the original. Inline markers may move; standalone code blocks in prompts must retain their order. Missing, duplicated or unknown markers fail the translation. A completed response is not a semantic quality check.

A request contains a translation instruction and the masked text, not the running conversation. Prompts are translated as one part. Long masked answers are split near paragraph or line boundaries, targeting 2,000 characters per part without breaking a single line. The shared completion path runs up to four parts at once and restores the separators. It returns no partial display if one part fails.

A part has at most one retry for eligible response or transport failures. A refusal can use another model family at the same provider. Cancellation and literal errors do not trigger repair requests. The optional language instruction is appended to the submitted English after translation or reuse, not to the cached text.

`shared/history.mjs` keys automatic reuse by exact input and a contract derived from the scanner version and translation prompt, not the package version or the main model. Reuse checks that protected source text still occurs the right number of times. The on-disk lookup reads the newest 8 MiB of the cache. Cache failures are nonfatal; an input journal failure is not.

## Pi lifecycle

- `input` skips recognized commands and extension-generated messages. For a translated prompt, it records the original and the English before returning a transformed input with the original attachments. A pending queue entry is not yet evidence of delivery.
- `message_start` and `message_end` identify the delivered user row by text and image count, allowing Pi’s own image notes. Ambiguous matches get no card. The next ordered request or completion event can attach the card after Pi has stored the message.
- `pi/answers.mjs` reads the stored assistant reply at `turn_start` or `agent_end`. This avoids rewriting context or subscribing to events that stop Pi keeping its prompt cache warm. Output records use custom entries, not model-visible messages.
- `tool_call` prepares supported subagent tasks as a batch before changing arguments. A parent publishes only hashes and lengths of prepared tasks to matching JSON children. `tool_execution_end` reads completed reports without mutating results.
- Branch navigation and session replacement invalidate pending work. A completed answer has its own cancellation signal so stopping the producing turn does not discard its display translation.

The `orbit.translator.usage.v1` entry records one provider attempt. Its data contains a request ID, provider, model, direction, status, numeric usage or null, and `nativeAccounting: false`. The summary deduplicates IDs across the session, including abandoned branches. No prompt or answer text goes in these receipts. See [usage limits](../pi/README.md#usage).

## Claude Code lifecycle

The plugin exchanges JSON over standard input and output with a Node worker. Native mode calls Claude Code’s isolated completion API in the plugin, not a nested Claude process. An end marker detects cut-off replies when the API supplies no stop reason. With `claudeBackend: "pi"` the worker instead uses `pi/backend.mjs`, with extensions, tools, MCP, context discovery and session persistence disabled.

| Operation | Result |
| --- | --- |
| `config` | Effective Claude settings, persistence mode and input lock. |
| `input`, `output`, `task-display` | A skip, failure, completed translation or prepared requests with a continuation for native mode. |
| `finish` | Check the continuation, session, contract and responses, then return a retry or the final result. |
| `link`, `rows`, `ids` | Associate translations with row IDs and recover display data on resume or fork. |
| `history` | Restore matching originals in Claude Code’s prompt history. |
| `lease` | Coordinate competing copies of the plugin translating the same answer. |

The plugin lets Claude Code collect the typed prompt for history, then replaces the corresponding stored user row before submission. Queued image prompts may need direct replacement. Prompt originals and translations of completed replies are drawn against message or content-block IDs. System notices are transcript metadata, not system prompts. Task previews are associated with tool or child IDs and never replace tool results.

A pending answer can outlive the turn. Plugin state and short-lived file locks prevent duplicate work across reloads. A lock contains a process ID and the completion marker is empty; neither contains prompt text. The worker cleans up old markers on subsequent requests.

## Settings and records

Built-in defaults are overlaid with common configuration, the selected host’s values, then branch or session changes. `TRANSLATOR_DISABLE=1` is the final input lock. `TRANSLATOR_PI_BYPASS=1` exits the Pi entry before registration. Configuration writes lock the target, recheck its contents and replace it atomically.

The [file inventory](../README.md#files-network-and-privacy) distinguishes host records, separate journals and the shared cache. A journal entry marked `started` does not imply a successful submission. The files are plain text, not a security boundary. Session deletion does not cascade into the shared cache.
