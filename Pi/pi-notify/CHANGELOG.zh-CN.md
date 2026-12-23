# 更新日志

[English](./CHANGELOG.md) | 简体中文

## 0.1.0 — 2026-12-24

`@orbit-labs-ai/pi-notify` 首次公开发布，适用于 macOS。

### 新增

- Pi 完成一轮对话、等待你输入时，Pi Notify 会发出通知。包中已包含 `pi-notify` 命令行工具，Pi 无需通过 `PATH` 查找它。
- `/notify` 在 Pi 中打开设置。用 `/notify test` 检查能否收到通知，`/notify off` 暂停提醒，`/notify on` 恢复提醒。该命令还支持 `set`、`reset`、`update`、`uninstall` 和 `help`，并提供补全。
- 在 `~/.pi/agent/pi-notify/config.json` 中，可开关提醒（`alert.enabled`），选择横幅、对话框、两者同时显示或仅播放声音（`alert.mode`），设置提示音或静音（`alert.sound`），并调整对话框停留时间（`dialog.seconds`）。终端响铃（`alert.bell`）和每日更新检查（`update.check`）默认关闭。
- 新增可复用的桌面通知适配器。

### 修复

- 通知失败时，Pi 只显示一句简短的警告，不带命令行工具自身的前缀。
- 桌面通知模块只读取每个输入字段一次。读取失败时不透露原始错误；若宿主在创建通知期间已释放通知模块，则立即关闭该通知。
