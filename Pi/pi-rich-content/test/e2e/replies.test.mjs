import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readLines } from "../../../../scripts/pi/testkit/files.mjs";
import { textOf } from "../../../../scripts/pi/testkit/model.mjs";
import { TERMINAL_PLATFORM } from "../../../../scripts/pi/testkit/terminal.mjs";
import { richPi } from "../support/pi.mjs";
import { ANSWER, ANSWERED, drag, press, replyTo, withKeys } from "../support/replies.mjs";

const tty = { skip: !TERMINAL_PLATFORM };
const said = (request) => textOf(request.messages.findLast(({ role }) => role === "user"));

test(
  "passages of an answer are commented beside them, changed at their mark, removed, sent together, and come back with ↑",
  tty,
  async (t) => {
    const pi = await richPi(t, { files: withKeys, respond: (_, turn) => (turn === 1 ? ANSWER : `Received ${turn}.`) });
    const ui = pi.terminal(t, { columns: 72, rows: 44, session: "replies" });
    await ui.see("Fixture ready");
    ui.send("Explain");
    await ui.see(ANSWERED);
    drag(ui, "better", "基线。");
    await ui.see("Reply ⌃⇧R │ Ask aside ⌃⇧Q");
    await ui.see(() => readLines(join(pi.project, "copies")).length === 1, "Pi copies the selection as before");
    assert.match(readLines(join(pi.project, "copies"))[0], /\n/, "the quote, unlike the clipboard, has no wrap");
    ui.clickOn("Reply ⌃⇧R");
    await ui.see("╭ Reply · “better an action is");
    assert.doesNotMatch(ui.screen, /Ask aside/);
    ui.type("Over that?");
    ui.key("Enter");
    await ui.see("[Reply #1] Over that?");
    await replyTo(ui, "Rex", "7", "Too low.");
    await ui.see("[Reply #2] Too low.");
    ui.clickOn("better an action");
    await ui.see(/╭ Reply #1 · .*\n.*Over that\?/);
    ui.key(...Array.from({ length: 5 }, () => "BSpace"));
    ui.type("what?");
    ui.key("Enter");
    await ui.see("[Reply #1] Over what?");
    await replyTo(ui, "return x");
    await ui.see("[Reply #3] the answer · “return x”");
    ui.clickOn("[Reply #3]");
    await ui.see("╭ Reply #3 · “return x”");
    ui.clickOn("Delete Tab");
    await ui.see((view) => !view.includes("Reply #3"), "the box, the chip and its row are gone");
    ui.type("Then go on.");
    ui.key("Enter");
    await ui.see("Received 2.");
    await ui.see("2 replies · click a label to view it");
    const sent = said(pi.model.requests[1]);
    assert.equal(
      sent,
      `[Reply #1] [Reply #2] Then go on.

[Reply #1] to your answer:

> better an action is than the average one, 所以需要基线。

Over what?

[Reply #2] to your answer:

> Rex\t7

Too low.`,
    );
    ui.key("Up");
    await ui.see((view) => view.split("[Reply #1] [Reply #2] Then go on.").length === 3, "the prompt comes back");
    await ui.see((view) => view.split("[Reply #1] Over what?").length === 3, "with its comments");
    ui.key("Enter");
    await ui.see("Received 3.");
    const later = sent.replaceAll("to your answer:", "to an earlier answer of yours:");
    assert.equal(said(pi.model.requests[2]), later, "the model has answered since");
    await ui.exit();
    // Another Pi knows the prompt only from the session.
    const again = pi.terminal(t, { columns: 100, rows: 44, session: "replies" });
    await again.see("2 replies · click a label to view it");
    again.key("Up");
    await again.see((view) => view.split("[Reply #1] Over what?").length > 2, "with its comments");
    again.key("Enter");
    await again.see("Received 4.");
    assert.equal(said(pi.model.requests[3]), later);
    await again.exit();
  },
);

test(
  "a click on a sent reply selects its passage where it was, not where the same words stand again",
  tty,
  async (t) => {
    const long = [ANSWER, ...Array.from({ length: 30 }, (_, index) => `Filler ${index}.`)].join("\n\n");
    const env = { PI_HYPERLINKS: "1" };
    const pi = await richPi(t, {
      env,
      files: withKeys,
      respond: (_, turn) => (turn === 1 ? long : `${ANSWER}\n\nReceived.`),
    });
    const open = async () => {
      const ui = pi.terminal(t, { columns: 100, rows: 30, session: "goto" });
      await ui.see("Fixture ready");
      return ui;
    };
    const leadsBack = async (ui) => {
      ui.key("C-End");
      await ui.see(() => ui.rows.join("\n").includes("Received."), "the end of the chat");
      ui.clickOn("[Reply #1] Over what?");
      await ui.see(() => ui.rows.join("\n").includes("Filler 0."), "the chat went to the first answer");
      const line = ui.ansi.split("\n").find((row) => row.includes("better an action"));
      assert.match(line, /\x1b\[[\d;]*7m[^\n]*better an action/, "the passage is selected");
    };
    const ui = await open();
    ui.send("Explain");
    await ui.see("Filler 29.");
    ui.key("C-Home");
    await ui.see("The end.");
    await replyTo(ui, "better", "基线。", "Over what?");
    ui.key("Enter");
    await leadsBack(ui);
    await ui.exit();
    // Another Pi knows the place from the session.
    const again = await open();
    await leadsBack(again);
    await again.exit();
  },
);

test(
  "the shortcut picks a cell and a code block for one comment; the sent chip finds its cell after resuming",
  tty,
  async (t) => {
    const pi = await richPi(t, {
      env: { PI_HYPERLINKS: "1" },
      files: withKeys,
      respond: (_, turn) => (turn === 1 ? ANSWER : "Received both."),
    });
    const open = async (columns) => {
      const ui = pi.terminal(t, { columns, rows: 44, session: "chosen" });
      await ui.see("Fixture ready");
      return ui;
    };
    const ui = await open(100);
    ui.send("Explain");
    await ui.see(ANSWERED);
    press(ui, "select");
    await ui.see(/Reply.*Ask aside.*Copy.*Done/);
    ui.clickOn("42");
    await ui.see("1 block · cell “Rate” of “Pi”");
    ui.clickOn("return x");
    await ui.see("2 blocks · code (python)");
    ui.key("Enter");
    await ui.see("2 passages");
    ui.type("Compare them.");
    ui.key("Enter");
    await ui.see("[Reply #1] Compare them.");
    ui.key("Enter");
    await ui.see("Received both.");
    assert.match(
      said(pi.model.requests[1]),
      /^\[Reply #1\] to 2 passages of your answer:\n\n1\. cell “Rate” of “Pi”:\n\n> 42\n\n2\. code \(python\):\n\n> def step\(x\):\n>     return x \* 2\n\nCompare them\.$/,
    );
    await ui.exit();
    const again = await open(80);
    await again.see("[Reply #1] Compare them.");
    again.clickOn("cell “Rate” of “Pi”");
    press(again, "reply");
    await again.see("╭ Reply · “42”", "the cell in the resumed answer is selected");
    again.key("Escape");
    await again.see((view) => !view.includes("╭ Reply ·"), "the comment box is closed");
    await again.exit();
  },
);

test(
  "without fullscreen mode a key lists the last answer in pieces, and a comment is written and changed",
  tty,
  async (t) => {
    const [first] = ANSWER.split("\n\n");
    const slow = [{ text: `${first}\n\n` }, { wait: 1500 }, { text: ANSWER.slice(first.length + 2) }];
    const pi = await richPi(t, { files: withKeys, respond: (_, turn) => (turn === 1 ? slow : "Received.") });
    const ui = pi.terminal(t, { columns: 100, rows: 44, mode: "regular" });
    await ui.see("Fixture ready");
    press(ui, "reply");
    await ui.see("There is nothing to answer to yet");
    ui.send("Explain");
    await ui.see("所以需要基线。");
    press(ui, "reply");
    await ui.see("Reply to · the answer is still being written");
    await ui.see("1. Paragraph · The advantage Aₜ tells how much better an action is");
    ui.key("Escape");
    await ui.see(ANSWERED);
    // What a terminal copies: the rows as they are drawn, with the formula as text.
    writeFileSync(join(pi.project, "clipboard"), "advantage Aₜ tells how much better\nan action");
    ui.type("Two things:");
    press(ui, "reply");
    await ui.see("Reply to");
    const list = ui.screen.slice(ui.screen.indexOf("Reply to"));
    assert.deepEqual(
      [...list.replace(/所以\s+需要基线。/, "所以需要基线。").matchAll(/^[^\n\w]*(\d\. .*)$/gm)].map(([, label]) =>
        label.trim(),
      ),
      [
        "1. Clipboard · advantage Aₜ tells how much better · an action",
        "2. Paragraph · The advantage Aₜ tells how much better an action is than the average one, 所以需要基线。",
        "3. Table · Name | Rate · Pi | 42 · Rex | 7",
        "4. Code · def step(x): · return x * 2",
        "5. Paragraph · The end.",
      ],
    );
    ui.key("Enter");
    await ui.see("╭ Reply · “advantage Aₜ");
    assert.match(ui.screen, /╰.*Save Enter ╯\n─+\nTwo things:/, "the box stands above the prompt");
    ui.type("whi?");
    ui.key("Enter");
    await ui.see("[Reply #1] whi?");
    press(ui, "reply");
    await ui.see("Change Reply #1 · whi?");
    ui.key("Enter");
    await ui.see("╭ Reply #1 · ");
    ui.resize(32, 44);
    await ui.see(() => ui.rows.some((row) => /╰ Delete ─+ Cancel ─ Save ╯/.test(row)), "all three buttons fit");
    ui.key("BSpace", "BSpace");
    ui.type("y?");
    ui.key("Enter");
    await ui.see("[Reply #1] why?");
    ui.resize(100, 44);
    press(ui, "reply");
    await ui.see("Reply to");
    ui.key("Down", "Down", "Down", "Down", "Enter");
    await ui.see("╭ Reply · “def step(x):");
    ui.type("wrong");
    ui.key("Enter");
    await ui.see("[Reply #2] wrong");
    ui.key("Enter");
    await ui.see("Received.");
    assert.equal(
      said(pi.model.requests[1]),
      "Two things: [Reply #1] [Reply #2]\n\n[Reply #1] to a text I copied:\n\n> advantage Aₜ tells how much better\n> an action\n\nwhy?\n\n" +
        "[Reply #2] to your answer:\n\n> ```python\n> def step(x):\n>     return x * 2\n> ```\n\nwrong",
    );
    ui.send("/rich reply");
    await ui.see("Reply to");
    ui.key("Enter");
    await ui.see("╭ Reply · “advantage Aₜ");
    ui.key("Tab", "Enter");
    await ui.see((view) => !view.includes("╭ Reply"), "Tab leads to Cancel");
  },
);

test(
  "a nested list keeps the copied line break, and an identical literal in a new chat stays literal on Up",
  tty,
  async (t) => {
    const pi = await richPi(t, {
      files: withKeys,
      respond: (_, n) => (n === 1 ? "- Total 10\n  - 20 in April\n  - 30 in May\n- End" : "Received " + n + "."),
    });
    const ui = pi.terminal(t, { columns: 104, rows: 40, session: "nested" });
    await ui.see("Fixture ready");
    ui.send("Show");
    await ui.see(/April[^]*↓20/);
    await replyTo(ui, "10", "20", "Same units?");
    ui.key("Enter");
    await ui.see("Received 2.");
    const [copied] = readLines(join(pi.project, "copies"));
    assert.equal(copied, "10\n   ◦ 20");
    assert.equal(said(pi.model.requests[1]), "[Reply #1] to your answer:\n\n> 10\n>    ◦ 20\n\nSame units?");
    ui.send("/new");
    await ui.see((s) => !s.includes("April") && !s.includes("/new"), "new chat");
    const literal = "[Reply #1] Same units?";
    ui.send(literal);
    await ui.see("Received 3.");
    ui.key("Up");
    await ui.see((s) => s.split(literal).length >= 3, "literal recalled");
    ui.key("Enter");
    await ui.see("Received 4.");
    assert.deepEqual(pi.model.requests.slice(2).map(said), [literal, literal]);
    await ui.exit();
  },
);
