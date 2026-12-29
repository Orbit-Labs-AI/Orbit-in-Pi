import assert from "node:assert/strict";
import { test } from "node:test";
import { letters, paragraphsOf } from "../../src/documents/page/pdf-lines.mjs";

const SIZE = 10;
const widthOf = (text) =>
  [...text].reduce((sum, letter) => sum + (/[\u2e80-\uffef]/.test(letter) ? SIZE : SIZE / 2), 0);

/** The paragraphs of lines that stand below one another. One is a text or `[text, left, right]`, and `pitch` counts letters. */
function read(lines, pitch = 1.4) {
  const pieces = lines.map((line, i) => {
    const [text, left = 50, right = left + widthOf(text)] = [line].flat();
    const top = i * pitch * SIZE;
    return { text, left, right, top, bottom: top + SIZE, height: SIZE };
  });
  return paragraphsOf(pieces).map(({ text }) => text);
}
/** Lines set from one edge to the other, but for the last one. */
const justified = (lines, left = 50, right = 260) =>
  lines.map((text, i) => (i < lines.length - 1 ? [text, left, right] : [text, left]));

const CHINESE = [
  "队列认为这条订单还没有处理，于是交给下一",
  "个进程再写一遍。这个问题只在负载较高时",
  "出现，所以平时的测试没有发现它。",
];
const ENGLISH = [
  "The worker quits after the write and before",
  "the acknowledgement, so the queue hands",
  "the order on.",
];

test("lines the page ended are one text: a blank between words, none between Chinese letters", () => {
  assert.deepEqual(read(justified(CHINESE)), [CHINESE.join("")]);
  assert.deepEqual(read(justified(ENGLISH)), [ENGLISH.join(" ")]);
  assert.deepEqual(read(ENGLISH), [ENGLISH.join(" ")], "not justified");
  const marks = ["他说：“订单已经写了两次”", "然后就停了，见下文的“引号”", "也在这里。"];
  assert.deepEqual(read(justified(marks, 50, 190)), [marks.join("")]);
  const parts = ["The state is well-", "known, and the hy\u00ad", "phen is gone."];
  assert.deepEqual(read(justified(parts, 50, 150)), ["The state is well-known, and the hyphen is gone."]);
});

test("lines somebody ended stay lines, below a paragraph or alone on their page", async (t) => {
  const alone = {
    "a list": ["一、总则", "二、部门职责与分工", "三、附则"],
    "entries of the same length": ["组织架构", "规章制度", "工作流程"],
    "aligned code": ["document.querySelector('a').hidden=true;", "document.querySelector('b').hidden=true;"],
    "a poem": ["床前明月光，", "疑是地上霜。", "举头望明月，", "低头思故乡。"],
    "an address": ["Dr. Ada Example", "Example Street 12", "12345 Berlin", "Germany"],
    contents: ["4.1 一般符号 . . . 41", "4.2 指数、上下标 . 41", "4.3 分式 . . . . . 42"],
  };
  // How wide a page of nothing but code is, nobody can tell.
  const code = ["\\documentclass{article}", "\\begin{document}", "Hello from \\LaTeX{}.", "\\end{document}"];
  for (const [name, lines] of Object.entries(alone))
    await t.test(name, () => assert.equal(read(lines).join("\n"), lines.join("\n")));
  for (const [name, lines] of Object.entries({ ...alone, code }))
    await t.test(name + " below a paragraph", () => {
      const all = read([...justified(CHINESE), ["", 50], ...lines]);
      assert.equal(all.join("\n"), [CHINESE.join(""), ...lines].join("\n"));
    });
  const contents = [
    ["4.1 一般符号 . . . . . . . . . . . . . . . . 41", 50, 295],
    ["4.2 指数、上下标 . . . . . . . . . . . . . 41", 50, 295],
  ];
  assert.equal(read(contents).join("\n"), contents.map(([text]) => text).join("\n"));
  const row = (y, name, count) => [
    { text: name, left: 50, right: 50 + widthOf(name), top: y, bottom: y + SIZE, height: SIZE },
    { text: count, left: 115, right: 135, top: y, bottom: y + SIZE, height: SIZE },
  ];
  const table = [...row(0, "North side", "42"), ...row(14, "The south", "1023"), ...row(28, "All of it", "1065")];
  assert.deepEqual(
    paragraphsOf(table).map(({ text }) => text),
    ["North side 42\nThe south 1023\nAll of it 1065"],
  );
});

