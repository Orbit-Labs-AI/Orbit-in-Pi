import assert from "node:assert/strict";
import { test } from "node:test";
import { tui } from "../support/host.mjs";
import { PARAGRAPHS, replyChat, rowOf } from "../support/reply-chat.mjs";

const ENTER = "\r";
const ESCAPE = "\x1b";
const TAB = "\t";
const FIRST = "Paragraph 1 says something of its own.";

test("Reply opens a box below its passage, Enter puts the comment at the prompt, and the passage keeps its number", (t) => {
  const { box, comments, marked, numbers, passages, replyToParagraph, screen, typed, type, write } = replyChat(t);
  replyToParagraph(1);
  assert.equal(box().top, rowOf(1) + 1);
  assert.match(box().rows[0], /^╭ Reply · “Paragraph 1 says something/);
  assert.match(box().rows[1], /Your comment/);
  assert.deepEqual(marked(), [FIRST], "the selection is gone, and still one sees what the comment is about");
  assert.deepEqual(numbers(), []);
  write("Which one?");
  type("\x1b[13;2u");
  write("数据?");
  assert.match(box().rows[2], /数据\?/);
  assert.deepEqual(comments(), [], "nothing is at the prompt before it is saved");
  type(ENTER);
  assert.equal(box(), undefined);
  assert.deepEqual(comments(), ["Which one?\n数据?"]);
  assert.equal(passages()[0].text, FIRST);
  assert.deepEqual([marked(), numbers()], [[FIRST], [[rowOf(1), "#1"]]]);
  assert.equal(screen.hasActiveSelection(), false);
  type("x");
  assert.deepEqual(typed, ["x"], "the prompt has the keyboard again, and got nothing of the comment");
});

