import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { Replies } from "../../src/replies/replies.ts";
import { answered } from "../support/chat.mjs";
import { sdk, tui } from "../support/host.mjs";
import { sessionScope } from "../support/scope.mjs";

const PARAGRAPHS = Array.from({ length: 60 }, (_, index) => `Paragraph ${index} says **something** of its own.`);
const theme = { fg: (_color, text) => text, bg: (_color, text) => text, inverse: (text) => `<${text}>` };

/** Pi's fullscreen chat of 120 rows, 40 of them in view, with the replies of a session. */
function chat(t, { settings, source = PARAGRAPHS.join("\n\n"), takes = () => true } = {}) {
  const shown = answered(t, source);
  const { screen, terminal } = shown;
  const keys = [];
  const notes = [];
  const quotes = [];
  const picks = [];
  const titles = [];
  const opened = [];
  let focused = 0;
  const ui = {
    theme,
    notify: (message) => notes.push(message),
    select: async (title, labels) => (titles.push(title), picks.push(labels), labels[0]),
    onTerminalInput: (handler) => (keys.push(handler), () => keys.splice(keys.indexOf(handler), 1)),
  };
  const scope = sessionScope(tempDir(t), {
    screen,
    ui,
    context: { sessionManager: sdk.SessionManager.inMemory("/work") },
    settings: { "keys.reply": "", "keys.aside": "", ...settings },
  });
  const replies = new Replies(scope, {
    reply: (quote) => takes() && quotes.push(quote) > 0,
    open: (...wanted) => opened.push(wanted),
    focus: () => (focused += 1),
    repaint: () => {},
  });
  t.after(() => replies.dispose());
  const lines = () => {
    screen.renderNow();
    return screen.getScreenLines().map((line) => tui.stripTerminalSequences(line).trimEnd());
  };
  return {
    ...shown,
    scope,
    keys,
    lines,
    notes,
    opened,
    picks,
    quotes,
    replies,
    titles,
    /** How often the chat took the keyboard. */
    focused: () => focused,
    /** The row of the bar on the screen, or -1. */
    bar: () => lines().findIndex((line) => line.includes("Reply │ Ask aside")),
    column: () =>
      lines()
        .find((line) => line.includes("Reply │"))
        .indexOf("Reply"),
    scroll: (rows) => screen.scrollBy(rows),
    resize(columns) {
      terminal.columns = columns;
      screen.renderNow(true);
    },
  };
}

/** The row a paragraph stands in; the first one is blank. */
const rowOf = (paragraph) => 2 * paragraph + 1;

test("a selection gets a bar right below it, which follows the chat and leaves when the text does", (t) => {
  const { bar, drag, lines, move, scroll } = chat(t);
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
  const { bar, column, drag, root, screen } = chat(t);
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
  const { bar, column, copied, drag, press, quotes, screen } = chat(t);
  drag([1, rowOf(1)], [50, rowOf(2)]);
  await until(() => copied.length === 1);
  assert.match(copied[0], /Paragraph 1 says something/);
  press([column() + 1, bar()]);
  await until(() => quotes.length === 1);
  const [{ source, text }] = quotes;
  assert.equal(text, copied[0]);
  assert.equal(source.place, undefined, "nothing else reads like it");
  assert.equal(bar(), -1);
  assert.equal(screen.hasActiveSelection(), false);
});

test("a press elsewhere takes the bar away first, so the next selection is one of the chat again", async (t) => {
  const { bar, drag, quotes, replies, scroll } = chat(t);
  drag([1, rowOf(1)], [10, rowOf(1)]);
  assert.equal(bar(), 4);
  scroll(10);
  // With an overlay on the screen Pi would select rows of the screen, which stay when the chat moves.
  drag([1, 5], [50, 5]);
  scroll(7);
  await replies.reply();
  assert.deepEqual(
    quotes.map(({ text }) => text),
    ["Paragraph 7 says something of its own."],
  );
});

test("any key puts the bar away and does its own work; Escape does only that", (t) => {
  const { bar, drag, keys, replies } = chat(t);
  const type = (data) => keys.map((hear) => hear(data));
  const released = "\x1b[97;1:3u";
  assert.deepEqual(type("\x1b"), [undefined], "without a bar the key is Pi's");
  drag([1, 3], [10, 3]);
  type(released);
  assert.equal(bar(), 4, "a key that was down before");
  assert.deepEqual(type("a"), [undefined]);
  assert.equal(bar(), -1);
  drag([1, 3], [10, 3]);
  assert.deepEqual(type("\x1b"), [{ consume: true }]);
  assert.equal(bar(), -1);
  replies.dispose();
  assert.equal(keys.length, 0);
});

