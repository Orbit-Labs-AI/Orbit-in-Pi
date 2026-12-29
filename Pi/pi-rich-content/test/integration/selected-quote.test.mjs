import assert from "node:assert/strict";
import { test } from "node:test";
import { AnswerParts } from "../../src/replies/answer-parts.ts";
import { ChatPassages, saidIn } from "../../src/replies/chat-passages.ts";
import { gistOf } from "../../src/replies/reply.ts";
import { answers } from "../support/answers.mjs";
import { answered } from "../support/chat.mjs";
import { sdk, styledTheme, tui } from "../support/host.mjs";
import { ANSWER } from "../support/replies.mjs";

/** A chat in which a drag gives what Pi copies and what is quoted. */
function chat(t, sources, options) {
  const shown = answered(t, sources, options);
  const events = { pressed: () => {}, made: () => {}, clicked: () => false };
  const passages = new ChatPassages(events, () => shown.screen);
  t.after(() => passages.dispose());
  return {
    ...shown,
    passages,
    drag(from, to) {
      shown.drag(from, to);
      const copied = shown.screen.getActiveSelectionText();
      return { copied, quote: passages.take() };
    },
  };
}

/** The first and the last cell of a text on the rows as a person reads them: the first one behind a cell, or a later one. */
function cells(rows, wanted, [left, top] = [0, 0]) {
  const [, text, count = "1"] = /^(.*?)(?: #(\d))?$/s.exec(wanted);
  let before = Number(count);
  for (const [y, row] of rows.entries())
    for (let at = row.indexOf(text); at >= 0; at = row.indexOf(text, at + 1)) {
      const x = tui.visibleWidth(row.slice(0, at));
      if (y < top || (y === top && x < left) || --before) continue;
      return [
        [x, y],
        [x + tui.visibleWidth(text) - 1, y],
      ];
    }
  return assert.fail(`${wanted} is not in\n${rows.join("\n")}`);
}

function select(chatOf, from, to = from, expected) {
  const rows = chatOf.rows();
  const [start] = cells(rows, from);
  const { copied, quote } = chatOf.drag(start, cells(rows, to === from ? to.replace(/ #\d$/, "") : to, start)[1]);
  if (copied.length <= 6000) {
    assert.equal(quote.text, expected ?? copied);
    assert.equal(letters(quote.text), letters(copied));
  }
  return quote;
}

const LONG = "One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen.";
test("whole blocks quote their own words and the same cell is found after reflow", (t) => {
  const source = [
    "# Report",
    "A **short** note.",
    "- First\n- Second",
    "> Quote.",
    "| A | B |\n|---|---|\n| East | " + LONG + " |",
    "~~" + "~js\n\tcall();\n~~~",
    "## More",
    "Yet more.",
    "# Next",
    "Other.",
  ].join("\n\n");
  const { passages, rows, terminal, screen } = chat(t, [source, "Another reply."], { columns: 40 });
  const { blocks } = passages;
  function at(needle) {
    const [[column, row]] = cells(rows(), needle);
    return blocks.at({ row, column });
  }
  const select = (needle) => blocks.quote(at(needle));
  assert.equal(select("short").text, "A short note.");
  assert.equal(select("Second").text, "• Second");
  assert.equal(select("Quote").text, "Quote.");
  assert.equal(select("call").text, "\tcall();");
  const cell = select("seven");
  assert.equal(cell.text, LONG);
  assert.equal(cell.source.place, "cell “B” of “East” under “Report”");
  assert.equal(blocks.words(blocks.step(at("East"), "left")), "East\t" + LONG);
  const section = select("Report");
  assert.match(section.text, /Report[^]*First[^]*Yet more\./);
  assert.doesNotMatch(section.text, /Next/);
  assert.equal(saidIn(select("Another")), 1001);
  for (const columns of [80, 160, 40]) {
    terminal.columns = columns;
    screen.renderNow(true);
    const { spans } = passages.find(cell.source.anchor);
    assert.equal(
      spans
        .map(({ letters }) => letters)
        .join("")
        .replace(/\s+/g, ""),
      LONG.replace(/\s+/g, ""),
    );
    assert.ok(passages.show(section.source.anchor));
  }
});

const CHINESE = "队列认为这条订单还没有处理，于是交给下一个进程再写一遍。这个问题只在负载较高时出现。";
const MIXED = "Read **the report** on [orders](https://example.org), call `retry()` and check $x^2$ before leaving.";
const WORDS = "Read the report on orders, call retry() and check $x^2$ before leaving.";
for (const columns of [40, 160])
  test(`Select keeps the answer's lines, not its margins or wraps, at ${columns} columns`, (t) => {
    const source = [
      "## A heading about orders that spans several lines in a narrow chat",
      CHINESE,
      MIXED + "  \n" + LONG,
      "- First\n  - Nested " + LONG + "\n- Last",
      "> " + CHINESE + "\n> " + LONG,
    ];
    const { passages, rows } = chat(t, source.join("\n\n"), { columns, margin: 2 });
    const { blocks } = passages;
    const at = (word) => {
      const [[column, row]] = cells(rows(), word);
      return blocks.spot({ row, column });
    };
    const quote = (block) => {
      const { text } = blocks.quote(block);
      assert.equal(blocks.words(block), text);
      return text;
    };
    const title = source[0].slice(3);
    const list = "• First\n  ◦ Nested " + LONG + "\n• Last";
    const lines = WORDS + "\n" + LONG;
    const said = CHINESE + "\n" + LONG;
    assert.equal(quote(at("队列")), CHINESE);
    assert.equal(quote(at("Read")), lines);
    assert.equal(gistOf(quote(at("Read"))), WORDS + " · " + LONG);
    assert.equal(quote(at("heading")), title);
    assert.equal(quote(at("Nested")), "  ◦ Nested " + LONG);
    assert.equal(quote(at("队列 #2")), said);
    assert.equal(quote(blocks.step(at("heading"), "left")), [title, CHINESE, lines, list, said].join("\n\n"));
  });

test("a title is quoted and named without the mark that is drawn for its level", (t) => {
  const source = "## 结论\n\n### 原因分析\n\n甲。\n\n#### · 细节\n\n乙。\n\n### 原因分析\n\n丙。";
  const { passages, rows, terminal, screen } = chat(t, source);
  for (const columns of [60, 14]) {
    terminal.columns = columns;
    screen.renderNow(true);
    const { blocks } = passages;
    const at = (word) => {
      const [[column, row]] = cells(rows(), word);
      return blocks.spot({ row, column });
    };
    const read = (word) => {
      const { source, text } = blocks.quote(at(word));
      return [text, source.place, blocks.name(at(word))];
    };
    assert.deepEqual(read("原因"), [
      "原因分析",
      "heading “原因分析” under “结论”, after “结论”",
      "结论 · heading “原因分析”",
    ]);
    assert.match(read("原因 #2")[1], /^heading “原因分析” under “结论”, after “乙。”$/);
    assert.deepEqual(read("· 细节")[0], "· 细节", "what somebody wrote stays");
    assert.deepEqual(read("甲。"), ["甲。", "paragraph under “原因分析”", "原因分析 · paragraph"]);
    const section = blocks.quote(blocks.step(at("原因 #2"), "left"));
    assert.equal(section.text, "原因分析\n\n丙。");
  }
});

test("a quote can wrap around code and a table without changing either", (t) => {
  const source = [LONG, "~~~js\n\tread();\n  write();\n~~~", "| Key | Value |\n| --- | --- |\n| A | B |", CHINESE]
    .join("\n\n")
    .split("\n")
    .map((line) => "> " + line)
    .join("\n");
  const {
    passages: { blocks },
  } = chat(t, source, { columns: 40 });
  assert.equal(
    blocks.words(blocks.first(0, 40)),
    [LONG, "\tread();\n  write();", "Key\tValue\nA\tB", CHINESE].join("\n\n"),
  );
});

test("Select keeps a blank at a wrap only if it was written, even in a task and a quotation", async (t) => {
  const joined = "注文番号".repeat(8) + "번호".repeat(8) + " 长订单" + "id_".repeat(30);
  for (const [source, expected] of [
    [joined, joined],
    ["- [x] " + joined + "\n- [ ] " + LONG, "☑ " + joined + "\n☐ " + LONG],
    ["> > " + joined, joined],
    ["- > " + joined, "• " + joined],
    ["- " + LONG + "  \n  " + joined, "• " + LONG + "\n  " + joined],
    ["> " + LONG + "\n>\n> " + joined, LONG + "\n\n" + joined],
    ["- A\n\n  " + LONG, "• A\n\n  " + LONG],
  ])
    await t.test(source.slice(0, 8), (t) => {
      const {
        passages: { blocks },
      } = chat(t, source, { columns: 40 });
      const first = blocks.first(0, 40);
      assert.equal(blocks.words(source.startsWith("- ") ? blocks.step(first, "left") : first), expected);
    });
});

test("a wrapped row that begins like an entry belongs to its item, at every width", (t) => {
  const own = "版本从 1.4 升到 2026 之后，两处的差是 CPU 时间 - 5 毫秒，写入次数 + 1 次，见表 3. 其余不变。";
  const source = `- ${own}\n  - 第一条 - 说明\n  - 第二条\n- 最后一项`;
  const { passages, screen, terminal } = chat(t, source, { columns: 160 });
  const { blocks } = passages;
  const [outer, item, nested] = ["0/0", "0/0/0", "0/0/1"];
  const read = (id) => {
    const [text] = passages.texts();
    const part = AnswerParts.of(text).find(id);
    return part && blocks.quote({ index: 0, text, part });
  };
  const anchors = [outer, item, nested].map((id) => read(id).source.anchor);
  for (let columns = 24; columns <= 110; columns++) {
    terminal.columns = columns;
    screen.renderNow(true);
    assert.equal(read(item)?.text, "• " + own, `${columns} columns`);
    assert.equal(read(nested)?.text, "  ◦ 第一条 - 说明\n  ◦ 第二条", `${columns} columns`);
    for (const anchor of anchors) assert.ok(passages.find(anchor), `${columns} columns`);
  }
});

test("a break behind the last words does not bring the wraps back", async (t) => {
  for (const mark of ["> ", "## "])
    await t.test(mark, (t) => {
      const { blocks } = chat(t, mark + CHINESE + "<br>", { columns: 40 }).passages;
      assert.equal(blocks.words(blocks.spot({ row: 1, column: 4 })), CHINESE);
    });
});

test("a reply to dragged words drops only wraps; Pi still copies the rows", (t) => {
  const { drag, rows, passages } = chat(t, LONG, { columns: 40 });
  const { copied, quote } = drag(cells(rows(), "two")[0], cells(rows(), "fourteen")[1]);
  assert.match(copied, /\n/);
  assert.equal(quote.text, LONG.slice(4, LONG.indexOf(" fifteen")));
  assert.ok(passages.show(quote.source.anchor));
});

test("a streaming answer offers only finished blocks", (t) => {
  const { passages, rows } = chat(t, "Done.\n\nNot done.", { streaming: true });
  const get = (word) => {
    const [[column, row]] = cells(rows(), word);
    return passages.blocks.at({ row, column });
  };
  assert.equal(get("Not"), undefined);
  assert.equal(passages.blocks.words(get("Done.")), "Done.");
});

const REPEATED = "策略梯度方法直接优化期望回报，".repeat(6);
const TALL = "Here $\\frac{\\sum_{i=1}^{n} a_i}{\\sum_{i=1}^{n} b_i}$, then more.";
const CASES = [
  ["some words", "The quick brown fox jumps.", ["quick", "brown"]],
  ["one word between two prices", "I own $5 and gained $8.", ["gained"]],
  ["a paragraph the terminal wrapped, as one line", LONG, ["One", "sixteen."], LONG],
  ["words on both sides of such a break", LONG, ["ten", "thirteen"], "ten eleven twelve thirteen"],
  ["marks at both ends", "It holds (see below). Next.", ["(see", "below)."]],
  ["a sign and a unit", "It fell by -10 %, not 10 %.", ["-10 %"]],
  ["a bold label", "**Note:** the rest", ["Note:"]],
  ["a part of what is bold", "This is **very important** here.", ["important", "here."]],
  ["a word in marks within marks", "So **we _really_ mean** it.", ["really"]],
  [
    "the later of two equal words",
    "A [document](https://docs.example/long/long/long/long/long/long/long) then **YES** then *YES*, at last.",
    ["YES #2"],
  ],
  [
    "the earlier one",
    "A [document](https://docs.example/long/long/long/long/long/long/long) then **YES** then *YES*, at last.",
    ["YES"],
  ],
  ["a link with its address", "See [the docs](https://pi.dev/a_(b)) for more.", ["the docs"]],
  ["a part of its text", "See [the docs](https://pi.dev/docs) for more.", ["docs", "for"]],
  ["an address, of which half leads nowhere", "At https://pi.dev/docs today.", ["pi.dev"]],
  ["code in a line", "Call `render(width)` first.", ["render(width)"]],
  ["a part of it", "Call `render(width)` first.", ["Call", "render"]],
  ["code whose source goes over two lines", "Call `first\nsecond` now.", ["second", "now."]],
  ["signs that Markdown would read", "Not \\*bold\\*, R&amp;D.", ["*bold*", "R&D"]],
  ["a heading as one", "Intro.\n\n## The result\n\nText.", ["The result"]],
  ["a part of a heading as text", "## The final result", ["result"]],
  ["Chinese without spaces", "策略梯度方法直接优化期望回报，方差往往很大。", ["方法", "回报，"]],
  ["Chinese that is wrapped", REPEATED, ["策略", "回报， #4"], REPEATED],
  ["wide characters and emoji", "状态 👩‍💻 正常，继续。", ["👩‍💻", "正常"]],
  ["blocks with what is between them", "One.\n\nTwo **bold**.\n\n---\n\nThree and more.", ["Two", "Three"]],
  ["words up to the middle of a rule", "Two **bold**.\n\n---\n\nThree.", ["bold", "──"]],
  ["an item of a list", "- First\n- Second item\n- Third", ["• Second", "item"]],
  ["words of an item", "- First\n- Second item\n- Third", ["item"]],
  ["items, from the middle of one into another", "- First one\n- Second\n- Third one", ["one", "Third"]],
  ["nested items without the indentation of their list", "- A\n  - B one\n  - C two\n- D", ["B", "two"]],
  ["tasks, whose boxes are drawn", "- [x] Done\n- [ ] Open\n- [ ] Later", ["☑", "Open"]],
  ["tasks up to the middle of one", "- [x] Done\n- [ ] Open issue", ["☑", "Open"]],
  ["an item behind one that ends in a formula", "- Let $x$\n- Second item", ["• Second", "item"]],
  [
    "an item behind a formula in rows of its own",
    "- Sum:\n\n  $\n  E = mc^2\n  $\n\n- Second item",
    ["• Second", "item"],
  ],
  ["a list the terminal numbers", "1. One\n1. Two\n1. Three", ["Two", "Three"]],
  ["a quotation", "> Said the fox.\n> And left.", ["Said", "left."]],
  ["words of a wrapped quotation", "> " + LONG, ["eight", "twelve"], "eight nine ten eleven twelve"],
  [
    "a whole code block",
    "Do:\n\n```python\nfor p, g in zip(params, grads):\n    p -= lr * g\nreturn params\n```\n\nDone.",
    ["for", "params #2"],
  ],
  [
    "lines of code in a fence with their language",
    "```python\nfor p, g in zip(params, grads):\n    p -= lr * g\nreturn params\n```",
    ["p -=", "params"],
  ],
  [
    "a part of a line of code",
    "```python\nfor p, g in zip(params, grads):\n    p -= lr * g\nreturn params\n```",
    ["zip(params, grads)"],
  ],
  [
    "text into the first lines of code",
    "Do:\n\n```python\nfor p, g in zip(params, grads):\n    p -= lr * g\nreturn params\n```",
    ["Do:", "p -="],
  ],
  ["the later of two equal lines of code", "```js\nrun(1);\nstop();\nrun(1);\n```", ["stop", "run(1);"]],
  [
    "a whole table",
    "| Name | Note | Score |\n|---|---|---:|\n| Pi | $x^2$ grows | 42 |\n| Rex | a **bold** cell | 7 |\n| Orbit | – | 1 |",
    ["Name", "1"],
  ],
  [
    "rows of a table under its header",
    "| Name | Note | Score |\n|---|---|---:|\n| Pi | $x^2$ grows | 42 |\n| Rex | a **bold** cell | 7 |\n| Orbit | – | 1 |",
    ["Rex", "7"],
  ],
  ["one row of a table in a list", "- Rates:\n\n  | A | B |\n  |---|---|\n  | 1 | 2 |\n  | 3 | 4 |", ["3", "4"]],
  ["Windows line ends", "One.\r\n\r\nTwo.", ["One.", "Two."]],
  ["what is only drawn, as it is shown", "- First\n- Second", ["• "]],
  ["HTML in a line, as it is shown", "Press <kbd>⌘</kbd> and hold it.", ["⌘", "hold"]],
  ["a bold word beside HTML, and no more", "**Bold** words, then <kbd>⌘</kbd> and more.", ["Bold"]],
  ["an item beside one with HTML", "- One\n- Press <kbd>⌘</kbd> now", ["One"]],
  ["a formula beside one", "- $x$ is\n- Press <kbd>⌘</kbd> now", ["is"]],
  [
    "a whole paragraph with HTML among others",
    "One **two**.\n\nPress <kbd>⌘</kbd>.\n\nThree *four*.",
    ["One", "four."],
  ],
  [
    "a block with HTML behind another, both as they are shown",
    "One **two**.\n\nIt needs 12 m<sup>2</sup> of room.",
    ["two", "12"],
  ],
  ["a power in HTML, drawn as another sign", "It needs 12 m<sup>2</sup> of room.", ["12", "room."]],
  ["a formula, whole however much of it", "Then $\\alpha + \\beta$ is small.", ["Then", "is"]],
  [
    "a formula in rows of its own, with the comma behind it",
    TALL,
    ["Here", "then"],
    (pictures) => (pictures ? TALL.slice(0, -6) : undefined),
  ],
  ["a formula on its own", "Before.\n\n$\\int_0^1 x\\,dx$\n\nAfter.", ["Before.", "After."]],
];
for (const pictures of [true, false])
  test(
    "a reply keeps the selected words without terminal wraps, formulas as " + (pictures ? "pictures" : "text"),
    async (t) => {
      for (const [name, source, [from, to], expected] of CASES)
        await t.test(name, (t) => {
          const quote = select(
            chat(t, source, { pictures }),
            from,
            to,
            typeof expected === "function" ? expected(pictures) : expected,
          );
          assert.ok(quote.text.trim());
          assert.equal(quote.source.title, "your answer");
        });
    },
  );

for (const seed of [1, 2, 3, 4, 5, 6])
  test("a drag quotes exactly the copy or its unwrapped words in answer " + seed, (t) => {
    let state = seed * 11;
    const below = (limit) => Math.floor(((state = (state * 16807) % 2147483647) / 2147483647) * limit);
    const source = answers(seed)(700);
    const { drag, rows, terminal } = chat(t, source, { frames: seed % 2 ? "open" : "boxed", columns: 110 });
    const visible = Math.min(rows().length, terminal.rows);
    let compared = 0;
    for (let n = 0; n < 80; n++) {
      const { copied, quote } = drag([below(110), below(visible)], [below(110), below(visible)]);
      if (!copied?.trim()) continue;
      if (copied !== quote?.text) {
        assert.match(copied, /\n/);
        assert.equal(letters(quote.text), letters(copied));
        assert.ok(source.includes(quote.text), quote.text);
      }
      compared++;
    }
    assert.ok(compared > 20);
  });

test("a passage goes back to its own place: the answer it is from, not one that says the same", (t) => {
  const sentence = "The sky is **blue** today.";
  const shown = chat(t, [`First. ${sentence}`, `Then: ${sentence}\n\n${sentence}`, LONG]);
  const { messages, passages, screen, terminal } = shown;
  const selected = () => screen.getActiveSelectionText()?.replace(/\s+/g, " ").trim();
  const quotes = ["blue", "blue #2", "blue #3"].map((word) => select(shown, word));
  assert.deepEqual(new Set(quotes.map(({ text }) => text)), new Set(["blue"]));
  const rowOf = () => screen.getSelectionBounds().start.row;
  const before = quotes.map(
    ({ source }) => (assert.ok(passages.show(source.anchor)), assert.equal(selected(), "blue"), rowOf()),
  );
  assert.equal(new Set(before).size, 3);
  assert.deepEqual(
    before,
    ["blue", "blue #2", "blue #3"].map((word) => cells(shown.rows(), word)[0][1]),
  );
  // In a narrow chat the same words stand elsewhere, and may be broken.
  const { source } = select(shown, "ten", "thirteen", "ten eleven twelve thirteen");
  terminal.columns = 24;
  screen.renderNow(true);
  assert.ok(passages.show(source.anchor));
  assert.equal(selected(), "ten eleven twelve thirteen");
  assert.ok(passages.show(quotes[2].source.anchor));
  assert.equal(selected(), "blue");
  const { lastMessage } = messages[1];
  messages[0].updateContent({ ...messages[0].lastMessage, timestamp: lastMessage.timestamp });
  screen.renderNow(true);
  assert.equal(passages.show(quotes[1].source.anchor), false, "two answers of the same moment cannot be told apart");
  messages[1].updateContent({ ...lastMessage, timestamp: 9 });
  messages[0].updateContent({ ...messages[0].lastMessage, timestamp: 8 });
  screen.renderNow(true);
  assert.equal(passages.show(quotes[2].source.anchor), false, "its answer is gone, and no other is taken for it");
});

test("a numeric cell in a resumed answer can still be selected after Pi released the parsed blocks", (t) => {
  const before = chat(t, ANSWER, { columns: 100, pictures: false });
  const [[column, row]] = cells(before.rows(), "42");
  const { blocks } = before.passages;
  const quote = blocks.quote(blocks.at({ row, column }));
  before.passages.dispose();
  before.adapter.dispose();
  const after = chat(t, [ANSWER, "Received both."], { columns: 80, pictures: false });
  const md = after.messages[0].markdownSlots[0].markdown;
  md.invalidate();
  md.cachedTokens = undefined;
  const spot = after.passages.find(quote.source.anchor);
  assert.deepEqual(
    spot?.spans.map((span) => span.letters),
    ["42"],
  );
  assert.ok(after.passages.show(quote.source.anchor));
  assert.equal(after.passages.take().text, "42");
});

test("after /tree a block follows the same session entry and never a duplicate on a sibling branch", (t) => {
  const c = chat(t, "Same answer.");
  const manager = sdk.SessionManager.inMemory("/work");
  const prompt = manager.appendMessage({ role: "user", content: "Which?", timestamp: 900 });
  const message = c.messages[0].lastMessage;
  const original = manager.appendMessage(message);
  manager.branch(prompt);
  const other = manager.appendMessage({ ...message });
  const show = (leaf) => {
    manager.branch(leaf);
    const { id, message } = manager.getBranch().at(-1);
    const answer = new sdk.AssistantMessageComponent(
      message,
      false,
      styledTheme,
      "Thinking",
      1,
      [c.adapter.transform.bind(c.adapter)],
      id,
    );
    c.root.clear();
    c.root.addChild(answer);
    c.screen.renderNow(true);
  };
  show(original);
  const { blocks } = c.passages;
  const quote = blocks.quote(blocks.at({ row: 1, column: 1 }));
  show(other);
  assert.equal(c.passages.find(quote.source.anchor), undefined);
  show(original);
  assert.ok(c.passages.show(quote.source.anchor));
  assert.equal(c.screen.getActiveSelectionText(), "Same answer.");
});

test("record titles and values keep the same block identity as the wide table", (t) => {
  const table =
    "| Region | Orders | Remark |\n|---|---|---|\n| North | 14 | counted again after the returns |\n| West | 987654321 | fine |";
  const c = chat(t, table, { columns: 100 });
  const { blocks } = c.passages;
  const at = (word) => {
    const [[column, row]] = cells(c.rows(), word);
    return blocks.at({ row, column });
  };
  const refs = ["Orders", "14", "987654321"].map((word) => blocks.quote(at(word)));
  for (const columns of [24, 80]) {
    c.terminal.columns = columns;
    c.screen.renderNow(true);
    for (const ref of refs) {
      const found = c.passages.find(ref.source.anchor);
      assert.equal(found?.spans.map((span) => span.letters).join(""), ref.text, ref.text + " at " + columns);
      assert.equal(blocks.quote(at(ref.text)).source.anchor, ref.source.anchor);
    }
    assert.equal(blocks.words(blocks.step(at("North"), "left")), "North\t14\tcounted again after the returns");
  }
});

test("a passage in a table and one below it are found again where the chat has room for records only", (t) => {
  const table =
    "| Region | Orders | Remark |\n|---|---|---|\n| North | 14 | counted again after the returns |\n| West | 987654321 | fine |";
  const shown = chat(t, `Before.\n\n${table}\n\nThe sky is blue.`);
  const { passages, screen, terminal } = shown;
  const places = [
    ["West", "987654321"],
    ["Orders", "North"],
    ["is blue", "is blue"],
  ].map(([from, to]) => select(shown, from, to));
  assert.equal(places[0].text, "West\t987654321");
  for (const columns of [24, 100]) {
    terminal.columns = columns;
    screen.renderNow(true);
    const isRecord = shown.rows().some((row) => /Orders +14/.test(row));
    assert.equal(isRecord, columns === 24);
    for (const { source, text } of places) {
      assert.ok(passages.show(source.anchor), `${text} at ${columns}`);
      const again = screen.getActiveSelectionText().trim();
      assert.ok(again.includes(text.split(/\s/).at(-1)), again);
    }
  }
});

test("a passage of an answer that is still written has its place when the answer is complete", (t) => {
  const shown = chat(t, "The sky is blue.\n\nAnd the", { streaming: true });
  const { messages, passages, screen } = shown;
  const { source, text } = select(shown, "is blue");
  assert.equal(text, "is blue");
  const { lastMessage } = messages[0];
  const content = [{ type: "text", text: "The sky is blue.\n\nAnd the sea is blue." }];
  messages[0].updateContent({ ...lastMessage, content }, false);
  screen.renderNow(true);
  assert.ok(passages.show(source.anchor));
  assert.equal(screen.getActiveSelectionText().trim(), "is blue");
});

test("a quote says whose words it has, and where they stand only for an answer", (t) => {
  sdk.initTheme("dark", false);
  const shown = chat(t, "It is **blue**.", { prompt: "What *color* is it?" });
  const context = { messageType: "assistant", isStreaming: false };
  const transform = (text, availableWidth) => shown.adapter.transform(text, { ...context, availableWidth });
  shown.root.addChild(new tui.Markdown("A **note**.", 1, 0, styledTheme, undefined, { transform }));
  shown.screen.renderNow(true);
  for (const [from, to, title, expected] of [
    ["What", "color", "my message", "What color"],
    ["It", "blue", "your answer", "It is blue"],
    ["color", "It", "my message and your answer", "color is it?\n\n\n It"],
    ["A note", "A note", "the output above", "A note"],
  ]) {
    const { source, text } = select(shown, from, to);
    assert.deepEqual([source.title, text], [title, expected]);
    assert.equal(source.anchor !== undefined, title === "your answer", title);
  }
  const [[, answer], note] = [cells(shown.rows(), "blue")[0], cells(shown.rows(), "A note")[1]];
  const { quote } = shown.drag([40, answer], note);
  assert.equal(quote.source.title, "the output above", "of the answer only blank cells were selected");
});

test("a formula at the very edge does not reach into the next row", (t) => {
  const shown = chat(t, "- One two three $x$\n- Second", { margin: 0 });
  for (let columns = 14; columns < 24; columns++) {
    shown.terminal.columns = columns;
    shown.screen.renderNow(true);
    assert.equal(select(shown, "• Second").text, "• Second", `${columns} columns`);
  }
});

test("a passage keeps its place while the thoughts of its answer are hidden and shown", (t) => {
  sdk.initTheme("dark", false);
  const shown = chat(t, "The sky is blue.");
  const [answer] = shown.messages;
  const { content, ...message } = answer.lastMessage;
  answer.updateContent({ ...message, content: [{ type: "thinking", thinking: "What color is it?" }, ...content] });
  shown.screen.renderNow(true);
  const { source } = select(shown, "sky", "blue");
  for (const hidden of [true, false]) {
    answer.setHideThinkingBlock(hidden);
    shown.screen.renderNow(true);
    assert.ok(shown.passages.show(source.anchor));
    assert.equal(shown.screen.getActiveSelectionText().trim(), "sky is blue");
  }
  assert.equal(select(shown, "color").source.anchor, undefined, "a thought may be gone when one looks for it");
});

test("rows that no longer are what their answer says are quoted as they stand there", (t) => {
  const shown = chat(t, "The sky is **blue** today.");
  const { lastMessage } = shown.messages[0];
  const [start, end] = [cells(shown.rows(), "sky")[0], cells(shown.rows(), "blue")[1]];
  // Pi hears of the next words before it draws them.
  shown.messages[0].updateContent({ ...lastMessage, content: [{ type: "text", text: "The sea is **green** today." }] });
  assert.equal(shown.drag(start, end).quote.text, "sky is blue");
});

test("a selection over several answers quotes each of them", (t) => {
  const shown = chat(t, ["One **two**.", "Three.", "Four *five*."]);
  assert.equal(select(shown, "two", "Four").text, "two.\n\n Three.\n\n Four");
});

test("a long passage loses its middle, and says so", (t) => {
  const words = Array.from({ length: 800 }, (_, index) => `word${index}`).join(" ");
  const long = chat(t, `${words}\n\nThe **end**.`, { columns: 200 });
  const { text } = select(long, "word1 ", "end");
  assert.ok(text.length < 6000, String(text.length));
  assert.match(
    text.replace(/\n /g, " "),
    /^word1 word2 .* word\d+\n\n\[… the middle is left out …\]\n\nword\d+ .* word799\n The end$/s,
  );
});

test("identical ends after reflow cannot turn a gain into a loss", (t) => {
  const a = chat(t, "Intro ".repeat(24) + "\n\nRate:\n\n-10%\n\nConfirm.\n\nRate:\n\n+10%\n\nConfirm.", {
    columns: 96,
  });
  const rows = a.rows();
  const [from] = cells(rows, "Rate: #2");
  const [, to] = cells(rows, "Confirm.", from);
  a.terminal.input("\x1b[<0;" + (from[0] + 1) + ";" + (from[1] + 1) + "M");
  for (const [button, end] of [
    [32, "M"],
    [0, "m"],
  ])
    a.terminal.input("\x1b[<" + button + ";" + (to[0] + 1) + ";" + (to[1] + 1) + end);
  assert.match(a.screen.getActiveSelectionText(), /\+10%/);
  a.terminal.columns = 19;
  a.screen.renderNow(true);
  assert.match(a.passages.take().text, /\+10%/);
  assert.equal(a.screen.hasActiveSelection(), false);
});
test("a table header which arrived as plain text cannot lead to a value", (t) => {
  const a = chat(t, "| Sales | Cost |", { streaming: true });
  const q = select(a, "Sales");
  const m = a.messages[0];
  m.updateContent(
    { ...m.lastMessage, content: [{ type: "text", text: "| Sales | Cost |\n|---|---|\n| Ten | Seven |" }] },
    false,
  );
  a.screen.renderNow(true);
  assert.equal(a.passages.show(q.source.anchor), false);
  assert.equal(a.screen.hasActiveSelection(), false);
});

test("a tab in a copied code literal is data, not three spaces", (t) => {
  const first = "const delimiter = '\t';";
  const a = chat(t, "Before.\n\n```ts\n" + first + "\n\tread(delimiter);\n```");
  const [start] = cells(a.rows(), "const");
  const [, end] = cells(a.rows(), "read(delimiter);");
  const { copied, quote } = a.drag(start, end);
  assert.equal(copied, first + "\n\tread(delimiter);");
  assert.equal(quote.text, copied);
});

test("of a table one quotes the cells that are selected, not the rows they are in", async (t) => {
  const source =
    "| Region | Sales | Cost |\n|---|---:|---:|\n| North | 42 | $x^2$ |\n| South |  | 19 |\n| East | 42 | 23 |";
  for (const frames of ["open", "boxed"])
    await t.test(frames, (t) => {
      const shown = chat(t, source, { frames });
      for (const [from, to, text] of [
        ["42", "42", "42"],
        ["rth", "42", "rth\t42"],
        ["Sales", "Cost", "Sales\tCost"],
        ["42", "South", "42\t$x^2$\nSouth"],
        ["South", "19", "South\t\t19"],
      ])
        assert.equal(select(shown, from, to).text, text);
    });
});

test("a cell with several lines is quoted whole, and words of one line are those words", (t) => {
  const shown = chat(t, `| Name | Note |\n|---|---|\n| Pi | ${LONG} |\n| Rex | short |`, { columns: 40 });
  assert.equal(select(shown, "One", "sixteen.").text, LONG);
  assert.equal(select(shown, "Pi", "sixteen.").text, `Pi\t${LONG}`);
  assert.equal(select(shown, "seven").text, "seven");
});

test("what is only drawn is never copied, and what somebody wrote always is", async (t) => {
  const fence = "`".repeat(3);
  const [heading, code, table] = [
    "# Title\n\nText.",
    `${fence}txt\nabcdef\n  gh\n${fence}`,
    "| A | B |\n|---|---|\n| one | two |",
  ];
  for (const frames of ["open", "boxed"]) {
    for (const [source, row] of [
      [heading, /═/],
      [code, /txt/],
      [table, /─/],
    ])
      await t.test(`${row}, ${frames}`, (t) => {
        const shown = chat(t, source, { frames });
        const at = shown.rows().findIndex((line) => row.test(line));
        const { copied, quote } = shown.drag([0, at], [59, at]);
        assert.deepEqual([copied, quote], [undefined, undefined]);
        assert.equal(shown.passages.place, undefined, "and there is no bar for it");
      });
    for (const [source, from, columns, text] of [
      [code, "cdef", 50, "cdef"],
      [code, "abc", 50, "abcdef"],
      [code, "bcd", 3, "bcd"],
      ["> │ was drawn by hand", "│ │", 40, "│ was drawn by hand"],
      ["> │ was drawn by hand", "│ was", 5, "│ was"],
      ["> Said\n>\n> > and answered │ so", "│ │ and", 40, "and answered │ so"],
      ["- > said in a list", "• │", 40, "• said in a list"],
      ["> - One\n>   - Two", "│   ◦", 40, "  ◦ Two"],
    ])
      await t.test(`${from} of ${source}, ${frames}`, (t) => {
        const shown = chat(t, source, { frames });
        const [[x, y]] = cells(shown.rows(), from);
        const { copied, quote } = shown.drag([x, y], [Math.min(59, x + columns - 1), y]);
        assert.deepEqual([copied, quote.text], [text, text]);
      });
  }
});

test("the line drawn under a heading is no text", (t) => {
  assert.equal(
    select(chat(t, "# One\n\nText.\n\n## Two\n\nMore."), "One", "More.").text,
    "One\n\n Text.\n\n Two\n\n More.",
  );
});

/** The letters of a text, whatever the width of the chat did to its blanks. */
const letters = (text) => text.replace(/\s+/g, "");

test("a passage of code, a quotation or a table leads back at any width, and is found without being selected", async (t) => {
  const fence = "`".repeat(3);
  const code = `Do:\n\n${fence}python\n  if ok:\n      print(1)\n  else:\n      print(2)\n${fence}\n\nDone.`;
  const table = `| Name | Note | Rate |\n|---|---|---:|\n| Pi | ${LONG} | 42 |\n| Rex | short | 7 |`;
  for (const frames of ["open", "boxed"])
    for (const [name, source, from, to] of [
      ["code", code, "if ok", "print(2)"],
      ["words behind code", code, "Done.", "Done."],
      ["a heading", "# The title\n\nText.\n\n## The next\n\nMore.", "title", "next"],
      ["a quotation", `> ${LONG}\n>\n> > And its answer.`, "nine", "its"],
      ["a cell", table, "thirteen", "thirteen"],
      ["the end of a cell", table, "sixteen.", "sixteen."],
      ["words behind a long cell", table, "42", "42"],
      ["rows", table, "Pi", "short"],
    ])
      await t.test(`${name}, ${frames}`, (t) => {
        const shown = chat(t, source, { frames, columns: 200 });
        const { passages, screen, terminal } = shown;
        const { source: known, text } = select(shown, from, to);
        for (const columns of [70, 38, 120, 200]) {
          terminal.columns = columns;
          screen.renderNow(true);
          screen.resetTextSelection();
          const place = passages.find(known.anchor);
          assert.ok(place, `${columns} columns`);
          assert.equal(screen.hasActiveSelection(), false);
          assert.ok(passages.show(known.anchor), `${columns} columns`);
          assert.equal(letters(screen.getActiveSelectionText()), letters(text), `${columns} columns`);
          const { start, end } = screen.getSelectionBounds();
          assert.deepEqual([start.row, end.row], [place.from.row, place.to.row]);
        }
      });
});

test("words of a cell that is broken into lines are found, although a terminal can only select more", (t) => {
  const table = `| Name | Note |\n|---|---|\n| Pi | ${LONG} |\n| Rex | short |`;
  const shown = chat(t, table, { columns: 200 });
  const { passages, screen, terminal } = shown;
  const { source, text } = select(shown, "three", "fourteen");
  terminal.columns = 40;
  screen.renderNow(true);
  const { spans } = passages.find(source.anchor);
  const rows = shown.rows();
  const drawn = spans.map(({ row, from, to }) => tui.sliceByColumn(rows[row], from, to - from));
  assert.ok(spans.length > 2, "it takes several lines");
  assert.equal(letters(drawn.join("")), letters(text), "and none of the other cells");
  assert.ok(passages.show(source.anchor));
  assert.ok(letters(screen.getActiveSelectionText()).includes(letters(text)));
});

for (const seed of [1, 2, 3, 4])
  test("wherever a passage begins and ends, it is found at every other width, in answer " + seed, (t) => {
    let state = seed * 5;
    const below = (limit) => Math.floor(((state = (state * 16807) % 2147483647) / 2147483647) * limit);
    const shown = chat(t, answers(seed)(1500), { frames: seed % 2 ? "open" : "boxed", columns: 110 });
    const { drag, passages, rows, screen, terminal } = shown;
    const visible = Math.min(rows().length, terminal.rows);
    const quotes = Array.from({ length: 80 }, () =>
      drag([below(110), below(visible)], [below(110), below(visible)]),
    ).flatMap(({ quote }) => (quote?.source.anchor ? [quote] : []));
    assert.ok(quotes.length > 50, String(quotes.length));
    for (const columns of [110, 64, 44]) {
      terminal.columns = columns;
      screen.renderNow(true);
      for (const { source, text } of quotes) {
        assert.ok(passages.find(source.anchor), `${columns} columns: ${text}`);
        assert.ok(passages.show(source.anchor));
        const again = letters(screen.getActiveSelectionText());
        assert.ok(again.includes(letters(text)) || text.length > 5000, `${columns} columns: ${text}\n---\n${again}`);
      }
    }
  });

test("an anchor that is none leads nowhere, and its passage is as new as one can be", (t) => {
  const { passages } = chat(t, "It is blue.");
  for (const anchor of [
    "",
    "{",
    "null",
    "[]",
    "[[1,2],[3,4]]",
    '{"part":"pageIndex","first":1}',
    "[[1,0,0,0],[1,0,0,4]]",
  ]) {
    assert.equal(passages.find(anchor), undefined, anchor);
    assert.equal(passages.show(anchor), false, anchor);
  }
  for (const anchor of [undefined, "{", '{"sheet":0}', "[[1],2]"])
    assert.equal(
      saidIn({ text: "x", source: { kind: "answer", title: "your answer", anchor } }),
      Number.POSITIVE_INFINITY,
    );
});

test("a passage without spaces leads back however the chat breaks it", (t) => {
  const shown = chat(t, "策略梯度方法直接优化期望回报，方差往往很大，所以需要基线来减小方差。");
  const { source } = select(shown, "直接", "很大");
  shown.terminal.columns = 24;
  shown.screen.renderNow(true);
  assert.ok(shown.passages.show(source.anchor));
  assert.equal(shown.screen.getActiveSelectionText().replace(/\s/g, ""), "直接优化期望回报，方差往往很大");
});

test("where a passage stands is said only if it is unclear, and in words one can follow", async (t) => {
  const places = [
    ["The sky is blue.", "blue", undefined],
    ["## North\n\nCorrect.\n\n## South\n\nCorrect.", "Correct. #2", "after “South”"],
    ["North: Correct.\n\nSouth: Correct.", "Correct. #2", "in “South: Correct.”"],
    ["| A | B |\n|---|---|\n| North | 42 |\n| East | 42 |", "42 #2", "in “East 42”"],
    ["First YES then YES at last.", "YES #2", "the 2nd of 2 such passages"],
    ["Then $x$ holds.\n\nThen $y$ holds.", "holds. #2", "in “Then $y$ holds.”"],
  ];
  for (const [source, words, place] of places)
    await t.test(String(place), (t) => assert.equal(select(chat(t, source), words).source.place, place));
});

test("an answer that is not the last one is named by its prompt", (t) => {
  sdk.initTheme("dark", false);
  const shown = chat(t, "It is blue.", {
    prompt: "[Reply #1] What color is the sky over the sea on a day in June without any clouds?",
  });
  const say = (component) => (shown.root.addChild(component), shown.screen.renderNow(true));
  const title = (words) => select(shown, words).source.title;
  assert.equal(title("blue"), "your answer");
  say(new sdk.UserMessageComponent("And now?", styledTheme, 1, []));
  const named = "your answer to “What color is the sky over the sea on a day in June without…”";
  assert.equal(title("blue"), named, "the next answer is on its way");
  const message = {
    role: "assistant",
    content: [{ type: "text", text: "Still blue." }],
    stopReason: "stop",
    timestamp: 2000,
  };
  say(new sdk.AssistantMessageComponent(message, false, styledTheme, "Thinking", 1, []));
  assert.deepEqual([title("blue"), title("Still")], [named, "your answer"]);
  const { source } = select(shown, "blue #2");
  assert.equal(source.place, undefined, "nobody thinks of the earlier one");
});
