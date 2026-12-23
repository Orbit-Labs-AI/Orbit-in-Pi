---
name: translator
description: "Translator settings: Input, Instruction, Output, model and thinking"
argument-hint: "[status|help|input|instruction|output|model|thinking]"
disable-model-invocation: true
---

This file lists `/translator` in the slash-command menu before any hook runs, as the Claude Code desktop app's menu for a new session needs. The Translator mod answers `/translator` itself, so this text reaches a model only when Claude Code reads your skills but does not run the mod, for example with hooks disabled (`disableAllHooks`).

In that case, do not translate anything, change files or settings, or run tools. Reply with one short sentence: Translator is not running in this session, so `/translator` cannot show or change its settings; once hooks are allowed again, start a new session and run `/translator status`.
