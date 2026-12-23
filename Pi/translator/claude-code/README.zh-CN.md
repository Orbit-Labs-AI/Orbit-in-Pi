# 在 Claude Code 中使用 Translator

[English](./README.md) | 简体中文

Claude Code 默认用自己的模型翻译。安装、默认设置和三个开关见[主指南](../README.zh-CN.md#claude-code)。只选一种加载方式：如果 Claude 已通过 `skills/translator` 链接加载插件，请勿再加 `--plugin-dir`。

## 设置与取消

运行 `/translator` 打开会话设置面板。按 `1` 至 `3` 切换 Input、Instruction 和 Output。输入框上方的按钮没有数字快捷键。可以直接点击，也可以依次按 Ctrl+X、Tab、Enter。

翻译期间可选择 **Cancel translation**，或在已打开的面板中按 `4`。中断 Claude 会停止正在提交的问题的翻译，不会停止已完成回答的翻译。排队中的问题在 Claude 读取时才翻译。等待中文回答时可以继续工作。

## 选择模型

`/translator model sonnet` 指定原生翻译模型，`/translator model follow` 恢复跟随会话模型。也可以输入完整的模型 ID。提供商会在实际翻译时检查模型是否可用。

如果想改用单独配置的 Pi，把 `claudeBackend` 设为 `pi`，然后选择 Pi 的 `provider/model`，或用 `follow` 跟随 Pi 的默认模型。这不会改变 Claude 的主模型。如果自定义 `bridgePath`，它必须指向配套的 `claude-code/bridge.mjs`；留空则使用插件自带的进程脚本。

## 历史与显示

在终端中，按上、下方向键或 Ctrl+R 可以调出原文。原样发送调出的问题会复用已存译文，并按当前设置追加语言要求，即使自动缓存已关闭也是如此。改动过的问题走正常翻译流程。

如果 Claude 在输入历史中保存了英文，Translator 只还原与同一会话中时间相近的记录完全匹配的条目。调出带图问题时，英文可能短暂出现。桌面应用另有历史列表；重新打开对话后，部分较早的问题可能仍以英文调出。

按 Ctrl+O 查看对话记录中的通知。恢复会话时，只要能确认消息对应关系，就会根据翻译记录重新显示问题原文和中文回答。桌面应用在首条消息前可能不显示开关，可试用 `/translator status`。

## 委派任务与限制

Input 处理支持的子任务提示和发给已知本地子代理的消息，不处理同级会话之间的对话。Output 可在已完成的公开报告和选择题旁边显示中文，不会改变工具结果、按钮值或返回的决定。

安全模式、禁用钩子、工作区不受信任或组织策略都可能使插件无法运行。菜单中有命令，不等于翻译已启用。如果插件提示重新加载失败，请等手头的任务结束后重启 Claude Code。

[文件、网络与隐私](../README.zh-CN.md#文件网络与隐私) · [卸载](../README.zh-CN.md#卸载) · [MIT](../LICENSE)
