# Translator in Pi

English | [简体中文](./README.zh-CN.md)

Pi sends the English prompt and keeps your Chinese original in a separate card. Start with the [installation, switches and settings guide](../README.md). Use `/translator status` to check the active branch after a reload or switch.

## Editor and queue

The three switches share one line below the editor. Click or tap in fullscreen without leaving your draft. In regular mode use the [keyboard shortcuts](../README.md#pi-shortcuts).

In `/translator`, press `?` or tap **about** for the selected setting. Open **Model** and type a provider or model ID to search. Use the arrow keys and Enter, or tap a row. If a value is shortened, it opens in full before you choose it. The picker shows the effective thinking level; **Thinking** compares all requested levels with what the model will use. Esc goes back or closes the panel.

For a skill or prompt template, type the command as usual, for example `/skill:review 检查登录页`. Translator translates the arguments only. In a template with slots such as `$1`, an argument that grows into several English words still fills one slot. With `$ARGUMENTS` alone, the arguments are translated as one sentence. Pi expands the command locally.

While the first prompt is being translated, press Esc in the editor to take it back. Prompts entered meanwhile appear under **Next** and steer the run as soon as it starts. If another run starts first, for example because a background task has ended, the prompt steers that one. Commands such as `/translator` run at once. Translations can overlap, but prompts enter each queue in order.

While Pi works, the queue shows the English it will send. Translator shows your originals above the editor until delivery. Press Alt+Up to edit the queue. If two originals would match the same message, Translator leaves out the ambiguous card rather than showing the wrong prompt.

With Pi Rich Content, the translator sees your words and reply comments. It gets markers instead of chips, never the quoted passages, attachment paths or file-handling notes. These go back into the main prompt unchanged, even on a translation cache hit.

Translator looks on your disk for paths in a prompt. An existing file or folder keeps its name, also with Chinese and spaces, whether you drag it into Pi, paste it or complete it with `@`. Put a path that does not exist yet in backticks.

Up, `/tree` and `/fork` restore a known original in Pi's standard editor. An alternative editor may show the English row instead. Ctrl+O expands each card to show the model, reuse status and local trace when available.

## Answers and cancellation

If the provider is busy, Translator follows Pi's `retry` settings. The queue or status line shows the wait before each retry. A configured `timeoutMs` applies to each attempt.

Pi waits for the Chinese translation of a finished answer. A new prompt or Esc can release that wait without cancelling the translation. A late card names the answer it goes with. To stop translation itself, use `⌃⇧K` on macOS or `Ctrl+Alt+C` elsewhere. Switching sessions, navigating the tree or reloading invalidates pending work.

If input translation fails or you cancel it, the unsent prompt goes back into the editor ahead of any new draft. This also works when you switch, fork or clone the session or reload while the first prompt is being translated. The translation provider may already have received the text and charged for it, and Pi may already have recorded the attempt locally. If only the display fails after delivery, the prompt has already gone through. Check the transcript before resending it.

## Usage

`/translator usage` breaks down the reported token counts and costs of prompts, answers and subagent work across all branches of this session. Pi's own footer, `/session` and Pi Metrics already include these amounts. Don't add them again.

Pi counts each attempt with reported usage, including retries, separate parts of a long answer and replies that fail the literal checks. Skips and cache hits make no call. A missing usage report does not mean the request was free. Pi keeps usage in memory until the first conversation message is saved, or throughout `--no-session`.

## Subagents

Translator understands the `subagent` tool in Pi's example: a single task, a parallel list of up to eight tasks or a chain. With Input on it translates Chinese instructions and can show a Chinese preview of English instructions. If a required translation fails, the batch does not start. In a chain, include fixed task text alongside `{previous}`.

Output shows separate cards for completed public reports. The parent still receives the original tool results. A tool named `subagent` with a different parameter schema is left alone, even if a call also has `agent` and `task` fields.

## Noninteractive runs

Check the exit code of `pi -p` and `pi --mode json`. It is 1 when translation fails and the prompt is not sent. On a resumed session Pi can still print the previous answer. A failed display translation alone does not fail the run.

In print and JSON modes, previews go to stderr and Pi waits for the display translation before exiting. RPC displays notifications instead of a settings panel. For unattended runs that must bypass all Translator behavior, set `TRANSLATOR_PI_BYPASS=1` for just that process.

[Files and privacy](../README.md#files-network-and-privacy) · [Remove](../README.md#uninstall) · [MIT](../LICENSE)
