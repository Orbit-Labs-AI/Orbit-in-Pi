import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { documents } from "../support/documents.mjs";
import { slides, word, workbook } from "../support/ooxml.mjs";
import { writePdf } from "../support/pdf.mjs";

const BOARD = `<!doctype html><meta charset="utf-8"><style>body { font: 16px/1.7 sans-serif; margin: 28px; }</style>
<p id="a">EMEA grew by 14 percent, <a href="#there">see there</a>, while the Americas stayed flat.</p>
<p id="b">Nobody expected that.</p><button id="go">Go</button>`;
/** A place of the page without anything in it. */
const FAR = [760, 580];
/** For what must not happen: the page has had the time for it. */
const pause = (f, ms = 60) => f.inspect(`new Promise((done) => setTimeout(done, ${ms}))`);
const opened = (f, state) =>
  until(
    async () => (await f.replies()).open === state,
    () => `the page shows ${state || "nothing"}`,
  );

/** Answers to what is dragged over, and lets the reply wait at the prompt with its number. */
async function answerTo(f, page, from, to, words) {
  await f.dragText(page, from, to);
  await opened(f, "bar");
  await page.replies.act("reply");
  await opened(f, "field");
  if (words) await f.type(page, words);
  await f.key(page, "Enter");
  await opened(f, "");
  const { anchor, comment, place, text } = f.log.findLast(([name]) => name === "quote")[1];
  f.waiting.marks.push({ id: f.waiting.marks.length + 1, anchor, comment, place, text });
  await page.replies.refresh();
  f.log.length = 0;
}

async function board(t, options) {
  const f = documents(t, options);
  const page = await f.open("board.html", BOARD);
  await answerTo(f, page, "EMEA", "Americas", "Whch one?");
  return { f, page };
}

test("a click on the marked words opens their comment there, and saves it as a change of the same reply", async (t) => {
  const { f, page } = await board(t);
  await f.pressMark(page);
  await opened(f, "field");
  const { buttons, title } = await f.replies();
  assert.deepEqual([title, buttons], ["Reply #1", ["Delete", "CancelEsc", "SaveEnter"]]);
  await f.type(page, " Or both?");
  await f.key(page, "Enter");
  const [said] = await f.said();
  assert.deepEqual([said.id, said.comment, said.remove], [1, "Whch one? Or both?", undefined]);
  const [{ anchor, place, text }] = f.waiting.marks;
  assert.deepEqual(
    said.passages,
    [{ anchor, place, text }],
    "what it is about travels along, so a number alone decides nothing",
  );
  await opened(f, "");
});

test("the number opens it too, by mouse and with the keyboard, and Delete removes the reply", async (t) => {
  const { f, page } = await board(t);
  await f.pressButton(page, "#1");
  await opened(f, "field");
  await f.key(page, "Escape");
  await opened(f, "");
  await f.pressButton(page, "#1");
  await opened(f, "field");
  await f.key(page, "Tab");
  await f.key(page, "Enter");
  const [said] = await f.said();
  assert.deepEqual([said.id, said.remove], [1, true]);
  await opened(f, "");
  f.log.length = 0;
  await f.pressMark(page);
  await opened(f, "field");
  await f.pressButton(page, "Delete");
  assert.equal((await f.said())[0].remove, true);
});

test("the keyboard stays on a reply number when the field closes and when the marks are drawn anew", async (t) => {
  const { f, page } = await board(t);
  const focused = () => f.inspect("document.activeElement.localName");
  await f.inspect(`document.addEventListener("keydown", (event) => {
    if (event.key === "Enter") event.preventDefault();
  }); document.querySelector("#go").focus()`);
  await f.key(page, "Tab");
  assert.equal(await focused(), "pi-replies", "Tab reaches the number");
  await f.key(page, "Enter");
  await opened(f, "field");
  await f.key(page, "Escape");
  await opened(f, "");
  assert.equal(await focused(), "pi-replies", "Escape gives the keyboard back to that number");
  await page.replies.refresh();
  assert.equal(await focused(), "pi-replies", "the same number still has the keyboard");
  await f.key(page, "Enter");
  await opened(f, "field");
  assert.equal((await f.replies()).title, "Reply #1");
});