test("no bar comes while the plugin is switched off", (t) => {
  const { bar, drag } = chat(t, { settings: { "general.enabled": false } });
  drag([1, 3], [10, 3]);
  assert.equal(bar(), -1);
});

test("replies.bar off leaves the selection alone, and its shortcut works all the same", async (t) => {
  const { bar, drag, focused, quotes, replies, screen } = chat(t, { settings: { "replies.bar": false } });
  drag([1, rowOf(1)], [50, rowOf(1)]);
  assert.equal(bar(), -1);
  assert.equal(focused(), 1, "a viewer beside the chat no longer has the keyboard, where the shortcut would go");
  await replies.reply();
  assert.equal(quotes[0].text, "Paragraph 1 says something of its own.");
  assert.equal(screen.hasActiveSelection(), false, "the shortcut means the next one from here on");
});

test("in a narrow chat the shortcuts leave the bar, not the names, and every name is where one presses it", async (t) => {
  const { column, drag, lines, press, quotes, resize } = chat(t, {
    source: "Blue sky.\n\nRed sun.",
    settings: { "keys.reply": "ctrl+shift+r", "keys.aside": "ctrl+shift+q" },
  });
  const words = () =>
    lines()
      .find((line) => line.includes("Reply"))
      ?.trim();
  drag([1, 1], [9, 3]);
  assert.match(words(), /^Reply \S+ │ Ask aside \S+$/);
  // Nothing breaks differently in twenty columns, so the selection stands, and its bar gets smaller.
  resize(20);
  assert.equal(words(), "Reply │ Ask aside");
  press([column() + 1, 4]);
  await until(() => quotes.length === 1);
  assert.equal(quotes[0].text, "Blue sky.\n\n Red sun.");
});

test("when the chat is laid out anew under a selection, it goes, and its bar too: other text stands there now", async (t) => {
  const { bar, drag, notes, quotes, replies, resize, screen } = chat(t, {
    source: `${"Please consider the requirements first. ".repeat(3).trim()}\n\nBlue sky.\n\nRed sun.`,
  });
  const row = screen.getScreenLines().findIndex((line) => line.includes("Blue sky."));
  drag([1, row], [9, row]);
  assert.equal(bar(), row + 1);
  resize(30);
  assert.equal(bar(), -1);
  await replies.reply();
  assert.deepEqual(quotes, []);
  assert.match(notes.at(-1), /nothing to answer to/, "as without a selection");
  assert.equal(screen.hasActiveSelection(), false);
});

test("a selection in an answer that is still written stays while its line grows", async (t) => {
  const { bar, drag, messages, quotes, replies, screen } = chat(t, { source: "Blue sky.\n\nRed" });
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
  assert.equal(quotes[0].text, "Blue sky.\n\n Red");
});

test("a label leads to its passage in the chat or in its page, or says that it cannot", (t) => {
  const { drag, lines, notes, opened, press, quotes, replies, screen } = chat(t);
  drag([1, rowOf(3)], [50, rowOf(4)]);
  void replies.reply();
  press([1, 1]);
  screen.scrollBy(60);
  replies.show(quotes[0]);
  assert.match(lines()[3], /Paragraph 3/);
  assert.equal(
    screen.getActiveSelectionText().replace(/\s+/g, " ").trim(),
    "Paragraph 3 says something of its own. Paragraph 4 says something of its own.",
  );
  assert.deepEqual(notes, []);
  void replies.reply();
  assert.deepEqual(quotes[1], quotes[0], "it can be answered to once more");
  const copied = { text: PARAGRAPHS[3], source: { kind: "answer", title: "a text I copied" } };
  replies.show(copied);
  const elsewhere = JSON.stringify([
    [7, 0, 3, 0],
    [7, 0, 3, 5],
  ]);
  replies.show({ ...copied, source: { ...copied.source, anchor: elsewhere } });
  assert.deepEqual(notes, [
    "Where this passage stands was not noted.",
    "This passage has changed or is no longer in the chat.",
  ]);
  replies.show({ text: "x", source: { kind: "page", title: "Page", path: "/a/page.html", anchor: "[-1]" } });
  assert.deepEqual(opened, [["/a/page.html", { text: "x", anchor: "[-1]" }]]);
});

