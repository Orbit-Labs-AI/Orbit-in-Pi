import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readLines } from "../../../../scripts/pi/testkit/files.mjs";
import { textOf } from "../../../../scripts/pi/testkit/model.mjs";
import { TERMINAL_PLATFORM } from "../../../../scripts/pi/testkit/terminal.mjs";
import { richPi } from "../support/pi.mjs";
import { ANSWER, ANSWERED, drag, press, withKeys } from "../support/replies.mjs";

const tty = { skip: !TERMINAL_PLATFORM };
const said = (request) => textOf(request.messages.findLast(({ role }) => role === "user"));

test(
  "passages of an answer are collected by mouse and key, commented, removed, sent together, and come back with ↑",
  tty,
  async (t) => {
    const pi = await richPi(t, { files: withKeys, respond: (_, turn) => (turn === 1 ? ANSWER : `Received ${turn}.`) });
    const ui = pi.terminal(t, { columns: 100, rows: 44, session: "replies" });
    await ui.see("Fixture ready");
    ui.send("Explain");
    await ui.see(ANSWERED);
    drag(ui, "better", "基线。");
    await ui.see("Reply ⌃⇧R │ Ask aside ⌃⇧Q");
    await ui.see(() => readLines(join(pi.project, "copies")).length === 1, "Pi copies the selection as before");
    ui.clickOn("Reply ⌃⇧R");
    await ui.see(/^\[Reply #1\]$/m);
    assert.doesNotMatch(ui.screen, /Ask aside/);
    ui.type("Over what?");
    drag(ui, "Rex", "7");
    press(ui, "reply");
    await ui.see(/^\[Reply #2\]$/m);
    ui.type("Too low.");
    drag(ui, "return x");
    press(ui, "reply");
    await ui.see("[Reply #3] the answer · “return x”");
    ui.key("BSpace", "BSpace", "BSpace");
    await ui.see((view) => !view.includes("[Reply #3]"), "a removed chip takes its line with it");
    ui.key("C-j", "C-j");
    ui.type("Then go on.");
    await ui.see("[Reply #2] the answer · “Rex 7”");
    ui.key("Enter");
    await ui.see("Received 2.");
    await ui.see("2 replies · click a label to view it");
    const sent = said(pi.model.requests[1]);
    assert.equal(
      sent,
      `[Reply #1] to your answer:

> better an action is than the average one, 所以需要基线。

Over what?

[Reply #2] to your answer:

> Rex\t7

Too low.

Then go on.`,
    );
    ui.key("Up");
    await ui.see((view) => view.split("[Reply #1] Over what?").length === 3, "the prompt comes back");
    ui.key("Enter");
    await ui.see("Received 3.");
    assert.equal(said(pi.model.requests[2]), sent);
    await ui.exit();
    // Another Pi knows the prompt only from the session.
    const again = pi.terminal(t, { columns: 100, rows: 44, session: "replies" });
    await again.see("2 replies · click a label to view it");
    again.key("Up");
    await again.see("[Reply #1] the answer · “better an action is than the average one, 所以需要基线。”");
    again.key("Enter");
    await again.see("Received 4.");
    assert.equal(said(pi.model.requests[3]), sent);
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
      ui.clickOn("[Reply #1] the answer");
      await ui.see(() => ui.rows.join("\n").includes("Filler 0."), "the chat went to the first answer");
      const line = ui.ansi.split("\n").find((row) => row.includes("better an action"));
      assert.match(line, /\x1b\[[\d;]*7m[^\n]*better an action/, "the passage is selected");
    };
    const ui = await open();
    ui.send("Explain");
    await ui.see("Filler 29.");
    ui.key("C-Home");
    await ui.see("The end.");
    drag(ui, "better", "基线。");
    press(ui, "reply");
    await ui.see(/^\[Reply #1\]$/m);
    ui.send("Over what?");
    await leadsBack(ui);
    await ui.exit();
    // Another Pi knows the place from the session.
    const again = await open();
    await leadsBack(again);
    await again.exit();
  },
);

test("without fullscreen mode a key lists the last answer in pieces, and the clipboard first", tty, async (t) => {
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
    [...list.matchAll(/^\W*(\d\. .*)$/gm)].map(([, label]) => label.trim()),
    [
      "1. Clipboard · advantage Aₜ tells how much better · an action",
      "2. Paragraph · The advantage Aₜ tells how much better an action is than the average one, 所以…",
      "3. Table · Name | Rate · Pi | 42 · Rex | 7",
      "4. Code · def step(x): · return x * 2",
      "5. Paragraph · The end.",
    ],
  );
  ui.key("Enter");
  await ui.see(/^\[Reply #1\]$/m);
  ui.type("why?");
  press(ui, "reply");
  await ui.see("Reply to");
  ui.key("Down", "Down", "Down", "Enter");
  await ui.see(/^\[Reply #2\]$/m);
  ui.type("wrong");
  ui.key("Enter");
  await ui.see("Received.");
  assert.equal(
    said(pi.model.requests[1]),
    "Two things:\n\n[Reply #1] to a text I copied:\n\n> advantage Aₜ tells how much better\n> an action\n\nwhy?\n\n" +
      "[Reply #2] to your answer:\n\n> ```python\n> def step(x):\n>     return x * 2\n> ```\n\nwrong",
  );
  ui.send("/rich reply");
  await ui.see("Reply to");
  ui.key("Enter");
  await ui.see(/^\[Reply #1\]$/m);
});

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
    drag(ui, "10", "20");
    press(ui, "reply");
    await ui.see(/^\[Reply #1\]$/m);
    ui.send("Same units?");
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
