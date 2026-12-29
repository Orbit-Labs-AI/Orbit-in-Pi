import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { tui } from "../support/host.mjs";
import { PARAGRAPHS, replyChat, rowOf } from "../support/reply-chat.mjs";

test("a selection gets a bar right below it, which follows the chat and leaves when the text does", (t) => {
  const { bar, drag, lines, move, scroll } = replyChat(t);
  assert.equal(bar(), -1);
  drag([1, 5], [30, 7]);
  assert.equal(bar(), 8);
  move([40, 20]);
  assert.equal(bar(), 8, "the mouse is on its way to it");
  scroll(2);
  assert.equal(bar(), 6);
  scroll(20);
  assert.equal(bar(), -1, lines().join("\n"));
  scroll(-20);
  assert.equal(bar(), 6);
  drag([1, 31], [20, 39]);
  assert.equal(bar(), 30, "above a selection that ends in the last row");
  drag([1, 1], [20, 39]);
  assert.equal(bar(), 0);
  drag([1, 0], [20, 39]);
  assert.equal(bar(), 39, "over the last row of one that fills the chat");
});

test("a selection in a view beside the chat gets no bar", (t) => {
  const { bar, column, drag, root, screen } = replyChat(t);
  const view = new tui.ScrollView(root, { primary: true, follow: "none", scrollbar: "hidden" });
  const beside = new tui.ScrollView(new tui.Text("Words of a panel.\n".repeat(50), 1, 0), { scrollbar: "hidden" });
  screen.setLayoutRoot(new tui.HStack([view, beside].map((component) => ({ component, basis: 30 }))));
  screen.renderNow(true);
  drag([32, 3], [45, 5]);
  assert.ok(screen.hasActiveSelection());
  assert.equal(bar(), -1);
  drag([1, 3], [28, 5]);
  assert.equal(bar(), 6);
  assert.ok(column() < 12, "and one in the chat keeps its bar off that view");
});

test("Reply on the bar takes the same copy as Pi", async (t) => {
  const { bar, column, copied, drag, passages, press, screen, type } = replyChat(t);
  drag([1, rowOf(1)], [50, rowOf(2)]);
  await until(() => copied.length === 1);
  assert.match(copied[0], /Paragraph 1 says something/);
  press([column() + 1, bar()]);
  type("\r");
  const [{ source, text }] = passages();
  assert.equal(text, copied[0]);
  assert.equal(source.place, undefined, "nothing else reads like it");
  assert.equal(bar(), -1);
  assert.equal(screen.hasActiveSelection(), false);
});

test("a press elsewhere takes the bar away first, so the next selection is one of the chat again", async (t) => {
  const { bar, drag, passages, replies, scroll, type } = replyChat(t);
  drag([1, rowOf(1)], [10, rowOf(1)]);
  assert.equal(bar(), 4);
  scroll(10);
  // With an overlay on the screen Pi would select rows of the screen, which stay when the chat moves.
  drag([1, 5], [50, 5]);
  scroll(7);
  await replies.reply();
  type("\r");
  assert.deepEqual(
    passages().map(({ text }) => text),
    ["Paragraph 7 says something of its own."],
  );
});

test("any key puts the bar away and does its own work; Escape does only that", (t) => {
  const { bar, drag, keys, replies } = replyChat(t);
  const heard = (data) => keys.map((hear) => hear(data));
  const released = "\x1b[97;1:3u";
  assert.deepEqual(heard("\x1b"), [undefined], "without a bar the key is Pi's");
  drag([1, 3], [10, 3]);
  heard(released);
  assert.equal(bar(), 4, "a key that was down before");
  assert.deepEqual(heard("a"), [undefined]);
  assert.equal(bar(), -1);
  drag([1, 3], [10, 3]);
  assert.deepEqual(heard("\x1b"), [{ consume: true }]);
  assert.equal(bar(), -1);
  replies.dispose();
  assert.equal(keys.length, 0);
});

test("no bar comes while the plugin is switched off", (t) => {
  const { bar, drag } = replyChat(t, { settings: { "general.enabled": false } });
  drag([1, 3], [10, 3]);
  assert.equal(bar(), -1);
});

test("replies.bar off leaves the selection alone, and its shortcut works all the same", async (t) => {
  const { bar, drag, focused, passages, replies, screen, type } = replyChat(t, { settings: { "replies.bar": false } });
  drag([1, rowOf(1)], [50, rowOf(1)]);
  assert.equal(bar(), -1);
  assert.equal(focused(), 1, "a viewer beside the chat no longer has the keyboard, where the shortcut would go");
  await replies.reply();
  type("\r");
  assert.equal(passages()[0].text, "Paragraph 1 says something of its own.");
  assert.equal(screen.hasActiveSelection(), false, "the shortcut means the next one from here on");
});