test("what was copied is quoted letter for letter, however much it is like the last answer", async (t) => {
  const { picks, quotes, replies } = chat(t);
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
    assert.match(picks.pop()[0], /^1\. Clipboard · /);
    assert.deepEqual(quotes.pop(), { text: copied, source: { kind: "answer", title: "a text I copied" } });
  }
});

test("a passage that meets a command waits, and is at the prompt as soon as that has room", async (t) => {
  let free = false;
  const { drag, notes, quotes, replies } = chat(t, { takes: () => free });
  drag([1, rowOf(1)], [50, rowOf(1)]);
  await replies.reply();
  await until(() => notes.length === 1);
  assert.match(notes[0], /The prompt holds a command/);
  assert.deepEqual(quotes, []);
  free = true;
  replies.collect();
  await until(() => quotes.length === 1);
  assert.equal(quotes[0].text, "Paragraph 1 says something of its own.");
});

const says = (text, stopReason = "stop") => ({
  role: "assistant",
  content: [{ type: "text", text }],
  stopReason,
  timestamp: 1,
});

test("the parts of the last answer are listed in the words the chat shows, and quoted as they are written", async (t) => {
  t.mock.method(tui.getNativeClipboard(), "getText", async () => "");
  const { picks, quotes, replies, scope } = chat(t);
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
    assert.deepEqual(picks.pop(), [`1. ${label}`]);
    const chosen = quotes.pop();
    assert.deepEqual(chosen, { text: source, source: { kind: "answer", title: "your answer" } });
  }
});

test("a part that is written twice says which one was picked", async (t) => {
  t.mock.method(tui.getNativeClipboard(), "getText", async () => "");
  const { quotes, replies, scope } = chat(t);
  scope.ctx.sessionManager.appendMessage(says("## North\n\nCorrect.\n\n## South\n\nCorrect."));
  scope.ctx.ui.select = async (_title, labels) => labels[3];
  await replies.reply();
  assert.equal(quotes[0].source.place, "after “South”");
});

test("a reply that cannot be kept says so instead of ending Pi", async (t) => {
  const { bar, column, drag, notes, press, replies, scope } = chat(t, { takes: () => false });
  const folder = join(scope.agentDir, "pi-rich-content");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "letters"), "a file where the folder should be");
  drag([1, rowOf(1)], [50, rowOf(1)]);
  press([column() + 1, bar()]);
  await until(() => notes.length === 1);
  assert.match(notes[0], /letters/);
  assert.throws(() => replies.deliver({ text: "x", source: { kind: "answer", title: "your answer" } }), /letters/);
});

test("while an answer is written, its finished parts can be picked, and the list says that more is to come", async (t) => {
  t.mock.method(tui.getNativeClipboard(), "getText", async () => "");
  const { notes, picks, quotes, replies, scope, titles } = chat(t);
  const { sessionManager } = scope.ctx;
  let idle = true;
  scope.ctx.isIdle = () => idle;
  const listed = async () => (await replies.reply(), [titles.pop(), picks.pop()]);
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
  assert.equal(quotes.at(-1).text, "Now it **is**.");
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
  const { picks, quotes, replies, scope } = chat(t);
  const { promise, resolve } = Promise.withResolvers();
  t.mock.method(tui.getNativeClipboard(), "getText", () => promise);
  const reply = replies.reply();
  scope.end();
  resolve("too late");
  await reply;
  assert.deepEqual([picks, quotes], [[], []]);
});

test("a picker returning after its session ended cannot reach another prompt", async (t) => {
  const { replies, scope, quotes } = chat(t);
  const modal = Promise.withResolvers();
  const began = Promise.withResolvers();
  scope.ctx.sessionManager.appendMessage(says("The old chat."));
  scope.ctx.ui.select = async (_, labels) => {
    began.resolve();
    await modal.promise;
    return labels[0];
  };
  const pick = replies.reply();
  await began.promise;
  scope.end();
  replies.dispose();
  modal.resolve();
  await pick;
  assert.deepEqual(quotes, []);
});
