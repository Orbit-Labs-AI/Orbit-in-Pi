import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { PageQuotes } from "../../src/replies/page-quotes.ts";
import { documents } from "../support/documents.mjs";
import { slides, word, workbook } from "../support/ooxml.mjs";
import { at, cell } from "../support/pages.mjs";
import { writePdf } from "../support/pdf.mjs";

const katex = createRequire(import.meta.url)("katex");
const paragraph = (text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

/** What the chat gets of the passage that is answered to when `act` is over. */
async function quoted(f, page, act) {
  const count = f.log.filter(([name]) => name === "quote").length;
  await act();
  const passage = (await f.said("quote", count + 1)).at(-1);
  return new Promise((resolve) => {
    const quotes = new PageQuotes({ bar: () => ({}), marked: () => {}, quote: resolve });
    quotes.events(page.file, () => "Title").quote(passage, false);
  });
}

/** Writes a comment about what is selected, as a user does. */
async function comment(f, page, words = "Why?") {
  await until(async () => (await f.replies()).open === "bar", "the bar beside the selection");
  await page.replies.act("reply");
  await f.type(page, words);
}

const answer = (f, page, words) =>
  quoted(f, page, async () => {
    await comment(f, page, words);
    await f.key(page, "Enter");
  });

const FENCE = "`".repeat(3);
const NOTES = String.raw`# Notes

## Advantage

The **advantage** $A_t = Q(s_t, a_t)$ tells how much better an action is, 所以需要基线。

$$
\hat{A}_t = \sum_{l=0}^{\infty} (\gamma\lambda)^l \delta_{t+l}
$$

| Name | Rate |
|---|---:|
| Pi | 42 |
| Rex | 7 |

- First point
- Second [point](https://example.org)

${FENCE}js
const first = 1;
const second = 2;
${FENCE}

The end.
`;

test("Markdown selections are exact copies, with formula source but no markup or word completion", async (t) => {
  const f = documents(t);
  const notes = await f.open("notes.md", NOTES);
  for (const [from, to, expected] of [
    ["advantage", "much better", "advantage $A_t = Q(s_t, a_t)$ tells how much better"],
    ["所以", "基线", "所以需要基线"],
    ["Pi", "42", "Pi\t42"],
    ["Second", "point", "Second point"],
    ["const", "second", "const first = 1;\nconst second"],
    ["better an", "Name", undefined],
  ]) {
    await f.dragText(notes, from, to);
    const copied = await notes.controls.selection();
    const q = await answer(f, notes);
    assert.equal(q.text, copied);
    assert.equal(q.source.kind, "document");
    assert.equal(q.source.place, undefined);
    if (expected) assert.equal(q.text, expected);
    else {
      assert.match(q.text, /^better an action is, 所以需要基线。\s+\$\$\s*\\hat\{A\}_t = .*\$\$\s+Name$/s);
      assert.doesNotMatch(q.text, /Equation/i);
    }
  }
  const page = await f.open(
    "parts.md",
    `See [first](https://x.test/a_(b)) here, **重点：**内容很多。

I own $5, gained $8, **very important** then **YES** and *YES*.

<p align="center">Centered words</p>

A claim[^1] that holds.

${FENCE}js
const a = 1;
${FENCE}

[^1]: The note.`,
  );
  for (const [from, to] of [
    ["See", "first"],
    ["here", "重点"],
    ["gained", "gained"],
    ["important", "then"],
    ["and", "YES"],
    ["Centered", "words"],
    ["that", "holds"],
    ["A claim", "holds."],
    ["that", "const"],
    ["here", "Centered"],
  ]) {
    await f.dragText(page, from, to);
    const copied = await page.controls.selection();
    const q = await answer(f, page);
    assert.equal(q.text, copied);
    assert.ok(copied.startsWith(from) && copied.endsWith(to), copied);
  }
  await f.evaluate("getSelection().selectAllChildren(documentView().root)");
  const whole = await quoted(f, page, async () => {
    assert.ok(await page.replies.act("reply"));
    await f.key(page, "Enter");
  });
  assert.match(whole.text, /const a = 1;[^]*The note\./);
});

test("a comment is about the version that was selected, whatever became of the file since", async (t) => {
  const f = documents(t);
  const page = await f.open("rates.md", "**North** led by 14%.");
  await f.dragText(page, "North", "14%.");
  await comment(f, page, "Is 14 correct?");
  writeFileSync(page.file, "**North** led by 41%.");
  await page.refresh();
  await until(async () => (await f.replies()).open === "field", "the comment is still there");
  assert.deepEqual(await f.colored(), [], "but not at the words that stand there now");
  const quote = await quoted(f, page, () => f.pressButton(page, "Add to the prompt"));
  assert.deepEqual([quote.text, quote.comment], ["North led by 14%.", "Is 14 correct?"]);
});

test("a formula and a row are marked where they still say the same, not where another one stands by now", async (t) => {
  const f = documents(t);
  const source = (symbol, rate) => `Let $${symbol}$ be small.\n\n| Name | Rate |\n|---|---:|\n| Pi | ${rate} |`;
  const page = await f.open("sizes.md", source("a", 42));
  const quotes = [];
  for (const select of [
    'selectAllChildren(document.querySelector(".katex"))',
    'selectAllChildren(document.querySelector("tbody tr"))',
    'setBaseAndExtent(...["be", "small"].flatMap((word) => [document.querySelector("p").lastChild, word.length]))',
  ]) {
    await f.evaluate(`getSelection().${select}`);
    const act = async () => {
      assert.equal(await page.replies.act("reply"), true);
      await f.key(page, "Enter");
    };
    quotes.push(await quoted(f, page, act));
  }
  assert.deepEqual(
    quotes.map(({ text }) => text),
    ["$a$", "Pi\t42", "e s"],
  );
  f.waiting.marks = quotes.map(({ source: { anchor }, text }, index) => ({ id: index + 1, text, anchor }));
  await page.replies.refresh();
  assert.equal((await f.colored()).length, 3);
  writeFileSync(page.file, source("b", 43));
  await page.refresh();
  await until(async () => (await f.colored()).join() === "e s", "only the words are the same");
});

test("a passage of many pages keeps its two ends, and says that its middle is missing", async (t) => {
  const f = documents(t);
  const lines = Array.from({ length: 900 }, (_, i) => `The **line** ${i + 1} of many.`);
  const page = await f.open("long.md", lines.join("\n\n"));
  await f.evaluate("getSelection().selectAllChildren(documentView().root)");
  const { text } = await quoted(f, page, async () => {
    assert.equal(await page.replies.act("reply"), true);
    await f.key(page, "Enter");
  });
  const visible = lines.map((line) => line.replaceAll("**", ""));
  assert.ok(text.length < 6000, String(text.length));
  assert.ok(text.startsWith(visible.slice(0, 20).join("\n\n")) && text.endsWith(visible.slice(-20).join("\n\n")));
  assert.equal(text.split("[… the middle is left out …]").length, 2);
});

test("a web page is quoted as one reads it, its formulas as they were written", async (t) => {
  const f = documents(t);
  const tex = (source) => katex.renderToString(source, { output: "htmlAndMathml" });
  const page = await f.open(
    "lesson.html",
    `<!doctype html><meta charset="utf-8"><style>.katex-mathml { position: absolute; clip: rect(1px, 1px, 1px, 1px); width: 1px; height: 1px; overflow: hidden; }</style>
    <h2>Value</h2><p>The value ${tex("V(s) = \\frac{a}{b}")} is a <b>mean</b>.</p><table><tr><td>Pi</td><td>42</td></tr>
    <tr><td>Two ${tex("\\pi")}</td><td>84</td></tr></table><pre>a = 1\n  b = 2</pre>`,
  );
  await f.dragText(page, "value", "mean");
  const quote = await answer(f, page, "Of what?");
  assert.deepEqual(quote, {
    text: "value $V(s) = \\frac{a}{b}$ is a mean",
    comment: "Of what?",
    source: { anchor: quote.source.anchor, kind: "page", title: "Title", path: page.file },
  });
  await f.dragText(page, "Pi", "42");
  assert.equal((await answer(f, page)).text, "Pi\t42");
  await f.dragText(page, "42", "b =");
  assert.equal((await answer(f, page)).text, "42\nTwo $\\pi$\t84\na = 1\n  b =");
});

test("code, trees, patches, notebooks and tables say where a passage stands in their file", async (t) => {
  const f = documents(t);
  const patch = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -10,3 +10,4 @@
 const a = 1;
-const old = 2;
+const new_ = 3;
+const more = 4;
 end();
`;
  const notebook = {
    cells: [
      { cell_type: "markdown", source: "Text" },
      { cell_type: "code", source: "rate = 42" },
    ],
  };
  for (const [name, source, selections] of [
    [
      "code.ts",
      "let first = 1;\n  let second = 2;\nlet third = 3;",
      [
        ["first", "third", "first = 1;\n  let second = 2;\nlet third", "lines 1–3"],
        ["rst", "sec", "rst = 1;\n  let sec", "lines 1–2"],
      ],
    ],
    ["values.json", '{"items":[{"name":"Pi","rate":42}]}', [["rate", "42", "rate: 42", "$.items.0.rate"]]],
    [
      "fix.patch",
      patch,
      [
        ["new_", "more", "new_ = 3;\nconst more", "src/a.ts, lines 11–12"],
        ["old", "old", "old", "src/a.ts, line 11 before the change"],
      ],
    ],
    [
      "both.patch",
      "--- a/x.ts\n+++ b/x.ts\n@@ -1,2 +1,2 @@\n-one = 1;\n-two = 2;\n+one = 3;\n+two = 4;\n",
      [
        ["= 3", "two = 4", "= 3;\ntwo = 4", "x.ts, lines 1–2"],
        ["= 1", "two = 2", "= 1;\ntwo = 2", "x.ts, lines 1–2 before the change"],
      ],
    ],
    ["study.ipynb", JSON.stringify(notebook), [["rate", "42", "rate = 42", "cell 2"]]],
    [
      "orders.csv",
      "Region,Sales,Year\nNorth,7.4,1\nSouth,3.1,2\nEast,9.9,3\n",
      [
        ["South", "9.9", "South\t3.1\nEast\t9.9", "rows 3–4, columns Region–Sales"],
        ["uth", "9.", "South\t3.1\nEast\t9.9", "rows 3–4, columns Region–Sales"],
      ],
    ],
  ]) {
    const page = await f.open(name, source);
    for (const [from, to, text, place] of selections) {
      await f.dragText(page, from, to);
      const quote = await answer(f, page);
      assert.deepEqual([quote.text, quote.source.place], [text, place], name);
    }
  }
});

test("a passage that is longer than the window is quoted whole, and marked as far as it is drawn", async (t) => {
  const f = documents(t);
  const lines = Array.from({ length: 400 }, (_, i) => `line ${i + 1}`);
  const page = await f.open("long.txt", lines.join("\n"));
  const place = (i, side) =>
    f.waitFor(
      `[data-index="${i}"] .value`,
      `(() => { const box = e.getBoundingClientRect(); return [box.${side} + (${side === "left" ? 1 : -1}), box.top + box.height / 2]; })()`,
    );
  const start = await place(2, "left");
  await page.controls.press(at(...start), cell, 1);
  await page.controls.move(at(start[0] + 20, start[1] + 20), 1);
  await page.controls.wheel(at(300, 300), 0, 24 * 130);
  await f.waitFor(".row-list", "!e.querySelector('[data-index=\"2\"]')");
  const end = await place(140, "right");
  await page.controls.move(at(...end), 1);
  await page.controls.release(at(...end), 1, true);
  const { source, text } = await answer(f, page);
  assert.equal(source.place, "lines 3–141");
  assert.equal(text, lines.slice(2, 141).join("\n"));
  f.waiting.marks = [{ id: 1, text, anchor: source.anchor }];
  await page.replies.refresh();
  assert.match((await f.colored()).join(), /line 141$/);
  await page.replies.reveal({ text, anchor: source.anchor });
  // The number of a row stands between its text and that of the one above.
  await until(async () => /^line 34line 4/.test((await f.colored()).join()), "back at its first line");
});

test("a drag from behind one line to before another is about what is between them", async (t) => {
  const f = documents(t);
  const page = await f.open("code.ts", "let first = 1;\nlet second = 2;\nlet third = 3;");
  await f.waitFor('.row-list > [data-index="2"]');
  await f.evaluate(`(() => {
    const textsIn = (index) => {
      const walker = document.createTreeWalker(document.querySelector(\`.row-list > [data-index="\${index}"]\`), NodeFilter.SHOW_TEXT);
      const found = [];
      while (walker.nextNode()) if (!walker.currentNode.parentElement.closest(".number")) found.push(walker.currentNode);
      return found;
    };
    const [behind, before] = [textsIn(0).at(-1), textsIn(2)[0]];
    getSelection().setBaseAndExtent(behind, behind.length, before, 0);
  })()`);
  const { source, text } = await quoted(f, page, async () => {
    assert.equal(await page.replies.act("reply"), true);
    await f.key(page, "Enter");
  });
  assert.deepEqual([text, source.place], ["let second = 2;", "line 2"]);
});

test("the source of a Markdown file is quoted as it stands there, with its lines", async (t) => {
  const f = documents(t);
  const page = await f.open("notes.md", NOTES);
  await f.dragText(page, "First", "point");
  assert.equal((await answer(f, page)).source.place, undefined);
  await page.controls.input({
    kind: "key",
    event: "down",
    key: "v",
    code: "KeyV",
    keyCode: 86,
    text: "v",
    modifiers: 0,
  });
  await f.waitFor(".layer .row-list .value");
  // The article is still there, behind its source.
  await f.evaluate("documentView().goTo(16)");
  const from = await f.waitFor(
    '.layer [data-index="16"] .value',
    "(() => { const box = e.getBoundingClientRect(); return [box.left + 30, box.top + box.height / 2, box.right - 40]; })()",
  );
  await f.drag(page, [from[0], from[1]], [from[2], from[1]]);
  const quote = await answer(f, page);
  assert.equal(quote.source.place, "line 17");
  assert.ok(NOTES.split("\n")[16].includes(quote.text), quote.text);
  assert.match(quote.text, /\[point\]\(https/, "neither translated nor completed");
});

test("Word, slides and PDF name the page or slide, and both where a passage goes over two", async (t) => {
  const f = documents(t);
  writePdf(join(f.directory, "book.pdf"), 0, 4);
  const letter = word(paragraph("First paragraph") + paragraph("Second paragraph"));
  const board = slides("Revenue grew", "Outlook unchanged");
  for (const [name, bytes, from, to, text, place] of [
    ["report.docx", letter, "rst", "Sec", "rst paragraph\nSec", "page 1"],
    ["board.pptx", board, "Revenue", "Outlook", "Revenue grew\nOutlook", "slide 1"],
    ["book.pdf", undefined, "tion 2 ", "3 - Fir", "tion 2 - First chapter\nSection 3 - Fir", "page 1"],
  ]) {
    const page = await f.open(name, bytes);
    await f.dragText(page, from, to);
    const quote = await answer(f, page);
    assert.deepEqual([quote.text, quote.source.place], [text, place], name);
  }
  // Small enough for two pages at a time.
  const page = await f.open("book.pdf");
  for (let step = 0; step < 5; step++) page.zoom(-1);
  await f.waitFor('[data-page-number="2"] .textLayer span');
  await f.dragText(page, "Section 22", "Section 1 ");
  const quote = await answer(f, page);
  assert.equal(quote.text, "Section 22 - First chapter\nChapter 2\nSection 1");
  assert.equal(quote.source.place, "pages 1–2");
  f.waiting.marks = [{ id: 1, text: quote.text, anchor: quote.source.anchor }];
  await page.replies.refresh();
  assert.deepEqual((await f.replies()).numbers, ["#1"]);
  assert.match((await f.colored()).join(), /^Section 22 - .*Section 1$/s);
});

test("the cells of a sheet are quoted by name and stay marked while it scrolls; a click only chooses one", async (t) => {
  const f = documents(t);
  const cellOf = (name) => `<c r="${name}" t="inlineStr"><is><t>${name} text</t></is></c>`;
  const rows = Array.from(
    { length: 90 },
    (_, row) => `<row r="${row + 1}">${["A", "B", "C"].map((c) => cellOf(c + (row + 1))).join("")}</row>`,
  );
  const page = await f.open("orders.xlsx", workbook(rows.join("")));
  const middle = async (row, column) => {
    const corners = { top: row, left: column, bottom: row, right: column };
    const [x, y] = await until(
      () =>
        f.evaluate(
          `(() => { const [box] = globalThis.documentView?.().rects({ sheet: 0, ...${JSON.stringify(corners)} }) ?? []; return box && [box.left + box.width / 2, box.top + box.height / 2]; })()`,
        ),
      "the sheet is drawn",
    );
    return [x, y];
  };
  await f.click(page, "#stage canvas");
  await f.evaluate("new Promise((done) => setTimeout(done, 60))");
  assert.equal((await f.replies()).open, "");
  await f.drag(page, await middle(2, 2), await middle(3, 3));
  const quote = await answer(f, page);
  assert.deepEqual([quote.text, quote.source.place], ["B2 text\tC2 text\nB3 text\tC3 text", "Orders!B2:C3"]);
  f.waiting.marks = [{ id: 4, text: quote.text, anchor: quote.source.anchor }];
  await page.replies.refresh();
  const marked = async () => {
    const { cells, numbers } = await f.replies();
    return [cells, numbers.join()].join(" ");
  };
  assert.equal(await marked(), "1 #4");
  await page.controls.wheel({ x: 300, y: 300, modifiers: 0 }, 0, 900);
  await until(async () => (await marked()) === "0 ", "the cells are out of view");
  await page.controls.wheel({ x: 300, y: 300, modifiers: 0 }, 0, -900);
  await until(async () => (await marked()) === "1 #4", "and back");
});

test("a click chooses a cell of a table; neither that nor a drag elsewhere says that it is meant", async (t) => {
  const f = documents(t);
  const page = await f.open("orders.csv", "Region,Sales\nNorth,7.4\nSouth,3.1\n");
  const quiet = async () => {
    await f.evaluate("new Promise((done) => setTimeout(done, 60))");
    return !page.replies.open;
  };
  await f.click(page, '.row-list > [data-index="1"] > :last-child');
  assert.equal(await f.evaluate("documentView().selection()"), "3.1");
  assert.ok(await quiet());
  await f.drag(page, [200, 460], [300, 500]);
  assert.equal(await f.evaluate("documentView().selection()"), "3.1");
  assert.ok(await quiet());
});

test("a passage in a long file is marked when its lines are drawn again", async (t) => {
  const f = documents(t);
  const page = await f.open("long.ts", Array.from({ length: 900 }, (_, i) => `const value${i} = ${i};`).join("\n"));
  await f.dragText(page, "value3", "value5");
  const { source, text } = await answer(f, page);
  assert.equal(source.place, "lines 4–6");
  f.waiting.marks = [{ id: 1, text, anchor: source.anchor }];
  await page.replies.refresh();
  const lines = ["value3 = 3;", "const value4 = 4;", "const value5"];
  const words = async () => (await f.colored()).join().replace(/\s+/g, " ").trim();
  assert.match(await words(), /^value3 = 3;.*const value4 = 4;.*const value5$/);
  await f.evaluate("documentView().goTo(600)");
  await until(async () => (await words()) === "", "its lines are gone");
  // Some rows above the view are drawn as well.
  await f.evaluate("documentView().goTo(12)");
  await until(async () => /const value5$/.test(await words()), "only its last line is drawn");
  assert.doesNotMatch(await words(), /value3/);
  await f.evaluate("documentView().goTo(1)");
  await until(async () => /^value3 = 3;/.test(await words()), "all of it again");
  assert.ok(lines.every((line) => text.includes(line)));
});

test("a label leads back to its passage, wherever the document stands by then, and a new page opens at it", async (t) => {
  const f = documents(t);
  writePdf(join(f.directory, "book.pdf"), 0, 9);
  const lines = Array.from({ length: 900 }, (_, i) => `const value${i} = ${i};`).join("\n");
  const web = `<!doctype html>${Array.from({ length: 90 }, (_, i) => `<p>Paragraph ${i} of the page.</p>`).join("")}`;
  for (const [name, source, from, to, away] of [
    ["long.ts", lines, "value3", "value5", "documentView().goTo(600)"],
    ["book.pdf", undefined, "Section 2 ", "Section 3", "documentView().goTo(9)"],
    ["long.html", web, "Paragraph 4", "page.", "scrollTo(0, 9999)"],
    ["long.md", web.replaceAll(/<[^>]+>/g, "\n\n"), "Paragraph 4", "page.", "documentView().root.scrollTo(0, 9999)"],
  ]) {
    const page = await f.open(name, source);
    await f.dragText(page, from, to);
    const { source: known, text } = await answer(f, page);
    const passage = { text, anchor: known.anchor };
    const inView = `(() => {
      const selection = getSelection();
      const box = selection.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : undefined;
      return box && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight ? String(selection) : "";
    })()`;
    await f.evaluate(away);
    assert.equal(await f.evaluate(inView), "", name);
    await page.replies.reveal(passage);
    await until(async () => (await f.evaluate(inView)).includes(to.trim()), `${name}: back at the passage`);
    await page.close();
    const again = await f.browser.page(join(f.directory, name));
    await again.resize(800, 600);
    // Asked for before anything of it is there.
    await again.replies.reveal(passage);
    await again.refresh();
    await until(async () => (await f.evaluate(inView)).includes(to.trim()), `${name}: opened at the passage`);
  }
});

test("a label leads back to the cells it quotes, on their sheet and however the table is sorted", async (t) => {
  const f = documents(t);
  const rows = Array.from({ length: 300 }, (_, i) => `Name ${i},${(i * 7) % 300}`);
  const table = await f.open("orders.csv", ["Name,Rate", ...rows].join("\n"));
  await f.dragText(table, "Name 3", "21");
  const quote = await answer(f, table);
  assert.equal(quote.text, "Name 3\t21");
  await f.click(table, '.head [data-col="1"]');
  await f.evaluate("documentView().goTo(280)");
  await table.replies.reveal({ text: quote.text, anchor: quote.source.anchor });
  const chosen = () => f.evaluate("documentView().selection()");
  await until(async () => (await chosen()) === "Name 3\t21", "the row in its new place");
  await f.click(table, 'input[placeholder="Filter rows"]');
  await f.type(table, "Name 200");
  await f.waitFor(".tools span", 'e.textContent === "1 row"');
  await table.replies.reveal({ text: quote.text, anchor: quote.source.anchor });
  await until(async () => (await chosen()) === "Name 3\t21", "a filter gives way");
  const cell = (name) => `<c r="${name}" t="inlineStr"><is><t>${name} text</t></is></c>`;
  const sheet = await f.open(
    "orders.xlsx",
    workbook(
      Array.from(
        { length: 300 },
        (_, row) => `<row r="${row + 1}">${cell(`A${row + 1}`)}${cell(`B${row + 1}`)}</row>`,
      ).join(""),
    ),
  );
  await sheet.replies.reveal({
    text: "",
    anchor: JSON.stringify({ sheet: 0, top: 200, left: 1, bottom: 201, right: 2 }),
  });
  await until(
    async () => (await f.evaluate("documentView().selection()")) === "A200 text\tB200 text\nA201 text\tB201 text",
    "the cells are chosen",
  );
  const [box] = await f.evaluate("documentView().rects({ sheet: 0, top: 200, left: 1, bottom: 201, right: 2 })");
  assert.ok(box.top > 0 && box.bottom < 600, `in view: ${JSON.stringify(box)}`);
});

test("a label that leads nowhere says so, in a page and in a sheet, and leaves the view where it is", async (t) => {
  const f = documents(t);
  const cell = (name) => `<c r="${name}" t="inlineStr"><is><t>${name} text</t></is></c>`;
  const sheet = await f.open("orders.xlsx", workbook(`<row r="1">${cell("A1")}</row>`));
  await sheet.replies.reveal({ text: "A1 text" });
  const page = await f.open("twice.html", "<!doctype html><p>The same words.</p>".repeat(2));
  await page.replies.reveal({ text: "The same words." });
  await f.said("notice", 2);
  assert.equal(await f.inspect("String(getSelection())"), "");
  const parts = Array.from({ length: 40 }, (_, i) => `## Part ${i}\n\nWords ${i}.`);
  const notes = await f.open("notes.md", parts.join("\n\n"));
  // From its source, where these are lines.
  await notes.replies.reveal({ text: "gone", anchor: JSON.stringify([3, 30, 0, 30, 4, "gone", "gone", 4]) });
  for (const notice of await f.said("notice", 3)) assert.match(notice, /not there any more, or not in one place only/);
  assert.equal(await f.evaluate("documentView().root.scrollTop"), 0);
});

test("a notebook selection includes the code and output between Markdown cells", async (t) => {
  const f = documents(t);
  const p = await f.open(
    "demo.ipynb",
    JSON.stringify({
      cells: [
        { cell_type: "markdown", source: "Sales **before** fees" },
        {
          cell_type: "code",
          source: "price = -100",
          execution_count: 3,
          outputs: [{ output_type: "stream", text: "loss: 100" }],
        },
        { cell_type: "markdown", source: "**After** fees: refund" },
      ],
    }),
  );
  await f.dragText(p, "before", "refund");
  const copy = await p.controls.selection();
  const quote = await answer(f, p);
  assert.match(copy, /price = -100\nloss: 100/);
  assert.equal(quote.text, copy);
  assert.equal(quote.source.place, "cells 1–3");
});
test("short selection across long paragraphs includes a whole fee in the middle", async (t) => {
  const f = documents(t);
  const p = await f.open(
    "long.md",
    "Source ".repeat(1050) + "Alpha\n\nThe fee is 19%.\n\nOmega " + " Price".repeat(1250),
  );
  await f.evaluate("document.querySelectorAll('article p')[1].scrollIntoView({block:'center'})");
  await f.dragText(p, "Alpha", "Omega");
  const copy = await p.controls.selection();
  assert.match(copy, /The fee is 19%/);
  assert.equal((await answer(f, p)).text, copy);
});
test("changing the middle of a statement removes its mark, not the comment", async (t) => {
  const f = documents(t);
  const make = (n) =>
    "<h1>Revenue</h1><p>North regional sales for this particular quarter in the calendar year increased by " +
    n +
    "%, net of all the taxes and adjustments recorded by the finance department.</p>";
  const p = await f.open("sales.html", make(14));
  await f.dragText(p, "North", "department.");
  await comment(f, p, "Why 14?");
  writeFileSync(p.file, make(41));
  await p.refresh();
  await until(async () => (await f.replies()).open === "field");
  assert.deepEqual(await f.colored(), []);
  const q = await quoted(f, p, () => f.key(p, "Enter"));
  assert.match(q.text, /14%/);
  assert.equal(q.comment, "Why 14?");
});
test("sorting and filtering a CSV never add rows to a reply", async (t) => {
  const f = documents(t);
  const p = await f.open("rates.csv", "Name,Rate\nAlpha,50\nBeta,10\nCedar,30\nDelta,20\nEcho,40\n");
  await f.dragText(p, "Alpha", "10");
  const copy = await p.controls.selection();
  const q = await answer(f, p);
  await f.click(p, '.head [data-col="1"]');
  await p.replies.reveal({ text: q.text, anchor: q.source.anchor });
  assert.equal(await p.controls.selection(), copy);
  await f.click(p, 'input[placeholder="Filter rows"]');
  await f.type(p, "Alpha");
  await f.waitFor(".tools span", "e.textContent==='1 row'");
  await p.replies.reveal({ text: q.text, anchor: q.source.anchor });
  assert.equal(await p.controls.selection(), copy);
  assert.equal(q.text, copy);
});

test("a patch marks just the selected side and copies it again on return", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "costs.patch",
    "--- a/cost.ts\n+++ b/cost.ts\n@@ -4,2 +4,2 @@\n-old = 5;\n-tax = 9;\n+fresh = 7;\n+tax = 11;\n",
  );
  await f.dragText(page, "fresh", "tax = 11");
  const q = await answer(f, page);
  assert.equal(q.text, "fresh = 7;\ntax = 11");
  const target = { text: q.text, anchor: q.source.anchor };
  f.waiting.marks = [{ id: 1, ...target }];
  await page.replies.refresh();
  assert.deepEqual(await f.colored(), ["fresh = 7;", "tax = 11"]);
  await page.replies.reveal(target);
  assert.equal(await page.controls.selection(), q.text);
});
test("a spreadsheet preserves empty corners and a replacement does not inherit the mark", async (t) => {
  const f = documents(t);
  const make = (cur) =>
    workbook(
      [1, 2, 3, 4]
        .map(
          (i) =>
            '<row r="' +
            i +
            '">' +
            ["A", "B", "C"]
              .map(
                (c) =>
                  '<c r="' +
                  c +
                  i +
                  '" t="inlineStr"><is><t>' +
                  (c + i === "B2" || c + i === "C3" ? "" : cur + c + i) +
                  "</t></is></c>",
              )
              .join("") +
            "</row>",
        )
        .join(""),
    );
  const p = await f.open("orders.xlsx", make("USD"));
  const mid = (n) =>
    until(() =>
      f.evaluate(
        "(()=>{const [b]=globalThis.documentView?.().rects({sheet:0,top:" +
          n +
          ",left:" +
          n +
          ",bottom:" +
          n +
          ",right:" +
          n +
          "})??[];return b&&[b.left+b.width/2,b.top+b.height/2]})()",
      ),
    );
  await f.drag(p, await mid(2), await mid(3));
  const q = await answer(f, p);
  assert.equal(q.text, "\tUSDC2\nUSDB3\t");
  const target = { text: q.text, anchor: q.source.anchor };
  f.waiting.marks = [{ id: 1, ...target }];
  await p.replies.refresh();
  assert.equal((await f.replies()).cells, 1);
  writeFileSync(p.file, make("EUR"));
  await p.refresh();
  await mid(2);
  await p.replies.reveal(target);
  assert.equal((await f.replies()).cells, 0);
  assert.notEqual(await p.controls.selection(), "\tEURC2\nEURB3\t");
});

/** Selects from one text of a web page to another and answers to it, and says what is marked and selected on the way back. */
async function roundTrip(f, page, from, to) {
  await f.dragText(page, from, to);
  const copied = await page.controls.selection();
  const { source, text } = await answer(f, page);
  assert.equal(text, copied);
  f.waiting.marks = [{ id: 1, text, anchor: source.anchor }];
  await page.replies.refresh();
  const marked = (await f.colored()).length;
  f.waiting.marks = [];
  await page.replies.reveal({ text, anchor: source.anchor });
  await until(
    async () => (await page.controls.selection()) === text,
    () => `back at ${text}`,
  );
  return { marked, place: source.place, text };
}

test("a web page is quoted as one sees it: no hidden words, lines and blank cells where they are, and every passage found again", async (t) => {
  const f = documents(t);
  const formula = katex.renderToString("x", { output: "htmlAndMathml" });
  const css =
    ".katex-mathml { position: absolute; clip: rect(1px, 1px, 1px, 1px); width: 1px; height: 1px; overflow: hidden; }";
  const cases = [
    [
      `<p>Rate ${formula} is <span style="display:none">NOT </span>final at 41%.</p>`,
      "Rate",
      "41%.",
      "Rate $x$ is final at 41%.",
    ],
    [
      `<p>Rate ${formula} is <span style="visibility:hidden">NOT </span>final.</p>`,
      "Rate",
      "final.",
      "Rate $x$ is final.",
    ],
    [`<p>10<br>20 ${formula}<br>30 in all.</p>`, "10", "30", "10\n20 $x$\n30"],
    ['<p>One <span style="user-select:none">[copy]</span> two.</p>', "One", "two.", "One two."],
    ['<h2 style="text-transform:uppercase">Net sales</h2>', "Net", "sales", "Net sales"],
    ['<div style="display:flex;gap:9px"><span>Sales</span><span>42</span></div>', "Sales", "42", "Sales\n42"],
    [
      "<table><tr><th>Region</th><th>Sales</th></tr><tr><td></td><td>42</td></tr></table>",
      "Region",
      "42",
      "Region\tSales\n\t42",
    ],
    ["<pre>if a:\n    b()\n    c()</pre>", "b()", "c()", "b()\n    c()"],
  ];
  for (const [i, [body, from, to, expected]] of cases.entries()) {
    const page = await f.open(`case${i}.html`, `<!doctype html><meta charset="utf-8"><style>${css}</style>${body}`);
    const { marked, text } = await roundTrip(f, page, from, to);
    assert.deepEqual([text, marked], [expected, 1]);
  }
  const code = await f.open("code.html", "<!doctype html><pre>if a:\n    b()\n    c()</pre>");
  await f.evaluate(
    "getSelection().setBaseAndExtent(document.querySelector('pre').firstChild, 6, document.querySelector('pre').firstChild, 21)",
  );
  assert.equal(await code.controls.selection(), "    b()\n    c()", "the first line keeps its indentation");
});

test("equal passages of a page are told apart by the words around them", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "rates.html",
    "<!doctype html><h2>North</h2><p>Correct.</p><h2>South</h2><p>Correct.</p><p>East: Correct.</p><p>Unique.</p>",
  );
  for (const [select, place] of [
    ["p:nth-of-type(2)", "after “South”"],
    ["p:nth-of-type(4)", undefined],
  ]) {
    await f.evaluate(`getSelection().selectAllChildren(document.querySelector("${select}"))`);
    const quote = await quoted(f, page, async () => {
      assert.ok(await page.replies.act("reply"));
      await f.key(page, "Enter");
    });
    assert.equal(quote.source.place, place);
  }
});

test("Word keeps blank cells, and says after which line one of several equal passages stands", async (t) => {
  const f = documents(t);
  const row = (...cells) => `<w:tr>${cells.map((text) => `<w:tc><w:tcPr/>${paragraph(text)}</w:tc>`).join("")}</w:tr>`;
  const grid = '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>';
  const body = ["North", "Correct.", "South", "Correct."].map(paragraph).join("");
  const table = `<w:tbl><w:tblPr/>${grid}${row("Region", "Sales", "Cost")}${row("East", "", "17")}</w:tbl>`;
  const page = await f.open("plan.docx", word(body + table + paragraph("End")));
  await f.dragText(page, "East", "17");
  assert.equal((await answer(f, page)).text, "East\t\t17");
  await f.dragText(page, "Correct.");
  assert.equal((await answer(f, page)).source.place, "page 1, after “North”");
});

test("a label leads back to a passage that is too long to be quoted whole", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "long.html",
    `<!doctype html>${Array.from({ length: 200 }, (_, i) => `<p>Paragraph ${i} of a page with more words.</p>`).join("")}`,
  );
  await f.evaluate("getSelection().selectAllChildren(document.body)");
  const { source, text } = await quoted(f, page, async () => {
    assert.ok(await page.replies.act("reply"));
    await f.key(page, "Enter");
  });
  assert.match(text, /the middle is left out/);
  await page.replies.reveal({ text, anchor: source.anchor });
  await until(async () => /Paragraph 199/.test(await page.controls.selection()), "all of it is selected");
});

test("words in a component of the page can be copied and answered to, too", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "card.html",
    `<!doctype html><x-card></x-card><script>customElements.define("x-card", class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: "open" }).innerHTML = "<p style='font:20px monospace'>Words of a card.</p>"; } });</script>`,
  );
  await f.drag(page, [12, 40], [200, 40]);
  await until(async () => (await page.controls.selection()).startsWith("Words of"), "its words are copied");
  await page.replies.act("reply");
  await f.key(page, "Enter");
  assert.match((await f.said())[0].text, /^Words of/);
});