test("a redraw between pressing and releasing a number keeps the click and opens the latest comment", async (t) => {
  const { f, page } = await board(t);
  const press = page.controls.press.bind(page.controls);
  t.mock.method(page.controls, "press", async (...args) => {
    const point = await press(...args);
    f.waiting.marks[0].comment = "Which day?";
    await page.replies.refresh();
    return point;
  });
  await f.pressButton(page, "#1");
  assert.equal((await f.replies()).title, "Reply #1");
  await f.key(page, "Enter");
  assert.equal((await f.said())[0].comment, "Which day?");
});

test("two replies to the same words have numbers that can be pressed separately", async (t) => {
  const { f, page } = await board(t);
  f.waiting.marks.push({ ...f.waiting.marks[0], id: 2, comment: "A second question." });
  await page.replies.refresh();
  for (const id of [1, 2]) {
    await f.pressButton(page, `#${id}`);
    await opened(f, "field");
    assert.equal((await f.replies()).title, `Reply #${id}`);
    await f.key(page, "Escape");
    await opened(f, "");
  }
});

test("a link in a marked passage stays a link, and what the page lays over it is pressed instead", async (t) => {
  const { f, page } = await board(t);
  const middle = (selector) =>
    f.inspect(
      `(({ left, top, width, height }) => [left + width / 2, top + height / 2])(document.querySelector("${selector}").getBoundingClientRect())`,
    );
  await f.pressAt(page, await middle("#a a"));
  await pause(f);
  assert.deepEqual([(await f.replies()).open, await f.inspect("location.hash")], ["", "#there"]);
  await f.inspect(
    `document.body.insertAdjacentHTML("beforeend", "<div id='over' style='position:fixed;inset:0;background:#fffa'>A dialog</div>")`,
  );
  await f.pressAt(page, [60, 40]);
  await pause(f);
  assert.equal((await f.replies()).open, "");
  await f.inspect("document.querySelector('#over').remove()");
  await f.pressAt(page, await middle("#b"));
  await pause(f);
  assert.equal((await f.replies()).open, "", "what is not marked is only text");
});

test("marked words in a component of the page open their comment, and a link around one stays a link", async (t) => {
  const f = documents(t);
  const card = (content) => `<x-card data-says="${content}"></x-card>`;
  const page = await f.open(
    "cards.html",
    `<!doctype html><style>p, x-card { font: 20px monospace; display: block; margin: 20px 0 }</style>
    <p>${card("Words of a card.")}</p><a href="#there">${card("Words of a link.")}</a>
    <script>customElements.define("x-card", class extends HTMLElement {
      connectedCallback() { this.attachShadow({ mode: "open" }).append(this.dataset.says); }
    });</script>`,
  );
  const [first, second] = await f.inspect(
    "[...document.querySelectorAll('x-card')].map((card) => card.getBoundingClientRect().top + 10)",
  );
  await f.drag(page, [12, first], [160, first]);
  await until(async () => (await page.controls.selection()).startsWith("Words of"), "its words are selected");
  await page.replies.act("reply");
  await opened(f, "field");
  await f.key(page, "Enter");
  const [{ anchor, text }] = await f.said();
  await opened(f, "");
  f.waiting.marks = [{ id: 1, anchor, comment: "", text }];
  await page.replies.refresh();
  await f.pressAt(page, [60, first]);
  await opened(f, "field");
  await f.key(page, "Escape");
  await opened(f, "");
  await f.pressAt(page, [60, second]);
  await until(async () => (await f.inspect("location.hash")) === "#there", "the link is followed");
  assert.equal((await f.replies()).open, "");
});