test("in a narrow chat the shortcuts leave the bar, not the names, and every name is where one presses it", async (t) => {
  const { column, drag, lines, passages, press, resize, type } = replyChat(t, {
    source: "Blue sky.\n\nRed sun.",
    settings: { "keys.reply": "ctrl+shift+r", "keys.aside": "ctrl+shift+q" },
  });
  const words = () =>
    lines()
      .find((line) => line.includes("Reply"))
      ?.trim();
  drag([1, 1], [9, 3]);
  assert.match(words(), /^Reply \S+ │ Ask aside \S+ │ Select \S+$/);
  // Nothing breaks differently in twenty columns, so the selection stands, and its bar gets smaller.
  resize(20);
  assert.equal(words(), "Reply │ Ask aside");
  press([column() + 1, 4]);
  type("\r");
  assert.equal(passages()[0].text, "Blue sky.\n\n Red sun.");
});

test("a selection goes along with its words and its bar while the chat changes above it, and goes once they are gone", async (t) => {
  const long = "Please consider the requirements first. ".repeat(3).trim();
  const { bar, box, drag, lines, messages, passages, replies, resize, screen, type } = replyChat(t, {
    source: [long, "Blue sky.\n\nRed sun."],
  });
  const say = (message, text) => {
    message.updateContent({ ...message.lastMessage, content: [{ type: "text", text }] });
    // The first frame shows Pi's selection at its old rows.
    for (let frame = 0; frame < 2; frame++) lines();
  };
  const isBeside = () => {
    const row = lines().findIndex((line) => line.includes("Blue sky."));
    assert.deepEqual([screen.getActiveSelectionText(), bar()], ["Blue sky.", row + 1]);
  };
  const row = lines().findIndex((line) => line.includes("Blue sky."));
  drag([1, row], [9, row]);
  isBeside();
  // As a formula does that arrives in an answer.
  say(messages[0], `${long}\n\nAnd one more thing.`);
  isBeside();
  resize(30);
  isBeside();
  await replies.reply();
  assert.match(box().rows[0], /“Blue sky\.”/);
  type("\r");
  assert.deepEqual(
    passages().map(({ text }) => text),
    ["Blue sky."],
  );
  resize(100);
  drag([1, row + 2], [9, row + 2]);
  say(messages[1], "Grey sky.\n\nRed sun.");
  assert.deepEqual([screen.hasActiveSelection(), bar()], [false, -1]);
});

test("a selection follows its own answer even when the same words move into its old place", async (t) => {
  const repeated = Array(50).fill("Blue sky.").join("\n\n");
  const { bar, drag, lines, messages, passages, replies, screen, type } = replyChat(t, {
    source: ["Before.", repeated],
  });
  drag([1, 7], [9, 7]);
  assert.equal(bar(), 8);
  const first = messages[0];
  first.updateContent({ ...first.lastMessage, content: [{ type: "text", text: "Before.\n\nAnother thought." }] });
  lines();
  assert.equal(bar(), 10);
  assert.equal(screen.getSelectionBounds().start.row, 9);
  await replies.reply();
  type("\r");
  assert.match(passages()[0].source.place, /3rd of 50/);
});

test("a selection in an answer that is still written stays while its line grows", async (t) => {
  const { bar, drag, messages, passages, replies, screen, type } = replyChat(t, { source: "Blue sky.\n\nRed" });
  drag([1, 1], [3, 3]);
  assert.equal(bar(), 4);
  const { lastMessage } = messages[0];
  messages[0].updateContent(
    { ...lastMessage, content: [{ type: "text", text: "Blue sky.\n\nRed sun, and more" }] },
    true,
  );
  screen.renderNow();
  assert.equal(bar(), 4);
  await replies.reply();
  type("\r");
  assert.equal(passages()[0].text, "Blue sky.\n\n Red");
});

