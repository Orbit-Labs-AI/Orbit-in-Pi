# Other ways to install Translator

Use the [main guide](../README.md) for a standalone Pi package or a Claude Code install. Never register the same Pi extension twice. In particular, the Orbit in Pi bundle, the individual Pi package and the link installer are alternatives.

## Local links

From a stable checkout, run `./install.sh --dry-run` in `Pi/translator`. From a global npm install, use `translator install --dry-run`. Read the plan, then repeat without `--dry-run`. The installer checks the selected programs on your machine and does not download them. Do not use `npx`: its cache can disappear while the links are still in use.

| Option | Effect |
| --- | --- |
| `--agent pi`, `--agent claude`, `--agent both` | Select the hosts. Without a choice, install for the only host found or ask if both are available. |
| `--yes` | Choose both when both are available. |
| `--pi-dir PATH` | Use this directory instead of `PI_CODING_AGENT_DIR` or `~/.pi/agent`. |
| `--claude-dir PATH` | Use this directory instead of `CLAUDE_CONFIG_DIR` or `~/.claude`. |

The installer links `~/.agents/hooks/translator` to the package and `~/.local/bin/translator` to its shell command. For Pi it registers `pi/index.ts` in `settings.json`, replacing an older `pi.ts` registration. For Claude Code it links `skills/translator` to `claude-code`. Keep the package in place.

Existing preferences are kept. A missing config starts from [config.example.json](../config.example.json). Before changing Pi settings the installer makes a `settings.json.translator.bak.*` backup. It refuses to replace conflicting links or unreadable settings. If it reports a conflict, check the target before changing anything. Close other settings editors before trying again.

## Moving an installation

Finish or cancel translations first. Check the package location and the active config with `translator status`. Keep a backup of your config and any records you need.

- A source checkout keeps `config.json`, `history/` and `claude-sessions/` beside the source. Git does not move these ignored files. When moving to `Pi/translator`, move them with the source and update any link or manual registration that still points to the old directory.
- Under `node_modules`, data lives in `~/.agents/translator/`. When switching from a clone, move the data there without overwriting existing files, or point `TRANSLATOR_CONFIG` at your existing config in every host.
- When changing npm prefixes or Node installations, check the target of `~/.agents/hooks/translator`. Remove only the obsolete link and repeat the installer from the new prefix. Use `/reload` in Pi and restart Claude Code.
- From Translator `0.7.5` or earlier in Pi: Pi does not offer a lower version number as an update. Run `pi remove npm:@orbit-labs-ai/translator`, install the package again and use `/reload`. Settings and history stay.
- From the old `prompt-translate` package, first remove only its registrations and links. Rename `AGENT_TRANSLATE_` environment variables to `TRANSLATOR_` and move existing data to the new directory. The [rename notes](../CHANGELOG.md#061--2026-10-09) list the old names.

## Shell commands and automation

`translator --host claude status` shows the defaults for Claude Code, not changes made in a running session. Without `--host`, changes affect common defaults. `model follow` explicitly follows the host model; `model inherit` removes the override. `reset all` removes known defaults only in the selected scope. See `translator --help` for the other settings.

For a one-off translation, from the package directory:

```sh
printf '%s' '请检查代码。' | node cli.mjs --json
```

This uses Pi without tools, extensions or a saved session. `TRANSLATOR_PI` selects the executable. The command neither adds a language instruction nor stores translation history. Plain mode prints the prompt to stdout and previews translations on stderr. In JSON mode check both the exit code and `status` before using `text`. Failure exits nonzero with no text to send.

`node import-history.mjs` copies usable prompt translations from `~/.pi/agent/sessions` into the cache, leaving sessions intact. Pass a sessions directory as the first argument to use another location.

## Removing a linked install

1. If the installer registered Pi, remove just its extension entry from `settings.json`. Do not restore an old backup over later settings. Reload Pi.
2. If it registered Claude Code, verify that `skills/translator` is a link to this package, remove just that link and restart Claude Code.
3. Once no host needs them, remove the `~/.local/bin/translator` and `~/.agents/hooks/translator` links. Uninstall the global npm package if applicable.
4. These steps leave translation data on disk. Review the [files and privacy guide](../README.md#files-network-and-privacy) before deleting records.
