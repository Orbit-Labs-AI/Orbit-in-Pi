# Translator

English | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![npm](https://img.shields.io/npm/v/@orbit-labs-ai/translator?logo=npm&label=npm)](https://www.npmjs.com/package/@orbit-labs-ai/translator)
[![Pi Package](https://img.shields.io/badge/Pi-package-0F172A)](https://pi.dev/packages/@orbit-labs-ai/translator)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

Write in Chinese and send an English prompt to Pi or Claude Code. Turn on **Output** to read a Simplified Chinese translation under each English answer. The original answer stays in the conversation; the translation is just for you.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/screen.dark.png">
  <img alt="Pi shows the English question, the Chinese original, a command to run one test file and its Chinese explanation" src="./assets/screen.light.png" width="840">
</picture>

```sh
pi install npm:@orbit-labs-ai/translator
```

## Install

### Pi

Use the command above, then run `/reload` and `/translator status` in Pi. You need macOS or Linux, Node.js 22.19 or later, and Pi 1.8.0 or later with a working model. If you installed all of Orbit in Pi, Translator is already included. Load it only once.

To update, run `pi update npm:@orbit-labs-ai/translator` in a shell, then `/reload` in every open Pi window; your settings and history stay. If Translator came with Orbit in Pi, update the bundle: `pi update npm:@orbit-labs-ai/orbit-in-pi`. If the package is pinned, Pi skips it. Use `pi install npm:@orbit-labs-ai/translator@VERSION` with the new version in place of `VERSION` (use `orbit-in-pi` for the bundle and add `--local` for a project install).

### Claude Code

Claude Code 2.1.334 or later can translate with your Claude session model. Pi is optional.

```sh
npm install -g @orbit-labs-ai/translator@latest
translator install --agent claude
```

Restart Claude Code and run `/translator status`. This installs the Claude plugin and a shell command without registering another copy in Pi. To update, repeat the first command and restart. See [other installation options](./docs/installation.md) for source installs, custom directories and moving old data.

## Use it

1. Type “如何只运行 `parser.test.mjs`？”. The model gets “How can I run just `parser.test.mjs`?” and you can still see what you typed. The file name stays intact.
2. Run `/translator output on` to see Chinese below future English answers, as in the screenshot. To ask the main model to answer in Chinese instead, use `/translator instruction on`.
3. Press Up to recall the original prompt. An exact repeat can reuse the translation, even in another session. Editing the text makes it a different prompt.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/conversation.en.dark.svg">
  <img alt="Your screen beside what the main model reads. Both have the English question and the English answer; the two Chinese cards of Translator are only on your screen." src="./assets/conversation.en.light.svg" width="840">
</picture>

Click the three switches below the input field of fullscreen Pi, or above the prompt of Claude Code. In Claude Code you can also use Ctrl+X, then Tab, then Enter. In Pi, press Ctrl+O to expand a translation card.

To cancel a translation, press `⌃⇧K` on macOS or `Ctrl+Alt+C` elsewhere in Pi. In Claude Code choose **Cancel translation** or press `4` in the settings pane. Cancelling input stops the prompt from reaching the main chat. The translation provider may already have received the text and charged for it, and a local record may already exist. Cancelling output keeps the original answer. Neither changes the switches.

## Commands and settings

`/translator` opens the settings panel. Changes apply to the current Pi branch or Claude Code session, including when you resume it. They never switch the main model. For the first three commands, omit the value to toggle, or use `on`, `off`, `toggle` or `status`.

| Command | Pi shortcut (macOS · other) | What it does |
| --- | --- | --- |
| `/translator input` | `⌃⇧N · Ctrl+Alt+T` | Send Chinese prompts in English. Off sends what you typed. |
| `/translator instruction` | `⌃⇧L · Ctrl+Alt+L` | Ask for English reasoning and a Simplified Chinese answer on translated prompts only. |
| `/translator output` | `⌃⇧Y · Ctrl+Alt+Y` | Translate completed English answers for display, even with Input off. |
| `/translator model follow` | — | Use the session model. Replace `follow` with a Pi `provider/model` or a Claude alias or full model ID. |
| `/translator thinking medium` | — | Choose `low`, `medium`, `high`, `xhigh` or `max` for translation. Pi adjusts to model support. |
| `/translator status`, `/translator help` | — | Show current settings or command help. |
| `/translator usage` | — | Break down the translation tokens and costs already included in Pi's totals. |

### Defaults for new sessions

For npm installs, create or edit `~/.agents/translator/config.json`. You can start with just `{"outputEnabled": true}`. See the [full example](./config.example.json). A session setting overrides `hosts.pi` or `hosts.claude`, which override the common settings below.

| Key | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Translate Chinese input. |
| `appendLanguageInstruction` | `false` | Add the language instruction to translated or reused prompts. |
| `outputEnabled` | `false` | Display Chinese translations of answers. |
| `cacheEnabled` | `true` | Reuse exact input translations. Off does not erase old records. |
| `provider` | `null` | Pi provider. Set or clear together with `model`. |
| `model` | `null` | Pi translation model. Both values null follow the session, or Pi's default outside Pi. |
| `claudeBackend` | `native` | Use Claude Code directly, or `pi` for a separate Pi process. |
| `claudeModel` | `null` | Native Claude model alias or ID. A null value follows the session. |
| `thinkingLevel` | `medium` | Translation effort, independent of the main conversation. |
| `timeoutMs` | `null` | No deadline, or 1 to 120000 milliseconds per attempt. |

With the global shell command, `translator --host pi output on` changes the Pi default. Use `translator --host pi output inherit` to follow the common setting again. These commands make no model calls.

### Pi shortcuts

Add `keys` at the top level of the config file, for example `{"keys":{"input":"ctrl+shift+j","output":"none"}}`, then run `/reload`. Use `none` to disable a shortcut. On macOS you don't need to set Option to act as Alt. If your terminal sends Ctrl+Shift as plain Ctrl, use a combination it can distinguish, the switches or the `/translator` commands.

| Key | Default | Action |
| --- | --- | --- |
| `keys.input` | `⌃⇧N · Ctrl+Alt+T` | Toggle Input. |
| `keys.instruction` | `⌃⇧L · Ctrl+Alt+L` | Toggle Instruction. |
| `keys.output` | `⌃⇧Y · Ctrl+Alt+Y` | Toggle Output. |
| `keys.cancel` | `⌃⇧K · Ctrl+Alt+C` | Cancel pending translations. |

## How it works

Translator checks the text locally. English-only prompts and Chinese inside code alone need no translation. For a new Chinese prompt it sends the prose, not the conversation or attachments, in a separate request. The main model gets the resulting English and any original attachments.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/literals.en.dark.svg">
  <img alt="Four steps: you type a Chinese prompt with src/parser.ts, the translation request carries the marker __PT_f7a1b02c_0__ instead, the marker comes back, and the main model gets the English prompt with the filename." src="./assets/literals.en.light.svg" width="840">
</picture>

Lines without Chinese prose, such as pasted code or logs, stay out of the translation request. Each run of these lines takes one marker. Use backticks for exact text within a line. Translator replaces recognized code, paths and links with markers and restores them only if each comes back once. If input translation fails, it blocks the prompt rather than silently sending the original. Output failures leave the answer unchanged.

## Files, network and privacy

Translation requests use the selected provider and may cost extra. **Display only** means the translation stays out of the main model's context, not that translation happens offline. Never rely on markers to hide secrets.

| Location | What stays there in plain text |
| --- | --- |
| Beside `config.json` | `history/input.jsonl` holds reusable prompt pairs. `claude-sessions/` holds Claude translation records. |
| Pi session folder | Session entries hold cards, settings and usage. `prompt-translations/` and `output-translations/` keep separate records. |
| Claude Code | The transcript keeps notices, the plugin store keeps session settings, and prompt history can contain your originals. |

`TRANSLATOR_CONFIG` moves the config and the data beside it. For in-memory translation records use Pi's `--no-session`, or both `TRANSLATOR_NO_PERSIST=1` and `--no-session-persistence` in Claude Code. The host's own history rules still apply. Removing a session or the plugin does not erase separate logs and caches.

## Limits

- The language check is a heuristic. Put ambiguous names and exact UI strings in backticks. A complete translation can still miss a nuance.
- Pi follows its `retry` settings for temporary provider errors. Each attempt and each part of a long answer can cost money. Pi's footer and Pi Metrics count reported usage once. Missing usage does not mean a request was free.
- Commands, tools and subagent messages do not all pass through the same hooks. See [Pi](./pi/README.md), [Claude Code](./claude-code/README.md) and the [architecture](./docs/architecture.md) for supported cases and limits.
- `TRANSLATOR_DISABLE=1` locks Input off, not Output. For an automated Pi process that needs no Translator hooks or records, use `TRANSLATOR_PI_BYPASS=1`.

## Uninstall

For a standalone Pi install, run `pi remove npm:@orbit-labs-ai/translator` and `/reload`. If you use the whole bundle, disable the extension with `pi config` rather than removing a different package.

For Claude Code, remove only the `~/.claude/skills/translator` link and restart. Follow the [link cleanup steps](./docs/installation.md#removing-a-linked-install) before `npm uninstall -g @orbit-labs-ai/translator`. Keep shared files while another host uses them.

[Changelog](./CHANGELOG.md) · [MIT license](./LICENSE)
