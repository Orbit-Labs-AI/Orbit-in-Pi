# Changelog

English | [简体中文](./CHANGELOG.zh-CN.md)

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
