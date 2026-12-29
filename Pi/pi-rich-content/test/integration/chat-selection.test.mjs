import assert from "node:assert/strict";
import { test } from "node:test";
import { picturePassage } from "../../src/replies/picture-region.ts";
import { replyChat, rowOf } from "../support/reply-chat.mjs";

test("selected parts share one quotation allowance without losing the text of Copy", async (t) => {
  const c = replyChat(t, { columns: 240, source: ["A".repeat(3200), "B".repeat(3200)].join("\n\n") });
  await c.replies.select();
  c.type(" ", "\x1b[B", " ");
  const copied = [];
  c.scope.copy = async (text) => copied.push(text);
  c.type("\x03", "\r", "\r");
  assert.equal(copied[0].replace(/\s/g, "").length, 6400);
  for (const part of c.passages()) {
    assert.ok(part.text.length <= 3000);
    assert.match(part.text, /the middle is left out/);
  }
});

test("a drag in a chat table takes the rectangle, including blank cells and no neighboring amounts", async (t) => {
  const source =
    "| Month | Net | Tax | Extra |\n|---|---|---|---|\n| May | 1100 |  | 9000 |\n| June | 1400 | 2200 | 8800 |";
  const c = replyChat(t, { source, columns: 80 });
  const at = (value) => {
    const rows = c.lines();
    const y = rows.findIndex((line) => line.includes(value));
    return [rows[y].indexOf(value), y];
  };
  await c.replies.select();
  c.drag(at("2200"), at("1100"));
  c.resize(32);
  c.type("\r", "\r");
  assert.deepEqual(
    c.passages().map(({ text }) => text),
    ["1100\t\n1400\t2200"],
  );
  assert.equal(c.passages()[0].source.place, "cells “Net”–“Tax” of “May”–“June”");
  c.resize(80);
  assert.deepEqual(c.marked().join("").replace(/\s+/g, ""), "110014002200");
});

test("a region without a file opens a comment, and a click on its number edits only that region's reply", (t) => {
  const c = replyChat(t);
  const part = picturePassage("Plot", undefined, {
    picture: "a".repeat(43),
    item: "answer:0",
    x: 10,
    y: 20,
    width: 40,
    height: 60,
    naturalWidth: 100,
    naturalHeight: 100,
  });
  const quote = { passages: [part], comment: "" };
  c.replies.fromPage(quote);
  assert.match(c.box().rows[0], /Region/);
  c.write("Higher?");
  c.type("\r");
  assert.deepEqual(c.comments(), ["Higher?"]);
  c.replies.fromPage({ ...quote, id: 1 });
  c.write(" Why?");
  c.type("\r");
  assert.deepEqual(c.comments(), ["Higher? Why?"]);
  c.replies.show(part);
  assert.deepEqual(c.opened, [[undefined, { text: part.text, anchor: part.source.anchor }]]);
  assert.match(c.replies.fromPage({ ...quote, id: 1, passages: [{ ...part, text: "Another region." }] }), /no longer/);
  assert.equal(c.box(), undefined);
});

test("a thousand answers cost no parsing off, and moving the cursor reads only the visible ones", async (t) => {
  const c = replyChat(t, { source: Array.from({ length: 1000 }, (_, index) => "Answer " + index + ".") });
  const reads = new Set();
  for (const [i, message] of c.messages.entries()) {
    const markdown = message.markdownSlots[0].markdown;
    markdown.blocks = undefined;
    const previous = markdown.cachedTokens;
    Object.defineProperty(markdown, "cachedTokens", {
      configurable: true,
      get() {
        reads.add(i);
        return previous;
      },
      set(value) {
        Object.defineProperty(this, "cachedTokens", { configurable: true, writable: true, value });
      },
    });
  }
  c.move([2, 1]);
  c.lines();
  assert.equal(reads.size, 0);
  await c.replies.select();
  for (let i = 1; i < 38; i += 2) {
    c.move([2, i]);
    c.lines();
  }
  assert.equal(reads.size, 19);
  c.press([2, 13]);
  c.type("\r", "\r");
  assert.equal(c.passages()[0].text, "Answer 6.");
});

test("a chosen block follows an earlier answer that gets taller without rewrapping the chosen words", async (t) => {
  const c = replyChat(t, { source: ["Before.", "The chosen one."] });
  await c.replies.select();
  c.press([2, 3]);
  const first = c.messages[0];
  first.updateContent({ ...first.lastMessage, content: [{ type: "text", text: "Before.\n\nNot the one." }] });
  c.screen.renderNow();
  c.type("\r", "\r");
  assert.deepEqual(
    c.passages().map((part) => part.text),
    ["The chosen one."],
  );
});

