import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createTranslationCard } from "../pi/card.mjs";

let sdkPath = process.env.PI_SDK_PATH;
if (!sdkPath) {
  try {
    const root = join(homedir(), ".pi/agent/install");
    const version = readFileSync(join(root, "current-version"), "utf8").trim();
    sdkPath = join(root, "releases", version, "node_modules/@earendil-works/pi-coding-agent/dist/index.js");
  } catch {
    /* The structural tests below need no Pi installation. */
  }
}

// Stand-ins that record what the card draws, so its content can be checked
// without a terminal or an installed Pi.
class Box {
  constructor(paddingX, paddingY, bg) {
    Object.assign(this, { paddingX, paddingY, bg, children: [] });
  }
  addChild(child) {
    this.children.push(child);
  }
}
class Text {
  constructor(text) {
    Object.assign(this, { kind: "text", text });
  }
}
class Spacer {
  constructor() {
    this.kind = "spacer";
  }
}
class Markdown {
  constructor(text, paddingX, paddingY, theme, style, options) {
    Object.assign(this, { kind: "markdown", text, theme, style, options });
  }
}
const markdownTheme = { name: "pi markdown theme" };
const theme = { fg: (color, text) => `<${color}>${text}`, bg: (color, text) => `[${color}]${text}` };
const card = (data, options) =>
  createTranslationCard(data, options, theme, { Box, Text, Spacer, Markdown, markdownTheme });
const drawn = (box) => box.children.map((child) => (child.kind === "spacer" ? "" : child.text)).join("\n");
const PROMPT = { preserveOrderedListMarkers: true, preserveBackslashEscapes: true };

const prompt = {
  original: "请阅读 [说明](https://example.com/a_b) 并检查 `src/app.ts`",
  translated: "Read [the guide](https://example.com/a_b) and check `src/app.ts`",
  submitted:
    "Read [the guide](https://example.com/a_b) and check `src/app.ts`\n\nUse English for intermediate reasoning.",
  model: "local/test",
  thinkingLevel: "medium",
  requestId: "req-1",
  traceFile: "/tmp/journal.jsonl",
};
const answer = {
  direction: "output",
  original: "Done. See [the guide](https://example.com/a_b).",
  translated: "已完成。见 [说明](https://example.com/a_b)。",
  model: "local/test",
  requestId: "req-2",
};

test("a translated prompt's card holds only the Chinese original, as a prompt is drawn", () => {
  for (const expanded of [false, true]) {
    const box = card(prompt, { expanded });
    assert.equal(box.bg("line"), "[customMessageBg]line");
    assert.deepEqual(
      box.children.slice(0, 2).map((child) => child.kind),
      ["text", "markdown"],
    );
    assert.equal(box.children[0].text, "<dim>Translator · Input · original · display only");
    assert.equal(box.children[1].text, prompt.original);
    assert.deepEqual(box.children[1].options, PROMPT, "Ordered list markers and backslashes stay as typed");
    assert.equal(box.children[1].theme, markdownTheme, "Pi's own Markdown theme");
    const text = drawn(box);
    assert.ok(!text.includes("Read [the guide]"), "The English sent is the user message before the card");
    assert.ok(!text.includes("Use English for intermediate reasoning"), "So is the appended instruction");
    assert.ok(!/Original prompt|English translation|Appended instruction/u.test(text));
  }
});

test("an answer's card holds only the Chinese translation, as an answer is drawn", () => {
  const box = card(answer, { output: true });
  assert.deepEqual(
    box.children.map((child) => child.kind),
    ["text", "markdown"],
  );
  assert.equal(box.children[0].text, "<dim>Translator · Output · display only");
  assert.equal(box.children[1].text, answer.translated);
  assert.equal(box.children[1].options, undefined, "Default Markdown, like the answer above it");
  assert.ok(!drawn(box).includes("Done."), "The English answer is right above the card");
});

test("a blocked prompt shows why and the original, which no transcript row holds", () => {
  const box = card(
    {
      original: "这个输入绝不能进入主对话。",
      error: "Prompt NOT sent: Translator changed, omitted, or duplicated protected literals",
    },
    {},
  );
  assert.deepEqual(
    box.children.map((child) => child.kind),
    ["text", "text", "spacer", "markdown"],
  );
  assert.equal(box.children[0].text, "<warning>Translator · Input · prompt not sent");
  assert.equal(
    box.children[1].text,
    "<warning>Prompt NOT sent: Translator changed, omitted, or duplicated protected literals",
  );
  assert.equal(box.children[3].text, "这个输入绝不能进入主对话。");
  assert.deepEqual(box.children[3].options, PROMPT);
});