test("a click on the marked words or on their number opens the box there, with the comment in it", (t) => {
  const { box, clickOn, comments, prompt, replyToParagraph, type, write } = replyChat(t);
  replyToParagraph(1);
  write("Whch one?");
  type(ENTER);
  clickOn("1 says something");
  assert.equal(box().top, rowOf(1) + 1);
  assert.match(box().rows[0], /^╭ Reply #1 · “/);
  assert.match(box().rows[1], /Whch one\?/);
  type(...Array.from({ length: 9 }, () => "\x7f"));
  write("Which one?");
  type(ENTER);
  assert.deepEqual([comments(), prompt.list.length], [["Which one?"], 1], "changed, not added once more");
  clickOn(" #1");
  assert.match(box().rows[1], /Which one\?/);
  type(ENTER);
  clickOn("Paragraph 2");
  assert.equal(box(), undefined, "what is not marked is only text");
});

test("a press inside Pi's search box does not open a comment hidden underneath it", (t) => {
  const { box, lines, press, replyTo, screen, type, write } = replyChat(t, { columns: 54 });
  replyTo([1, 1], [33, 5]);
  write("Which one?");
  type(ENTER);
  assert.match(lines()[1], /Paragraph 0 says something/);
  screen.toggleSearch();
  assert.doesNotMatch(lines()[1], /Paragraph 0 says something/);
  press([30, 1]);
  assert.equal(box(), undefined);
  type(ESCAPE);
  press([30, 1]);
  assert.match(box().rows[1], /Which one\?/);
});

test("Escape closes the box at once when nothing would be lost, and else says first what it does", (t) => {
  const { box, clickOn, comments, replyToParagraph, type, write } = replyChat(t);
  replyToParagraph(1);
  type(ESCAPE);
  assert.deepEqual([box(), comments()], [undefined, []]);
  replyToParagraph(1);
  write("Why?");
  type(ESCAPE);
  assert.match(box().rows[0], /^╭ Enter saves · Esc discards ─/);
  type("\x1b[27;1:2u");
  assert.match(box().rows[1], /Why\?/, "a key that is only held down has not read that");
  write("?");
  assert.match(box().rows[0], /^╭ Reply · /, "whoever goes on writing is asked again");
  type(ESCAPE, ESCAPE);
  assert.deepEqual([box(), comments()], [undefined, []]);
  replyToParagraph(1);
  write("Why?");
  type(ENTER);
  clickOn("Paragraph 1");
  type("\x03");
  assert.equal(box(), undefined, "a comment nobody changed closes at once, as Pi's own dialogs do with Ctrl+C");
  assert.deepEqual(comments(), ["Why?"]);
});

test("Enter saves after the discard warning, even when Delete had the keyboard", (t) => {
  const { box, clickOn, comments, pressed, replyToParagraph, type, write } = replyChat(t);
  replyToParagraph(1);
  type(ENTER);
  clickOn("Paragraph 1");
  write("Keep these words.");
  type(TAB);
  assert.deepEqual(pressed(), ["Delete Tab"]);
  type(ESCAPE);
  assert.match(box().rows[0], /Enter saves/);
  type(ENTER);
  assert.deepEqual(comments(), ["Keep these words."]);
});

test("Enter on Cancel warns and a second press on Discard cancels without sending the comment", (t) => {
  const { box, comments, pressed, replyToParagraph, type, write } = replyChat(t);
  replyToParagraph(1);
  write("Do not send.");
  type(TAB, ENTER);
  assert.deepEqual(pressed(), ["Discard Esc"]);
  assert.doesNotMatch(box().rows[0], /Enter saves/);
  type(ENTER);
  assert.deepEqual([box(), comments()], [undefined, []]);
});

test("Delete removes a reply, by mouse and by keyboard, and only a reply that is at the prompt has it", (t) => {
  const { box, clickOn, comments, marked, pressed, replyToParagraph, type, write } = replyChat(t);
  replyToParagraph(1);
  assert.doesNotMatch(box().rows.at(-1), /Delete/);
  write("One.");
  type(ENTER);
  replyToParagraph(2);
  write("Two.");
  type(ENTER);
  clickOn("Paragraph 1");
  clickOn(" Delete ");
  assert.deepEqual([box(), comments(), marked()], [undefined, ["Two."], ["Paragraph 2 says something of its own."]]);
  clickOn("Paragraph 2");
  type(TAB);
  assert.deepEqual(pressed(), ["Delete Tab"]);
  type(ENTER);
  assert.deepEqual([comments(), marked()], [[], []]);
});

test("Tab goes through the buttons and the title and back to the text, which a letter does as well", (t) => {
  const { box, clickOn, comments, pressed, replyToParagraph, type, write } = replyChat(t);
  replyToParagraph(1);
  write("Why?");
  type(ENTER);
  clickOn("Paragraph 1");
  const seen = Array.from({ length: 5 }, () => (type(TAB), pressed()[0]));
  assert.match(seen.join(" | "), /^Delete Tab \| Cancel Esc \| Save Enter \| Reply #1 · “.*” \| /);
  type("\x1b[Z", "\x1b[Z");
  assert.deepEqual(pressed(), ["Save Enter"]);
  write("!");
  assert.match(box().rows[1], /Why\?!/);
  type(TAB, TAB, " ");
  assert.match(box().rows[0], /Esc discards/, "Cancel asks as Escape does");
  assert.match(box().rows.at(-1), /Discard Esc/);
  clickOn("Discard Esc");
  assert.deepEqual([box(), comments()], [undefined, ["Why?"]]);
});

test("a press elsewhere closes a box nothing was written in, and else asks", (t) => {
  const { box, clickOn, comments, press, replyToParagraph, type, write } = replyChat(t);
  replyToParagraph(1);
  clickOn("Paragraph 1");
  assert.ok(box(), "its own passage is not elsewhere");
  press([5, 30]);
  assert.equal(box(), undefined);
  replyToParagraph(1);
  write("Why?");
  press([5, 30]);
  assert.match(box().rows[0], /Enter saves · Esc discards/);
  press([box().left + 2, box().top + 1]);
  write("So: ");
  type(ENTER);
  assert.deepEqual(comments(), ["So: Why?"], "a click into the text sets its cursor");
  replyToParagraph(3);
  write("And here?");
  clickOn("Paragraph 1");
  assert.match(box().rows[1], /And here\?/, "another comment does not take the place of one that is being written");
});

test("a comment that is too long stays in its box", (t) => {
  const { box, comments, replyToParagraph, type } = replyChat(t);
  replyToParagraph(1);
  type(`\x1b[200~${"x".repeat(128 * 1024 + 1)}\x1b[201~`, ENTER);
  assert.match(box().rows[0], /^╭ Too long: 128 KiB at most ─/);
  assert.match(box().rows[1], /xxx/);
  type("\x7f", ENTER);
  assert.equal(comments()[0].length, 128 * 1024);
});

test("Enter that is still held down when the box has closed does not send the prompt", (t) => {
  const { replyToParagraph, type, typed } = replyChat(t);
  replyToParagraph(1);
  type("\x1b[13;1u", "\x1b[13;1:2u", "\x1b[13;1:2u", "\x1b[13;1:3u", "\x1b[13;1u");
  assert.deepEqual(typed, ["\x1b[13;1u"], "the next press is one for the prompt");
});

test("a chip opens the box above the prompt, and its title leads to the passage and takes it along", (t) => {
  const { box, lines, opened, prompt, replyToParagraph, scroll, type, write } = replyChat(t);
  replyToParagraph(1);
  write("Why?");
  type(ENTER);
  scroll(60);
  prompt.waiting.open(1);
  assert.equal(box().top + box().rows.length, 40, "right above what stands below the chat");
  assert.match(box().rows[1], /Why\?/);
  // By key, before the mouse has been used on this screen: the chat knows its passages all the same.
  type("\x1b[Z", ENTER);
  const at = lines().findIndex((line) => line.includes(FIRST));
  assert.equal(at, 3, lines().join("\n"));
  assert.equal(box().top, at + 1, "beside its passage from now on");
  type(ESCAPE);
  const document = {
    text: "North led.",
    source: { kind: "document", title: "report.docx", path: "/w/report.docx", anchor: "{}" },
  };
  prompt.waiting.add({ passages: [document], comment: "" });
  prompt.waiting.open(2);
  assert.match(box().rows[0], /Reply #2 · “North led\.”/);
  type("\x1b[Z", ENTER);
  assert.deepEqual(opened, [["/w/report.docx", { text: "North led.", anchor: "{}" }]]);
});

for (const columns of [120, 40, 32])
  test(`in ${columns} columns the box stays in the chat, and every button is where one presses it`, (t) => {
    const { box, clickOn, comments, press, prompt, replyTo, write } = replyChat(t, {
      columns,
      source: "Blue sky.\n\nRed sun.",
    });
    const inside = () =>
      box().rows.every((row) => tui.visibleWidth(row) === Math.min(columns, 60)) &&
      box().left + Math.min(columns, 60) <= columns;
    replyTo([1, 1], [9, 1]);
    write("Which blue, and why is this said about the sky at all?");
    assert.ok(inside(), box().rows.join("\n"));
    clickOn(" Save ");
    clickOn("Blue sky.");
    assert.ok(inside(), box().rows.join("\n"));
    assert.match(
      box().rows.at(-1),
      columns < 40 ? /^╰ Delete ─+ Cancel ─ Save ╯$/ : /^╰ Delete Tab ─+ Cancel Esc ─ Save Enter ╯$/,
    );
    write("!");
    clickOn(" Cancel ");
    assert.match(box().rows[0], /Enter saves · Esc discards/);
    clickOn(" Discard ");
    clickOn("Blue sky.");
    clickOn(" Delete ");
    assert.deepEqual([comments(), prompt.list.length], [[], 0]);
    replyTo([1, 3], [8, 3]);
    press([1, 20]);
    assert.equal(box(), undefined);
  });

test("the box names the keys the user has set, and stands at any size without an error", (t) => {
  const { box, comments, replyToParagraph, resize, screen, terminal, type, write } = replyChat(t);
  const keys = tui.getKeybindings();
  const own = keys.getUserBindings();
  t.after(() => keys.setUserBindings(own));
  keys.setUserBindings({ "tui.input.submit": "ctrl+s", "tui.input.newLine": "enter", "tui.select.cancel": "f2" });
  replyToParagraph(1);
  write("One");
  type(ENTER);
  write("two.");
  assert.match(box().rows.at(-1), /Cancel F2 ─ Save (?:⌃S|Ctrl\+S) ╯$/);
  type("\x1bOQ");
  assert.match(box().rows[0], /(?:⌃S|Ctrl\+S) saves · F2 discards/);
  for (let columns = 1; columns <= 40; columns++) {
    terminal.rows = 1 + (columns % 12);
    resize(columns);
    assert.ok(
      screen.getScreenLines().every((row) => tui.visibleWidth(row) <= columns),
      `${columns} columns`,
    );
  }
  type("\x13");
  assert.deepEqual(comments(), ["One\ntwo."]);
});

test("a long comment grows the box up to a third of the screen, says what is out of view, and leaves its passage free", (t) => {
  const { box, lines, replyToParagraph, type, write } = replyChat(t);
  replyToParagraph(18);
  assert.equal(box().top, rowOf(18) - 3, "above the passage where there is no room below");
  for (let row = 0; row < 20; row++) {
    write(`Row ${row}`);
    type("\x1b[13;2u");
  }
  assert.equal(box().rows.length, 14);
  assert.match(box().rows[0], / ↑ 9 ╮$/);
  assert.equal(box().top, rowOf(18) - 14);
  assert.match(lines()[rowOf(18)], /Paragraph 18/);
  type(...Array.from({ length: 20 }, () => "\x1b[A"));
  assert.match(box().rows.at(-1), /─ ↓ 9  Cancel/);
});

test("marks go with the chat: by its scrolling, in another width, and while an answer is still written", (t) => {
  const { marked, messages, numbers, replyTo, resize, screen, scroll, type } = replyChat(t);
  replyTo([11, rowOf(1)], [20, rowOf(3)]);
  type(ENTER);
  const words = ["1 says something of its own.", "Paragraph 2 says something of its own.", "Paragraph 3 says som"];
  assert.deepEqual(marked(), words);
  scroll(4);
  assert.deepEqual([marked(), numbers()], [words.slice(1), [[3, "#1"]]]);
  scroll(-4);
  resize(24);
  assert.equal(marked().join(" ").replace(/\s+/g, " "), words.join(" "));
  resize(60);
  assert.deepEqual(marked(), words);
  const { lastMessage } = messages[0];
  const text = `${PARAGRAPHS.join("\n\n")} And more`;
  messages[0].updateContent({ ...lastMessage, content: [{ type: "text", text }] }, true);
  screen.renderNow();
  assert.deepEqual(marked(), words);
  messages[0].updateContent({ ...lastMessage, content: [{ type: "text", text: "Gone." }] });
  assert.deepEqual([marked(), numbers()], [[], []]);
});

test("copying across a mark takes the text and not the number, and a drag that starts on one selects", (t) => {
  const { box, copied, drag, replyToParagraph, type } = replyChat(t);
  replyToParagraph(1);
  type(ENTER);
  copied.length = 0;
  drag([1, rowOf(1)], [50, rowOf(1)]);
  assert.equal(box(), undefined);
  assert.deepEqual(copied, [FIRST]);
});

test("the number stands where there is no text: behind the row, in the empty one below, else in the one above", (t) => {
  const full = "x".repeat(58);
  const { box, clickOn, lines, numbers, replyTo, type } = replyChat(t, {
    source: `Short.\n\n${full}\n\n\`\`\`\n${full}\n\`\`\``,
  });
  const row = lines().findIndex((line) => line.includes(full));
  replyTo([1, 1], [5, 1]);
  type(ENTER);
  replyTo([1, row], [58, row]);
  type(ENTER);
  assert.deepEqual(numbers(), [
    [1, "#1"],
    [row + 1, "#2"],
  ]);
  assert.match(lines()[row], new RegExp(`^ ${full}$`), "no letter is hidden");
  clickOn(" #2");
  assert.match(box().rows[0], /Reply #2/);
});

test("two passages in one row have two numbers side by side, and each opens its own", (t) => {
  const { box, clickOn, lines, numbers, replyTo, screen, type, write } = replyChat(t);
  for (const [from, to, words] of [
    [1, 9, "One."],
    [18, 26, "Two."],
  ]) {
    replyTo([from, 1], [to, 1]);
    write(words);
    type(ENTER);
  }
  assert.deepEqual(numbers(), [[1, "#1", "#2"]]);
  assert.match(lines()[1], /its own\.  #1   #2$/);
  clickOn(" #2");
  assert.match(box().rows[1], /Two\./);
  type(ESCAPE);
  clickOn(" #1");
  assert.match(box().rows[1], /One\./, "also right after the other, which Pi counts as a double click");
  type(ESCAPE);
  assert.equal(screen.hasActiveSelection(), false);
});

test("a link in a marked passage stays a link", (t) => {
  const { box, clickOn, replyTo, screen, type } = replyChat(t, { source: "See [the docs](https://pi.dev) for more." });
  const opened = [];
  screen.openUrl = (url) => opened.push(url);
  replyTo([1, 1], [30, 1]);
  type(ENTER);
  clickOn("the docs");
  assert.deepEqual([opened, box()], [["https://pi.dev"], undefined]);
  clickOn("for more");
  assert.ok(box());
});

test("a reply to several passages marks each with its number, and its title leads from one to the next", (t) => {
  const { box, clickOn, lines, marked, numbers, passages, prompt, replyToParagraph, scroll, type } = replyChat(t);
  replyToParagraph(1);
  type(ENTER);
  scroll(60);
  replyToParagraph(35);
  type(ENTER);
  const both = passages();
  prompt.sent();
  prompt.waiting.add({ passages: both, comment: "Which one holds?" });
  assert.deepEqual([marked().length, numbers().map(([, number]) => number)], [1, ["#3"]]);
  clickOn("Paragraph 35");
  assert.match(box().rows[0], /Reply #3 · 2 passages · “Paragraph 1 /);
  clickOn("╭ Reply #3");
  assert.match(lines()[box().top - 1], /Paragraph 1 /);
  clickOn("╭ Reply #3");
  assert.match(lines()[box().top - 1], /Paragraph 35 /);
});

test("words written in an open box come to the prompt when the session ends, as they do not come back", (t) => {
  const { box, comments, replies, replyToParagraph, type, write } = replyChat(t);
  replyToParagraph(1);
  replies.sessionEnds();
  assert.deepEqual([box(), comments()], [undefined, []], "a box nobody wrote in leaves nothing");
  replyToParagraph(1);
  write("Why?");
  replies.sessionEnds();
  assert.deepEqual(comments(), ["Why?"]);
  type("x");
});

test("a comment whose chip has gone meanwhile becomes a reply of its own", (t) => {
  const { clickOn, comments, prompt, replyToParagraph, type, write } = replyChat(t);
  replyToParagraph(1);
  type(ENTER);
  clickOn("Paragraph 1");
  write("Late.");
  prompt.sent();
  type(ENTER);
  assert.deepEqual(comments(), ["Late."]);
  assert.equal(prompt.list[0].id, 2);
});

test("without a selection the list begins with the replies at the prompt, the one at the cursor first", async (t) => {
  t.mock.method(tui.getNativeClipboard(), "getText", async () => "Copied words.");
  const { box, comments, picks, prompt, replies, replyTo, type, write } = replyChat(t, {
    source: "Blue sky.\n\nRed sun.",
  });
  replyTo([1, 1], [9, 1]);
  write("Why?");
  type(ENTER);
  replyTo([1, 3], [8, 3]);
  type(ENTER);
  prompt.moveTo(2);
  await replies.reply();
  assert.deepEqual(picks.pop(), [
    "Change Reply #2 · Red sun.",
    "Change Reply #1 · Why?",
    "1. Clipboard · Copied words.",
  ]);
  assert.match(box().rows[0], /Reply #2/);
  write("And this?");
  type(ENTER);
  assert.deepEqual(comments(), ["Why?", "And this?"]);
});
