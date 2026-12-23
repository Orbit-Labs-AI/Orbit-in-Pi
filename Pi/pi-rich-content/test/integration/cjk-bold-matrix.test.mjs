import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { tui, piVersion, plainTheme } from "../support/host.mjs";

const theme = { ...plainTheme, bold: (text) => `\x01${text}\x02`, italic: (text) => `\x03${text}\x04` };
const context = { messageType: "assistant", isStreaming: false, availableWidth: 100 };
const CASES = [
  "中文**加粗**中文",
  "**“引用”**正文",
  "这是**bold**文本",
  "**加粗：**说明",
  "（**括号**）",
  "**注意：**请先**备份**数据",
  "**优点：**速度快，**缺点：**内存高",
  "这是**“引用”**和**普通**加粗",
  "**加粗*斜体*加粗**中文",
  "**“加粗*斜体*”**正文",
  "***粗斜***中文",
  "中文***“粗斜”***中文",
  "**`code`：**说明",
  "使用**`npm install`**命令",
  "**[链接](https://x.y)：**说明",
  "访问**https://example.com**获取",
  "1. **步骤一：**安装依赖\n2. **步骤二：**运行",
  "| 列 | 值 |\n|---|---|\n| **名称：**值 | **“A”**b |",
  "> **提示：**内容",
  "## **标题：**内容",
  "**加粗。**后文",
  "他说**“你好”**，然后离开",
  "**重要提示（必读）：**请仔细阅读",
  "「**引用**」と",
  "**太好了！**我们",
  "**Note:**中文",
  "**a**b**“c”**d",
  "**公式 $x^2$：**说明",
  "这是*“斜体”*文本",
  "**加粗**：说明**“引用”**结尾",
  "- **结论：**通过\n  - **原因：**测试**“全部”**通过",
  "**v1.2.3：**发布",
  "**100%**完成",
  "价格**￥100**元",
  "**中文**English**中文**",
  "第一点：**“数据”**很重要；第二点：**模型**也重要。",
  "**粗体**和*斜体*以及~~删除~~",
  "__下划线粗__中文",
  "中文__“下划线”__中文",
  "**完成✅**说明",
  "**✅ 完成：**说明",
  "中文**“Hello”**English",
  "**“Hello”**中文",
  "使用**“rg”**搜索",
  "**参数 `--force`：**强制",
  "**外层*内层*：**说明",
  "~~**删除：**~~说明",
  "**函数（function）**是",
  "这是**（注释）**内容",
  "これは**「重要」**です",
  "这是__“重点”__内容",
  "**提示**：参见**附录A**。",
  "**注意**——不要这样做",
  "**注意——**不要",
  "**1）**第一项",
  "**①**第一",
  "数字**１２３**全角",
  "**A：**B",
  "**说明**:正文",
  "用户输入**`/rich copy`**后",
  "**[文档](https://a.b/c)**中文",
  "**粗体**…省略",
  "**粗体…**省略",
  "“**引号内粗**”外",
  "**粗**\n**粗2：**正文",
  "（**注**：见下文）",
  "**问题 1：**为什么？**回答：**因为",
  "*斜体：*中文",
  "***重点：***内容",
  "**重点**、**次重点**、**一般**",
  "<b>HTML粗</b>中文",
  "中文<strong>粗</strong>中文",
  "**含<br>换行：**内容",
  "**H<sub>2</sub>O：**水",
  "**$x$：**说明",
  "**x²：**说明",
  "**🚀 发布：**v1",
  "**C++：**语言",
  "**C#：**语言",
];

function render(rich, source) {
  const adapter = rich
    ? installAdapter(tui, piVersion, {
        enabled: () => true,
        images: () => false,
        placeholders: () => false,
        foreground: () => "#ffffff",
        math: () => undefined,
        warn: () => {},
      })
    : undefined;
  try {
    const options = adapter ? { transform: (value) => adapter.transform(value, context) } : {};
    const text = new tui.Markdown(source, 0, 0, theme, undefined, options)
      .render(100)
      .map((line) => strip(line).trimEnd())
      .join("\n");
    return {
      bold: [...text.matchAll(/\x01([^\x02]*)\x02/g)].map((match) => match[1].trim()),
      literal: /\*\*|__/.test(text.replace(/\x01[^\x02]*\x02/g, "")),
    };
  } finally {
    adapter?.dispose();
  }
}

test("rich rendering bolds exactly the spans Pi's own CJK-friendly parser bolds", (t) => {
  const caps = tui.getCapabilities();
  tui.setCapabilities({ ...caps, hyperlinks: true });
  t.after(() => tui.setCapabilities(caps));
  for (const source of CASES) {
    const native = render(false, source);
    const rich = render(true, source);
    if (source.includes("<")) {
      assert.ok(rich.bold.length > 0, `HTML bold renders: ${source}`);
      continue;
    }
    assert.deepEqual(rich, native, source);
  }
});

test("label artifacts that no parser bolds are recovered", () => {
  for (const [source, label] of [
    ["**已验证： **TypeScript 检查通过。", "已验证："],
    ["**说明： ** 后续文字", "说明："],
    ["**结论： **Passed", "结论："],
  ]) {
    assert.equal(render(false, source).literal, true, source);
    const rich = render(true, source);
    assert.deepEqual(rich.bold, [label], source);
    assert.equal(rich.literal, false, source);
  }
});