test("a failed answer translation shows only the warning: the answer itself is kept above", () => {
  const box = card(
    {
      direction: "output",
      original: "Done.",
      error: "Output translation unavailable: timeout. Original answer retained.",
    },
    { output: true },
  );
  assert.deepEqual(
    box.children.map((child) => child.text),
    [
      "<warning>Translator · Output · display only",
      "<warning>Output translation unavailable: timeout. Original answer retained.",
    ],
  );
});

test("model and trace details appear only when the card is expanded", () => {
  assert.ok(
    !/Translator: |Trace ID|Local trace|Reused/u.test(drawn(card({ ...prompt, reused: true }, { expanded: false }))),
  );
  const box = card({ ...prompt, reused: true }, { expanded: true });
  assert.deepEqual(
    box.children.slice(2).map((child) => (child.kind === "spacer" ? "" : child.text)),
    [
      "",
      "<dim>Reused from history: no model call",
      "<dim>Translator: local/test · thinking medium",
      "<dim>Trace ID: req-1",
      "<dim>Local trace: /tmp/journal.jsonl",
    ],
  );
  assert.deepEqual(
    card({ original: "旧的输入", translated: "Old input" }, { expanded: true }).children.length,
    2,
    "A legacy entry without details adds nothing",
  );
});

test("control characters in stored text are made visible, never sent to the terminal", () => {
  const box = card({ original: "请检查\u001b[31m红色\r\n下一行", error: "Prompt NOT sent: \u0007" }, {});
  assert.equal(box.children[1].text, "<warning>Prompt NOT sent: �");
  assert.equal(box.children[3].text, "请检查�[31m红色\n下一行");
  assert.equal(card(undefined, { output: true }).children[0].text, "<warning>Translator record unavailable");
});

test(
  "real Pi TUI: both cards render Markdown on the full-width card background",
  {
    skip: !sdkPath && "Pi SDK not installed; set PI_SDK_PATH to render with Pi's components",
  },
  async () => {
    const sdkUrl = pathToFileURL(sdkPath);
    const sdk = await import(sdkUrl.href);
    const { Box, Text, Spacer, Markdown, visibleWidth } = await import(
      new URL("../../pi-tui/dist/index.js", sdkUrl).href
    );
    sdk.initTheme("dark");
    const piTheme = globalThis[Symbol.for("@earendil-works/pi-coding-agent:theme")];
    const render = (data, output, width = 60) =>
      createTranslationCard(data, { output }, piTheme, {
        Box,
        Text,
        Spacer,
        Markdown,
        markdownTheme: sdk.getMarkdownTheme(),
      }).render(width);
    // Visible text only: a terminal with hyperlinks carries a link's URL inside an OSC 8 sequence.
    const plain = (lines) =>
      lines.map((line) => line.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;:]*[A-Za-z]/gu, "")).join("\n");
    const linked = (lines, url) => lines.some((line) => line.includes(url));
    const original =
      "请阅读 [安装说明](https://example.com/docs/install_guide.md)，检查 **配置** 和 `~/.agents/hooks/translator`：\n\n3) 运行 `npm test`\n4) 查看 C:\\Work\\示例\\报告.md 和 \\*星号\\*";
    const translated =
      "已完成。见 [文档](https://example.com/a_b_c) 和 `src/app.ts`。\n\n```js\nconst label = '中文';\n```\n\n- 第一项\n- 第二项";
    for (const [lines, kept, gone, url] of [
      [
        render({ original, translated: "Read the installation guide." }, false),
        ["安装说明", "配置", "~/.agents/hooks/translator", "3) 运行 npm test", "C:\\Work\\示例\\报告.md", "\\*星号\\*"],
        ["**配置", "`", "](", "Read the installation guide."],
        "https://example.com/docs/install_guide.md",
      ],
      [
        render({ direction: "output", original: "Done. See the docs.", translated }, true),
        ["文档", "src/app.ts", "const label = '中文';", "- 第一项", "- 第二项"],
        ["](", "`src", "Done. See the docs."],
        "https://example.com/a_b_c",
      ],
    ]) {
      const text = plain(lines);
      assert.ok(linked(lines, url), `${url} is drawn or carried by the link`);
      for (const value of kept) assert.ok(text.includes(value), `${value} is drawn`);
      for (const value of gone) assert.ok(!text.includes(value), `${value} is not drawn`);
      for (const line of lines) {
        assert.equal(visibleWidth(line), 60, "Every line fills the card's width");
        assert.match(line, /^\x1b\[48;[0-9;]+m/u, "The card background starts every line");
        assert.doesNotMatch(line.slice(0, -5), /\x1b\[0?m|\x1b\[49m/u, "No style reset ends the background early");
      }
    }
  },
);