test("aligned equations, diagram labels and credits on slides are still separate lines", () => {
  const equations = [
    ["P(t) = sin(t)", 125, 280],
    ["P(t + 1) = cos(t)", 115, 280],
  ];
  assert.equal(read(equations).join("\n"), "P(t) = sin(t)\nP(t + 1) = cos(t)");
  const labels = [
    ["Person", 50, 103],
    ["Hammer", 50, 118],
    ["", 50],
    ["Another label", 50, 123],
  ];
  assert.equal(read(labels).join("\n"), "Person\nHammer\nAnother label");
  const credits = ["Top left:", "Photograph of the Lunar New Year parade by L. Wang", "Photo by A. Chen"];
  assert.equal(read(credits).join("\n"), credits.join("\n"));
});

test("a hyphen at a deliberate line end does not take the next entry along", () => {
  const rows = [
    ["See also: batch A-", 50, 270],
    ["1. Processing", 50, 160],
  ];
  assert.equal(read(rows).join("\n"), "See also: batch A-\n1. Processing");
});

test("each column has an edge of its own", () => {
  const [left, right] = [justified(CHINESE), justified(ENGLISH, 300, 520)];
  const place = (lines) =>
    lines.map(([text, from, to = from + widthOf(text)], i) => {
      const top = i * 14;
      return { text, left: from, right: to, top, bottom: top + SIZE, height: SIZE };
    });
  assert.deepEqual(
    paragraphsOf([...place(left), ...place(right)]).map(({ text }) => text),
    [CHINESE.join(""), ENGLISH.join(" ")],
  );
});

test("a paragraph with room between its lines is one, and the next one begins with its indentation", () => {
  const [first, ...rest] = justified(CHINESE);
  const paragraph = [[first[0].slice(2), 70, 260], ...rest];
  assert.deepEqual(read([...paragraph, ...paragraph, "（一）总则", "（二）职责"], 2.2), [
    CHINESE.join("").slice(2),
    CHINESE.join("").slice(2),
    "（一）总则",
    "（二）职责",
  ]);
});

test("the lines of an entry hang below its text, and the next entry is a line of its own", () => {
  const entry = [
    ["• 队列认为这条订单还没有处理，于是交给", 50, 260],
    ["下一个进程再写一遍。", 60],
  ];
  const text = "• 队列认为这条订单还没有处理，于是交给下一个进程再写一遍。";
  assert.deepEqual(
    read([...justified(CHINESE), ...entry, ...entry]).join("\n"),
    [CHINESE.join(""), text, text].join("\n"),
  );
});

test("a line stretched to the edge has no blanks between its Chinese letters, a title keeps its own", () => {
  const [line] = read(["窄 栏 里 的 “ 每 一 行 ” 只 有 十 几 个 字 ， 订 单 A-1024 除 外 。"]);
  assert.equal(line, "窄栏里的“每一行”只有十几个字，订单 A-1024 除外。");
  assert.deepEqual(read(["第一章 总则"]), ["第一章 总则"]);
  assert.deepEqual(read(["단어 사이에 띄어쓰기가 있다"]), ["단어 사이에 띄어쓰기가 있다"]);
});

test("the radicals Chrome and macOS write are the letters they look like", () => {
  assert.equal(letters("⼀⾏写⼊，⻚⾯⻅⻓⻋⻢"), "一行写入，页面见长车马");
  assert.deepEqual(read(["⼯作进程在写⼊之后退出"]), ["工作进程在写入之后退出"]);
});

test("letters and marks that are set into one another are one line", () => {
  const at = (text, left, right, top = 0, height = SIZE) => ({ text, left, right, top, bottom: top + height, height });
  const pieces = [at("“引号”", 50, 90), at("（见 L", 85, 115), at("A", 111, 116, 1, 7), at("TEX）", 114, 140)];
  assert.deepEqual(
    paragraphsOf(pieces).map(({ text }) => text),
    ["“引号”（见 LATEX）"],
  );
});