test("a drag in a marked passage selects as everywhere, also up to the number at its end", async (t) => {
  const { f, page } = await board(t);
  for (const [from, to, words] of [
    ["grew", "percent", "grew by 14 percent"],
    ["while", "Americas", "while the Americas"],
    ["while", "stayed", "while the Americas stayed"],
  ]) {
    await f.dragText(page, from, to);
    await opened(f, "bar");
    assert.equal(await f.inspect("String(getSelection())"), words);
    await f.key(page, "Escape");
    await opened(f, "");
  }
});

test("written words go only when one has read that they will: by Escape, by Cancel and by a press elsewhere", async (t) => {
  const { f, page } = await board(t);
  const note = async () => (await f.replies()).note;
  await f.pressMark(page);
  await opened(f, "field");
  await f.pressAt(page, FAR);
  await opened(f, "");
  await f.pressMark(page);
  await opened(f, "field");
  await f.type(page, " More.");
  await f.key(page, "Escape");
  assert.equal(await note(), "Enter saves · Esc discards");
  assert.ok((await f.replies()).buttons.includes("DiscardEsc"));
  await f.type(page, " And more.");
  assert.equal(await note(), "", "whoever goes on writing is asked again");
  await f.pressAt(page, FAR);
  assert.equal(await note(), "Enter saves · Esc discards");
  await f.type(page, " Still here.");
  assert.equal(await note(), "", "and the keyboard is where the note says");
  await f.pressButton(page, "Cancel");
  await f.pressButton(page, "Discard");
  await opened(f, "");
  assert.deepEqual(await f.said("quote", 0), []);
  await f.pressMark(page);
  await opened(f, "field");
  await f.key(page, "Enter");
  assert.equal((await f.said())[0].comment, "Whch one?", "the comment is what it was");
});

test("Enter saves after the discard warning, even when Delete had the keyboard", async (t) => {
  const { f, page } = await board(t);
  await f.pressMark(page);
  await opened(f, "field");
  await f.type(page, " Or both?");
  await f.key(page, "Tab");
  await f.key(page, "Escape");
  assert.match((await f.replies()).note, /Enter saves/);
  await f.key(page, "Enter");
  const [said] = await f.said();
  assert.deepEqual([said.id, said.comment, said.remove], [1, "Whch one? Or both?", undefined]);
});

test("another mark does not take the place of a comment that is being written", async (t) => {
  const { f, page } = await board(t);
  await answerTo(f, page, "Nobody", "that", "Who?");
  await f.pressMark(page, 1);
  await opened(f, "field");
  await f.type(page, " Really?");
  await f.pressMark(page, 0);
  const { note, title } = await f.replies();
  assert.deepEqual([title, note], ["Reply #2", "Enter saves · Esc discards"]);
  await f.pressButton(page, "Save");
  assert.deepEqual([(await f.said())[0].id, (await f.said())[0].comment], [2, "Who? Really?"]);
  await opened(f, "");
  await f.pressMark(page, 0);
  await opened(f, "field");
  assert.equal((await f.replies()).title, "Reply #1");
});

test("Tab goes through the buttons and comes back to the comment, never into the page behind it", async (t) => {
  const { f, page } = await board(t);
  await f.pressMark(page);
  await opened(f, "field");
  for (let step = 0; step < 4; step++) await f.key(page, "Tab");
  await f.type(page, "!");
  await f.key(page, "Tab", 9, 8);
  await f.key(page, "Enter");
  assert.equal((await f.said())[0].comment, "Whch one?!", "back from the last button, and with Shift to it");
});