test("a label leads to its passage in the chat or in its page, or says that it cannot", (t) => {
  const { drag, lines, notes, opened, passages, press, replies, screen, type } = replyChat(t);
  drag([1, rowOf(3)], [50, rowOf(4)]);
  void replies.reply();
  type("\r");
  press([1, 1]);
  screen.scrollBy(60);
  replies.show(passages()[0]);
  assert.match(lines()[3], /Paragraph 3/);
  assert.equal(
    screen.getActiveSelectionText().replace(/\s+/g, " ").trim(),
    "Paragraph 3 says something of its own. Paragraph 4 says something of its own.",
  );
  assert.deepEqual(notes, []);
  void replies.reply();
  type("\r");
  assert.deepEqual(passages()[1], passages()[0], "it can be answered to once more");
  const copied = { text: PARAGRAPHS[3], source: { kind: "answer", title: "a text I copied" } };
  replies.show(copied);
  const elsewhere = JSON.stringify([
    [7, 0, 3, 0],
    [7, 0, 3, 5],
  ]);
  replies.show({ ...copied, source: { ...copied.source, anchor: elsewhere } });
  assert.deepEqual(notes, [
    "Where it stands was not noted: “Paragraph 3 says **something** of its own.”",
    "It has changed or is no longer in the chat: “Paragraph 3 says **something** of its own.”",
  ]);
  replies.show({ text: "x", source: { kind: "page", title: "Page", path: "/a/page.html", anchor: "[-1]" } });
  assert.deepEqual(opened, [["/a/page.html", { text: "x", anchor: "[-1]" }]]);
});

test("what was copied is quoted letter for letter, however much it is like the last answer", async (t) => {
  const { picks, prompt, replies, type } = replyChat(t);
  const text = t.mock.method(tui.getNativeClipboard(), "getText");
  for (const copied of [
    "Now it is -10 %.",
    "The first price was $0.70.",
    "Costs were 12.00 in 2026.",
    "Commit the changes now?",
    "advantage Aₜ tells how much better\nan action is",
  ]) {
    text.mock.mockImplementation(async () => copied);
    await replies.reply();
    type("\r");
    assert.match(picks.pop()[0], /^1\. Clipboard · /);
    assert.deepEqual(prompt.sent()[0].passages[0], {
      text: copied,
      source: { kind: "answer", title: "a text I copied" },
    });
  }
});

test("a passage that meets a command waits, and is at the prompt as soon as that has room", async (t) => {
  let free = false;
  const { comments, drag, notes, passages, replies, type, write } = replyChat(t, { takes: () => free });
  drag([1, rowOf(1)], [50, rowOf(1)]);
  await replies.reply();
  write("Which one?");
  type("\r");
  await until(() => notes.length === 1);
  assert.match(notes[0], /The prompt holds a command/);
  assert.deepEqual(passages(), []);
  free = true;
  replies.collect();
  await until(() => passages().length === 1);
  assert.equal(passages()[0].text, "Paragraph 1 says something of its own.");
  assert.deepEqual(comments(), ["Which one?"]);
});

const says = (text, stopReason = "stop") => ({
  role: "assistant",
  content: [{ type: "text", text }],
  stopReason,
  timestamp: 1,
});

test("the parts of the last answer are listed in the words the chat shows, and quoted as they are written", async (t) => {
  t.mock.method(tui.getNativeClipboard(), "getText", async () => "");
  const { picks, prompt, replies, scope, type } = replyChat(t);
  for (const [source, label] of [
    ["## The **final** *result*", "Heading · The final result"],
    [
      "It is $x^2$ at `p < 5`, see [the docs](https://pi.dev) &amp; more.",
      "Paragraph · It is x² at p < 5, see the docs & more.",
    ],
    ["$$\nE = mc^2\n$$", "Formula · E = mc²"],
    ["Then $\\frac{a}{b}$ is left.", "Paragraph · Then \\frac{a}{b} is left."],
    ["- [x] **One**\n- Two\n  1. Three", "List · One · Two · Three"],
    ["| A | B |\n|---|---|\n| $\\alpha$ | first<br>*second* |", "Table · A | B · α | first · second"],
    ["> Said *so*.\n>\n> And left.", "Quote · Said so. · And left."],
    ["```js\nrun(1);\n// **as it is**\n```", "Code · run(1); · // **as it is**"],
    ["![A chart](chart.png)", "Paragraph · A chart"],
    ["<details>More</details>", "HTML · <details>More</details>"],
  ]) {
    scope.ctx.sessionManager.appendMessage(says(source));
    await replies.reply();
    type("\r");
    assert.deepEqual(picks.pop(), [`1. ${label}`]);
    assert.deepEqual(prompt.sent()[0].passages[0], { text: source, source: { kind: "answer", title: "your answer" } });
  }
});

