# Translator in Claude Code

English | [简体中文](./README.zh-CN.md)

Claude Code translates with its own model by default. The [main guide](../README.md#claude-code) covers installation, defaults and the three switches. Use one loading method: do not add `--plugin-dir` when Claude already loads the `skills/translator` link.

## Settings and cancellation

Run `/translator` for the session panel. Keys `1` to `3` toggle Input, Instruction and Output. The buttons above the prompt have no digit shortcuts. Click one or press Ctrl+X, then Tab, then Enter.

Choose **Cancel translation** while a translation is running, or press `4` in the open panel. Interrupting Claude stops translation of a prompt being submitted, not a finished answer. A queued prompt is translated when Claude reads it. You can keep working while the Chinese answer is prepared.

## Model choice

`/translator model sonnet` pins a native translation model; `/translator model follow` returns to the session model. You can also enter a full model ID. The provider checks availability when you translate.

To use a separately configured Pi installation instead, set `claudeBackend` to `pi`. Then choose a Pi `provider/model` or use `follow` for Pi’s default. This does not change Claude’s main model. A custom `bridgePath` must point to the matching `claude-code/bridge.mjs`; leave it empty to use the worker beside the plugin.

## History and display

In the terminal, Up/Down and Ctrl+R recall the original. Send an unchanged recalled prompt to replay its saved translation with the current language instruction, even with automatic caching off. Edited text goes through normal translation.

Where Claude saved English in its prompt history, Translator restores only exact, recent matches to the same session’s records. Recalled image prompts can show English briefly. The desktop app keeps a separate history; after reopening a conversation, some earlier prompts may be recalled in English.

Ctrl+O opens the transcript notices. Translation records restore the originals and Chinese answers on resume when a message can be identified. In the desktop app, controls may not appear before the first message. Try `/translator status`.

## Delegation and limits

Input covers supported child prompts and messages to a known local child, not peer conversations. Output can show Chinese alongside completed public reports and selection questions. It never changes a tool result, a button value or the decision sent back.

Safe mode, disabled hooks, an untrusted workspace or organizational policy may prevent the plugin from running. A menu entry by itself is not proof that translation is active. If the plugin reports a failed reload, finish pending work and restart Claude Code.

[Files and privacy](../README.md#files-network-and-privacy) · [Remove](../README.md#uninstall) · [MIT](../LICENSE)