test("a comment Pi refuses stays in its field, and the user hears of it", async (t) => {
  let refuses = true;
  const [notices, taken] = [[], []];
  const none = () => undefined;
  const events = {
    ...Object.fromEntries(["send", "copy", "open", "question", "caret"].map((name) => [name, none])),
    notice: (text) => notices.push(text),
    marks: () => ({ marks: [], bar: { shown: true, reply: "", aside: "" } }),
    quote: ({ comment }) => !refuses && taken.push(comment) > 0,
  };
  const f = documents(t, { events: () => events });
  const page = await f.open("board.html", BOARD);
  await f.dragText(page, "Nobody", "that");
  await opened(f, "bar");
  await page.replies.act("reply");
  await f.type(page, "Who?");
  await f.key(page, "Enter");
  await until(() => notices.length === 1);
  assert.match(notices[0], /could not be taken/);
  assert.equal((await f.replies()).open, "field");
  refuses = false;
  await f.key(page, "Enter");
  await opened(f, "");
  assert.deepEqual(taken, ["Who?"]);
});

test("in a modal dialog a comment is written and opened as elsewhere, and is not lost when the dialog closes", async (t) => {
  const f = documents(t);
  const dialog = `<dialog style="transform: translate(20px, 10px); overflow: hidden; width: 260px; height: 120px">
    <p id="d">Terms of the offer.</p></dialog>`;
  const page = await f.open("board.html", BOARD + dialog);
  await f.inspect("document.querySelector('dialog').showModal()");
  await f.dragText(page, "Terms", "offer");
  await opened(f, "bar");
  await f.pressButton(page, "Reply");
  await opened(f, "field");
  await f.type(page, "Until?");
  await f.key(page, "ArrowLeft", 37);
  await f.inspect("document.querySelector('dialog').close()");
  await until(() => f.inspect("document.activeElement.localName === 'pi-replies'"), "the field has the keyboard again");
  await f.type(page, " when");
  await f.key(page, "Enter");
  const [{ anchor, comment, text }] = await f.said();
  assert.deepEqual([text, comment], ["Terms of the offer", "Until when?"]);
  await opened(f, "");
  f.waiting.marks = [{ id: 1, anchor, comment, text }];
  await f.inspect("document.querySelector('dialog').showModal()");
  await page.replies.refresh();
  await f.pressButton(page, "#1");
  await opened(f, "field");
  assert.equal((await f.replies()).title, "Reply #1");
});

test("a large page that keeps changing is read again only now and then", async (t) => {
  const { f } = await board(t);
  const readings = await f.inspect(`new Promise((done) => {
    const native = document.createTreeWalker;
    let readings = 0;
    // As long as a page of many thousand words takes.
    document.createTreeWalker = function (...args) {
      readings++;
      for (const until = performance.now() + 40; performance.now() < until;);
      return native.apply(this, args);
    };
    const clock = document.body.appendChild(document.createElement("output"));
    const ticking = setInterval(() => (clock.textContent = performance.now()), 10);
    setTimeout(() => (clearInterval(ticking), done(readings)), 1500);
  })`);
  assert.ok(readings > 0 && readings <= 5, `${readings} readings in 1.5 s`);
});

test("a comment that is being changed survives a change of the file, with its number and what it was before", async (t) => {
  const { f, page } = await board(t);
  await f.pressMark(page);
  await opened(f, "field");
  await f.type(page, " Or");
  writeFileSync(page.file, BOARD.replace('<p id="b">', '<p>Something new.</p><p id="b">'));
  await page.refresh();
  await opened(f, "field");
  assert.equal((await f.replies()).title, "Reply #1");
  await f.key(page, "Escape");
  assert.equal((await f.replies()).note, "Enter saves · Esc discards", "it still differs from what is at the prompt");
  await f.type(page, " both?");
  await f.key(page, "Enter");
  const [said] = await f.said();
  assert.deepEqual([said.id, said.comment, said.passages.length], [1, "Whch one? Or both?", 1]);
});