test("a long answer is read once for its list, and places are looked up only for the part that is picked", async (t) => {
  t.mock.method(tui.getNativeClipboard(), "getText", async () => "");
  const { picks, picker, prompt, replies, scope, type } = replyChat(t);
  const { join } = Array.prototype;
  /** How many blocks of the answer are put together, over and over. */
  const joinedFor = async (count) => {
    const parts = Array.from({ length: count }, (_, i) => `Block ${i % 50}.`);
    scope.ctx.sessionManager.appendMessage(says(parts.join("\n\n")));
    let joined = 0;
    const counting = function (...how) {
      if (/^Block/.test(this[0])) joined += this.length;
      return join.apply(this, how);
    };
    picker.keys = ["\x1b[F", "\r"];
    Object.defineProperty(Array.prototype, "join", { value: counting });
    try {
      await replies.reply();
    } finally {
      Object.defineProperty(Array.prototype, "join", { value: join });
    }
    type("\r");
    assert.equal(picks.pop().length, count);
    assert.match(prompt.sent()[0].passages[0].source.place, /^after|^the \d+/, "the last one says which it is");
    return joined;
  };
  const [few, many] = [await joinedFor(100), await joinedFor(400)];
  assert.ok(many <= 5 * few && many < 4000, `${few} and ${many}`);
});

test("Space ticks several parts in order, then Enter writes one comment for all of them", async (t) => {
  t.mock.method(tui.getNativeClipboard(), "getText", async () => "A copied note.");
  const { prompt, replies, scope, type, write, picker } = replyChat(t);
  scope.ctx.sessionManager.appendMessage(says("First.\n\nSkipped.\n\nLast."));
  picker.keys = ["\x1b[B", " ", "\x1b[B", " ", " ", "\x1b[B", " ", "\r"];
  await replies.reply();
  write("Compare.");
  type("\r");
  assert.equal(prompt.list.length, 1);
  assert.deepEqual(
    prompt.list[0].passages.map(({ text }) => text),
    ["First.", "Last."],
  );
  assert.equal(prompt.list[0].comment, "Compare.");
});

test("a part that is written twice says which one was picked", async (t) => {
  t.mock.method(tui.getNativeClipboard(), "getText", async () => "");
  const { passages, picker, replies, scope, type } = replyChat(t);
  scope.ctx.sessionManager.appendMessage(says("## North\n\nCorrect.\n\n## South\n\nCorrect."));
  picker.keys = ["\x1b[F", "\r"];
  await replies.reply();
  type("\r");
  assert.equal(passages()[0].source.place, "after “South”");
});

const fromPage = {
  passages: [{ text: "Sales grew", source: { kind: "page", path: "/plans.html", title: "Plan" } }],
  comment: "How fast?",
};

test("when a side conversation cannot begin, its comment waits at the prompt with the passage", async (t) => {
  const { comments, notes, passages, replies } = replyChat(t);
  await replies.askAside(fromPage);
  assert.match(notes[0], /A side conversation/);
  assert.deepEqual(comments(), [fromPage.comment]);
  assert.deepEqual(passages(), fromPage.passages);
  await replies.askAside({ ...fromPage, comment: "" });
  assert.deepEqual(comments(), [fromPage.comment], "asking without a comment leaves no stray chip");
});

test("a reply is changed and removed also when its file goes by another title by now", async (t) => {
  const { comments, prompt, replies } = replyChat(t);
  replies.fromPage(fromPage);
  const [{ id }] = prompt.list;
  const passages = fromPage.passages.map((passage) => ({
    ...passage,
    source: { ...passage.source, title: "Plans, final" },
  }));
  assert.equal(replies.fromPage({ passages, id, comment: "How soon?" }), "At your prompt");
  assert.deepEqual(comments(), ["How soon?"], "changed, not added once more");
  assert.equal(prompt.waiting.remove(id, [{ ...passages[0], text: "Other words." }]), false);
  assert.equal(prompt.waiting.remove(id, passages), true);
  assert.deepEqual(comments(), []);
});

test("a comment that is being written in the viewer is at the prompt once that or the session is gone", async (t) => {
  const { comments, replies } = replyChat(t);
  const write = (comment) => replies.writing("/work/board.html", comment && { ...fromPage, comment });
  write("How");
  write("How far?");
  replies.sessionEnds(true);
  assert.deepEqual(comments(), [], "it is still in the page after a reload");
  write("How far?");
  replies.viewerGone();
  assert.deepEqual(comments(), ["How far?"]);
  write("Saved there.");
  write(undefined);
  replies.viewerGone();
  assert.deepEqual(comments(), ["How far?"]);
  write("And why?");
  replies.sessionEnds();
  assert.deepEqual(comments(), ["How far?", "And why?"]);
});

function blockLetters(scope) {
  const folder = join(scope.agentDir, "pi-rich-content");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "letters"), "a file where the folder should be");
}

