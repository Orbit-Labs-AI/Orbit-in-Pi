import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatPassages } from "../../src/replies/chat-passages.ts";
import { answers } from "../support/answers.mjs";
import { answered } from "../support/chat.mjs";
import { sdk, styledTheme, tui } from "../support/host.mjs";

/** A chat in which a drag gives what Pi copies and what is quoted. */
function chat(t, sources, options) {
  const shown = answered(t, sources, options);
  const passages = new ChatPassages({ pressed: () => {}, made: () => {} }, "test");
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

function select(chatOf, from, to = from) {
  const rows = chatOf.rows();
  const [start] = cells(rows, from);
  const { copied, quote } = chatOf.drag(start, cells(rows, to === from ? to.replace(/ #\d$/, "") : to, start)[1]);
  if (copied.length <= 6000) assert.equal(quote.text, copied);
  return quote;
}

const LONG = "One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen.";
const CASES = [
  ["some words", "The quick brown fox jumps.", ["quick", "brown"]],
  ["one word between two prices", "I own $5 and gained $8.", ["gained"]],
  [
    "a paragraph the terminal wrapped, as one line",
    "One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen.",
    ["One", "sixteen."],
  ],
  [
    "words on both sides of such a break",
    "One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen.",
    ["ten", "thirteen"],
  ],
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
  [
    "Chinese that is wrapped",
    "策略梯度方法直接优化期望回报，策略梯度方法直接优化期望回报，策略梯度方法直接优化期望回报，策略梯度方法直接优化期望回报，策略梯度方法直接优化期望回报，策略梯度方法直接优化期望回报，",
    ["策略", "回报， #4"],
  ],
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
  [
    "words of a wrapped quotation",
    "> One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen.",
    ["eight", "twelve"],
  ],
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
    "Here $\\frac{\\sum_{i=1}^{n} a_i}{\\sum_{i=1}^{n} b_i}$, then more.",
    ["Here", "then"],
  ],
  ["a formula on its own", "Before.\n\n$\\int_0^1 x\\,dx$\n\nAfter.", ["Before.", "After."]],
];
for (const pictures of [true, false])
  test("every selection quotes the exact copy, formulas as " + (pictures ? "pictures" : "text"), async (t) => {
    for (const [name, source, [from, to]] of CASES)
      await t.test(name, (t) => {
        const quote = select(chat(t, source, { pictures }), from, to);
        assert.ok(quote.text.trim());
        assert.equal(quote.source.title, "your answer");
      });
  });

for (const seed of [1, 2, 3, 4, 5, 6])
  test("the copied rows, separators included, reach the quote in answer " + seed, (t) => {
    let state = seed * 11;
    const below = (limit) => Math.floor(((state = (state * 16807) % 2147483647) / 2147483647) * limit);
    const { drag, rows, terminal } = chat(t, answers(seed)(700), { frames: seed % 2 ? "open" : "boxed", columns: 110 });
    const visible = Math.min(rows().length, terminal.rows);
    let compared = 0;
    for (let n = 0; n < 80; n++) {
      const { copied, quote } = drag([below(110), below(visible)], [below(110), below(visible)]);
      if (!copied?.trim()) continue;
      assert.equal(quote?.text, copied);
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
  const { source } = select(shown, "ten", "thirteen");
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
  assert.equal(a.passages.take(), undefined);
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

test("the line drawn under a heading is no text", (t) => {
  assert.equal(
    select(chat(t, "# One\n\nText.\n\n## Two\n\nMore."), "One", "More.").text,
    "One\n\n Text.\n\n Two\n\n More.",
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