test("a reply to several passages has one number at each, and is changed as a whole from any of them", async (t) => {
  const { f, page } = await board(t);
  await answerTo(f, page, "Nobody", "that");
  const [one, other] = f.waiting.marks;
  f.waiting.marks = [one, { ...other, id: 1, comment: one.comment }];
  await page.replies.refresh();
  assert.deepEqual((await f.replies()).numbers, ["#1", "#1"]);
  await f.pressMark(page, 1);
  await opened(f, "field");
  assert.equal((await f.replies()).title, "Reply #1 · 2 passages");
  await f.type(page, " Compare them.");
  await f.key(page, "Enter");
  const [said] = await f.said();
  assert.deepEqual([said.id, said.comment], [1, "Whch one? Compare them."]);
  assert.deepEqual(
    said.passages.map(({ text }) => text),
    [one.text, other.text],
  );
});

const cellOf = (name) => `<c r="${name}" t="inlineStr"><is><t>${name} text</t></is></c>`;
const SHEET = [1, 2, 3, 4]
  .map((row) => `<row r="${row}">${["A", "B", "C"].map((c) => cellOf(c + row)).join("")}</row>`)
  .join("");
const paragraph = (text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
for (const [name, content, from, to] of [
  ["notes.md", "# Notes\n\nThe first paragraph, with $x^2$ in it.\n\nThe second one.", "first", "in it"],
  ["code.ts", "let first = 1;\n  let second = 2;\nlet third = 3;", "first", "second"],
  ["values.json", '{"items":[{"name":"Pi","rate":42}]}', "rate", "42"],
  [
    "fix.patch",
    "--- a/x.ts\n+++ b/x.ts\n@@ -1,2 +1,2 @@\n-one = 1;\n-two = 2;\n+one = 3;\n+two = 4;\n",
    "= 3",
    "two = 4",
  ],
  ["orders.csv", "Region,Sales,Year\nNorth,7.4,1\nSouth,3.1,2\nEast,9.9,3\n", "South", "9.9"],
  ["report.docx", word(paragraph("First paragraph") + paragraph("Second paragraph")), "First", "Sec"],
  ["board.pptx", slides("Revenue grew", "Outlook unchanged"), "Revenue", "grew"],
  ["book.pdf", undefined, "Section 2 ", "chapter"],
])
  test(`in ${name} a press on what is marked, and on its number, opens the comment`, async (t) => {
    const f = documents(t);
    if (!content) writePdf(join(f.directory, name), 0, 4);
    const page = await f.open(name, content);
    await answerTo(f, page, from, to, "Why?");
    await f.pressMark(page);
    await opened(f, "field");
    assert.equal((await f.replies()).title, "Reply #1");
    await f.type(page, "?");
    await f.key(page, "Enter");
    const [said] = await f.said();
    assert.deepEqual([said.id, said.comment, said.passages[0].text], [1, "Why??", f.waiting.marks[0].text]);
    await opened(f, "");
    await f.pressButton(page, "#1");
    await opened(f, "field");
  });

test("in a sheet the frame around the cells opens the comment, and a cell beside it is only chosen", async (t) => {
  const f = documents(t);
  const page = await f.open("orders.xlsx", workbook(SHEET));
  const middle = (row, column) =>
    until(
      () =>
        f.evaluate(`(() => {
          const [box] = globalThis.documentView?.().rects({ sheet: 0, top: ${row}, bottom: ${row}, left: ${column}, right: ${column} }) ?? [];
          return box && [box.left + box.width / 2, box.top + box.height / 2];
        })()`),
      "the sheet is drawn",
    );
  await f.drag(page, await middle(2, 2), await middle(3, 3));
  await opened(f, "bar");
  await page.replies.act("reply");
  await f.type(page, "Check these.");
  await f.key(page, "Enter");
  const [{ anchor, comment, text }] = await f.said();
  await opened(f, "");
  f.waiting.marks = [{ id: 4, anchor, comment, text }];
  await page.replies.refresh();
  await f.pressAt(page, await middle(4, 1));
  await pause(f);
  assert.equal((await f.replies()).open, "");
  await f.pressAt(page, await middle(3, 2));
  await opened(f, "field");
  await f.key(page, "Enter");
  assert.deepEqual([(await f.said("quote", 2))[1].id, (await f.said("quote", 2))[1].comment], [4, "Check these."]);
});