test("if neither a side conversation nor the prompt can take a comment, it stays open and unsaved", async (t) => {
  let available = false;
  const { box, comments, notes, replies, scope, type } = replyChat(t, { takes: () => available });
  blockLetters(scope);
  await replies.askAside(fromPage);
  assert.ok(notes.some((note) => note.includes("letters")));
  assert.match(box().rows[1], /How fast\?/);
  type("\x1b");
  assert.match(box().rows[0], /Esc discards/);
  available = true;
  type("\r");
  assert.deepEqual(comments(), [fromPage.comment]);
});

test("a second refused comment is shown in the chat without replacing one being written", async (t) => {
  const { box, notes, replies, replyToParagraph, scope, write } = replyChat(t, { takes: () => false });
  blockLetters(scope);
  replyToParagraph(1);
  write("Who said so?");
  await replies.askAside(fromPage);
  assert.ok(notes.some((note) => note.includes("Your comment could not be kept: How fast?")));
  assert.match(box().rows[1], /Who said so\?/);
  replies.sessionEnds();
  assert.ok(notes.some((note) => note.includes("Your comment could not be kept: Who said so?")));
  assert.equal(box(), undefined);
});

test("a reply that cannot be kept says so instead of ending Pi", async (t) => {
  const { bar, box, column, drag, notes, press, replies, scope, type, write } = replyChat(t, { takes: () => false });
  blockLetters(scope);
  drag([1, rowOf(1)], [50, rowOf(1)]);
  press([column() + 1, bar()]);
  write("Why?");
  type("\r");
  assert.match(notes[0], /letters/);
  const { rows } = box();
  assert.match(rows[0], /It could not be saved/);
  assert.match(rows[1], /Why\?/, "and the comment is still there to be copied");
  assert.equal(replies.fromPage({ ...fromPage, comment: "" }), "It could not be saved");
  assert.match(box().rows[1], /Why\?/);
});

test("while an answer is written, its finished parts can be picked, and the list says that more is to come", async (t) => {
  t.mock.method(tui.getNativeClipboard(), "getText", async () => "");
  const { notes, picks, prompt, replies, scope, titles, type } = replyChat(t);
  const { sessionManager } = scope.ctx;
  let idle = true;
  scope.ctx.isIdle = () => idle;
  let sent;
  const listed = async () => {
    await replies.reply();
    type("\r");
    [sent] = prompt.sent();
    return [titles.pop(), picks.pop()];
  };
  sessionManager.appendMessage(says("Before."));
  replies.hear({ role: "user", content: "Go on" });
  idle = false;
  assert.deepEqual(await listed(), ["Reply to", ["1. Paragraph · Before."]], "nothing is written yet");
  replies.hear(says("Now it"));
  assert.deepEqual(await listed(), [undefined, undefined]);
  assert.match(notes.at(-1), /still being written/);
  replies.hear(says("Now it **is**.\n\n```js\nrun("));
  const parts = ["1. Paragraph · Now it is."];
  assert.deepEqual(await listed(), ["Reply to · the answer is still being written", parts]);
  assert.equal(sent.passages[0].text, "Now it **is**.");
  replies.hear(says("Now it **is**.\n\nDone."), true);
  assert.deepEqual(
    await listed(),
    ["Reply to", [...parts, "2. Paragraph · Done."]],
    "Pi may still be at work behind it",
  );
  idle = true;
  assert.deepEqual(await listed(), ["Reply to", ["1. Paragraph · Before."]], "the session went back to it");
});

test("a clipboard that answers after the session has ended asks nothing and puts nothing at a prompt", async (t) => {
  const { box, passages, picks, replies, scope } = replyChat(t);
  const { promise, resolve } = Promise.withResolvers();
  t.mock.method(tui.getNativeClipboard(), "getText", () => promise);
  const reply = replies.reply();
  scope.end();
  resolve("too late");
  await reply;
  assert.deepEqual([picks, passages(), box()], [[], [], undefined]);
});

test("a picker returning after its session ended cannot reach another prompt", async (t) => {
  const { box, passages, replies, scope } = replyChat(t);
  const modal = Promise.withResolvers();
  const began = Promise.withResolvers();
  scope.ctx.sessionManager.appendMessage(says("The old chat."));
  const show = scope.ctx.ui.custom;
  scope.ctx.ui.custom = async (...args) => {
    began.resolve();
    const result = show(...args);
    await modal.promise;
    return result;
  };
  const pick = replies.reply();
  await Promise.race([began.promise, pick]);
  scope.end();
  replies.dispose();
  modal.resolve();
  await pick;
  assert.deepEqual([passages(), box()], [[], undefined]);
});