test("hover changes no letter, and clicks over two answers open one editable reply", async (t) => {
  const c = replyChat(t, { source: ["First.\n\nSecond.", "Third.\n\nLast."] });
  const plain = c.lines();
  const at = (word) => [2, plain.findIndex((line) => line.includes(word))];
  await c.replies.select();
  c.move(at("Third"));
  assert.deepEqual(c.lines().slice(0, -1), plain.slice(0, -1));
  assert.match(c.screen.getScreenLines()[at("Third")[1]], /\x1b\[4;53;7m/);
  c.press(at("First"));
  c.press(at("Third"));
  assert.match(c.lines().join("\n"), /2 blocks.*Reply.*Ask aside.*Copy.*Clear/);
  assert.deepEqual(c.copied, []);
  c.clickOn("Reply");
  assert.match(c.box().rows[0], /2 passages/);
  c.write("Why both?");
  c.type("\r");
  assert.deepEqual(
    c.passages().map(({ text }) => text),
    ["First.", "Third."],
  );
  assert.deepEqual(c.comments(), ["Why both?"]);
  c.press(at("Third"));
  assert.match(c.box().rows.join(" "), /Why both/);
  c.write("!");
  c.type("\r");
  assert.deepEqual(c.comments(), ["Why both?!"]);
});

test("Alt starts a set on press in a terminal without hover, and Escape rolls a drag back", (t) => {
  const c = replyChat(t);
  const { type, lines, drag, press } = c;
  type("\x1b[<8;2;2M");
  assert.match(lines().join("\n"), /1 block · paragraph/);
  type("\x1b[<8;2;2m");
  drag([1, rowOf(4)], [1, rowOf(2)]);
  assert.match(lines().join("\n"), /4 blocks/);
  type("\x1b[<0;2;12M", "\x1b[<32;2;16M", "\x1b");
  assert.match(lines().join("\n"), /4 blocks/);
  type("\x1b");
  assert.doesNotMatch(lines().join("\n"), /blocks/);
  type("\x1b[<8;2;4M", "\x1b[<8;2;4m");
  assert.match(lines().join("\n"), /5 blocks/);
  c.clickOn("Clear");
  c.clickOn("Done");
  assert.doesNotMatch(lines().join("\n"), /Done|Clear/, "a finger has a way out, too");
  type("\x1b[<8;2;4M", "\x1b[<8;2;4m");
  c.clickOn("Clear");
  press([1, rowOf(3)]);
  type("\r", "\r");
  assert.deepEqual(
    c.passages().map(({ text }) => text),
    ["Paragraph 3 says something of its own."],
  );
});

test("the keys can widen to a list, refine to an item and extend to the next item", async (t) => {
  const c = replyChat(t, { source: "Before.\n\n- One\n- Two\n- Three\n\nLater." });
  await c.replies.select();
  c.type("\x1b[B", "\x1b[C", " ", "\x1b[D", " ");
  assert.match(c.lines().join("\n"), /1 block · list/);
  c.type("\x1b[C", " ", "\x1b[1;2B");
  assert.match(c.lines().join("\n"), /2 blocks · item 2/);
  c.type("\r", "\r");
  assert.deepEqual(
    c.passages().map(({ text }) => text),
    ["• One", "• Two"],
  );
  assert.deepEqual(c.typed, []);
});

test("leaving the mode after Select gives the next drag and the next comment back to Pi", (t) => {
  const c = replyChat(t, { source: "First line.\n\nSecond line." });
  c.drag([1, 1], [5, 1]);
  c.clickOn("Select");
  c.type("\x1b");
  c.drag([1, 3], [6, 3]);
  assert.equal(c.screen.getActiveSelectionText(), "Second");
  c.clickOn("Reply");
  c.type("\r");
  assert.deepEqual(
    c.passages().map(({ text }) => text),
    ["Second"],
  );
});

test("a native selection and whole blocks can be copied and sent aside together", async (t) => {
  const c = replyChat(t);
  const copied = [];
  c.scope.copy = async (text) => copied.push(text);
  c.drag([1, rowOf(0)], [9, rowOf(0)]);
  c.clickOn("Select");
  c.press([2, rowOf(3)]);
  c.clickOn("Copy");
  assert.deepEqual(copied, ["Paragraph\n\nParagraph 3 says something of its own."]);
  let sent;
  c.replies.asides.open = async (reply) => {
    sent = reply;
    return true;
  };
  await c.replies.aside();
  assert.deepEqual(
    sent.passages.map(({ text }) => text),
    copied[0].split("\n\n"),
  );
  assert.doesNotMatch(c.lines().join("\n"), /blocks/);
});

test("a block goes by the name a page would give it, and says which one it is among equal ones", async (t) => {
  const source = [
    "# Rates",
    "Correct.",
    "| Name | Rate |\n|---|---|\n| Pi | 42 |\n| Rex | 7 |",
    "## North",
    "Correct.",
    "> It fell.",
    "1. One\n2. Two",
    "~~~js\nlet x = 1;\n~~~",
    "$$x^2$$",
  ].join("\n\n");
  const c = replyChat(t, { source, columns: 100 });
  await c.replies.select();
  const names = [];
  for (const words of ["Rates", "Correct.", "Rate", "42", "Pi", "Correct.", "It fell.", "Two", "let x"]) {
    const heading = { 2: "Name", 5: "North" }[names.length];
    c.clickOn(words, heading ? c.lines().findIndex((line) => line.includes(heading)) : 0);
    names.push(/block · (.*?) │/.exec(c.lines().join("\n"))[1]);
    c.clickOn("Clear");
  }
  assert.deepEqual(names, [
    "section “Rates”",
    "Rates · paragraph",
    "Rates · column title",
    "Rates · cell “Rate” of “Pi”",
    "Rates · cell “Name”",
    "North · paragraph",
    "North · quotation",
    "North · item 2",
    "North · code (js)",
  ]);
  c.clickOn("Correct.");
  c.clickOn("42");
  c.type("\r", "\r");
  assert.deepEqual(
    c.passages().map(({ source: { place } }) => place),
    ["paragraph under “Rates”, after “Rates”", "cell “Rate” of “Pi” under “Rates”"],
  );
});

test("without an answer there is nothing to choose, and one hears where there is", async (t) => {
  const c = replyChat(t, { source: "" });
  await c.replies.select();
  assert.deepEqual([c.notes.length, /Done/.test(c.lines().join())], [1, false]);
  assert.match(c.notes[0], /no answer to choose from yet.*Select in its title/);
});
