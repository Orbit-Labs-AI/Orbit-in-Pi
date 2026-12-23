# Translator in Pi

English | [简体中文](./README.zh-CN.md)

Pi sends the English prompt and keeps your Chinese original in a separate card. Start with the [installation, switches and settings guide](../README.md). Use `/translator status` to check the active branch after a reload or switch.

## Editor and queue

In fullscreen, click the switches below the editor without leaving your draft. In regular mode use the keyboard. In `/translator`, press `?` for help or search for a model by provider or ID. Pi shows both the requested thinking level and the level the model supports.

While Pi works, the queue shows the English it will send. Translator shows your originals above the editor until delivery. Press Alt+Up to edit the queue. If two originals would match the same message, Translator leaves out the ambiguous card rather than showing the wrong prompt.

Up, `/tree` and `/fork` restore a known original in Pi’s standard editor. An alternative editor may show the English row instead. Ctrl+O expands each card to show the model, reuse status and local trace when available.

## Answers and cancellation

Pi waits for the Chinese translation of a finished answer. A new prompt or Esc can release that wait without cancelling the translation. A late card names the answer it goes with. To stop translation itself, use `⌃⌥C` on macOS or `Ctrl+Alt+C` elsewhere. Switching sessions, navigating the tree or reloading invalidates pending work.

If input translation fails or you cancel it, the prompt stays out of the main chat. The translation provider may already have received the text and charged for it, and Pi may already have recorded the attempt locally. If only the display fails after delivery, the prompt has already gone through. Check the transcript before resending it.

## Usage

`/translator usage` totals reported tokens and costs for the entire session, including branches you left. It separates prompts, answers and subagent work. Each attempted call counts, including retries and parts of long answers. Skips and cache hits do not.

A pending or interrupted request may have no reported usage. A completed provider request can still fail the literal checks. Pi stores receipts with the session, not in the journals. Before the first conversation message is saved, or throughout `--no-session`, they exist only in memory.

## Subagents

Translator understands the `subagent` tool in Pi’s example: a single task, a parallel list of up to eight tasks or a chain. With Input on it translates Chinese instructions and can show a Chinese preview of English instructions. If a required translation fails, the batch does not start. In a chain, include fixed task text alongside `{previous}`.

Output shows separate cards for completed public reports. The parent still receives the original tool results. Translator does not guess which fields of unrelated tools are instructions.

## Noninteractive runs

In print and JSON modes, previews go to stderr and Pi waits for the display translation before exiting. RPC displays notifications instead of a settings panel. For unattended runs that must bypass all Translator behavior, set `TRANSLATOR_PI_BYPASS=1` for just that process.

[Files and privacy](../README.md#files-network-and-privacy) · [Remove](../README.md#uninstall) · [MIT](../LICENSE)
