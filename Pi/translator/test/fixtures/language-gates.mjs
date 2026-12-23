// Synthetic document delivery, not a copied prompt, answer, path or session log.
export const CHINESE_ARTIFACT_ANSWER = [
  "# 交付说明",
  "已完成接口指南，并附架构图和请求流程图。",
  "",
  "- **[阅读 HTML](./接口指南.html)**：内嵌 SVG，可离线浏览。",
  "- **[查看 Markdown](./接口指南.md)**：已插入 PNG 图表。",
  "- **[下载资料包](./guide.zip)**：包含 Mermaid 源文件和渲染脚本。",
  "",
  "| 图表 | SVG 矢量图 | PNG 位图 |",
  "| --- | --- | --- |",
  "| 架构图 | [查看 SVG](./assets/topology.svg) | [查看 PNG](./assets/topology.png) |",
  "| 流程图 | [查看 SVG](./assets/flow.svg) | [查看 PNG](./assets/flow.png) |",
  "",
  "图表采用统一配色，已检查文字显示与连线。",
].join("\n");

export const CHINESE_STORAGE_ANSWER = [
  "## 文件归档已完成",
  "文件位于 iCloud Downloads，附 Mermaid 图源。",
  "",
  "[打开指南](</tmp/offline-fixture/Cloud Files/Downloads/说明.html>)",
  "",
  "| 项目 | 结果 |",
  "| --- | --- |",
  "| Token 用量 | 本次没有额外请求 |",
  "| 文件校验 | 全部通过 |",
].join("\n");

export const ENGLISH_ARTIFACT_PROMPT = 'Read [Markdown](./资料/说明.md "中文标题") and render the Mermaid diagram.';
