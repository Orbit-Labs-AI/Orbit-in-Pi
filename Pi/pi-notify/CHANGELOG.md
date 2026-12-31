# Changelog

English | [简体中文](./CHANGELOG.zh-CN.md)

## 0.1.13 — 2027-01-01

- Only the version number changed to match the bundle.

## 0.1.12 — 2026-12-29

- Only the version number changed to match the bundle.

## 0.1.11 — 2026-12-29

- **Subagents stay silent,** also those that Rex starts. An alert now always means that Pi waits for you.
- **Alerts follow the settings of every window.** If you switched them off in another Pi window, this one notices before its next alert.
- **An alert that has become pointless ends.** When you start a run or switch alerts off, a sound or dialog that is still open closes. `/notify test` is not affected.
- Pi takes your next message while the dialog of a `/notify test` is open. It used to wait until the dialog closed.
- On Linux and Windows, where only the terminal bell works, Orbit in Pi no longer shows a warning after every answer.

### Shared by the Orbit plugins

- **Settings at every window size.** `/notify settings` and `/notify help` fit any window from 32 columns by 10 rows up, by keys, mouse or touch. Enter or a tap switches a setting or lists its choices, `→` explains it and shows its full value, and a value you have to type comes into the input field with its command. A choice that is cut off opens in full before you can take it.
- **Updates.** Before you agree, the update command shows highlights for each plugin and offers **All notes** (`v`) for a long release. The first new session after an update shows what changed since your last version, once, whether you used `/notify update`, `pi update` or `pi install` with a version. `/notify update` also updates a second copy, such as one for a project, leaves a newer one alone, and says what it did after Pi has reloaded. In Orbit in Pi, `update.check` now looks for a newer bundle; it did nothing there before. If you pin several plugins to the same new version, their shared notes appear once.
- **Uninstalling.** If Pi Notify is installed on its own and in Orbit in Pi, `/notify uninstall` removes only the copy in use and leaves settings and data to the other. A copy loaded from a folder or with `pi -e` no longer removes the npm installation of the same name. On a short screen you can read the question to its end, as that of an update, before Enter agrees.
- **Faster start.** The npm package now contains compiled JavaScript, so Pi starts and reloads faster, above all the first time after an installation.

## 0.1.0 — 2026-12-24

First public release of `@orbit-labs-ai/pi-notify` for macOS.

### Added

- Pi Notify sends a notification when Pi finishes a turn and waits for you. The package includes the `pi-notify` command-line tool, so Pi does not need it on your `PATH`.
- `/notify` opens the settings in Pi. Use `/notify test` to check delivery, `/notify off` to silence alerts and `/notify on` to resume them. The command also supports `set`, `reset`, `update`, `uninstall` and `help`, with completion.
- In `~/.pi/agent/pi-notify/config.json`, turn alerts on or off (`alert.enabled`), choose a banner, a dialog, both or sound alone (`alert.mode`), set the sound or mute it (`alert.sound`) and set how long dialogs stay open (`dialog.seconds`). The terminal bell (`alert.bell`) and daily update checks (`update.check`) are off by default.
- Added a reusable desktop notification adapter.

### Fixed

- If a notification fails, Pi shows one short warning without the command-line tool’s prefix.
- The desktop notifier reads each field once and reports unreadable fields without exposing the underlying error. If the host disposes of the notifier while creating a notification, the notification closes immediately.
