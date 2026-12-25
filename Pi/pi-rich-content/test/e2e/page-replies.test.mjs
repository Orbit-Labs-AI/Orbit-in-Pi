import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { textOf } from "../../../../scripts/pi/testkit/model.mjs";
import { Terminal, TERMINAL_PLATFORM } from "../../../../scripts/pi/testkit/terminal.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { graphics, piInRex, richPi } from "../support/pi.mjs";
import { drag, press, withKeys } from "../support/replies.mjs";

const tty = { skip: !TERMINAL_PLATFORM };
const said = (request) => textOf(request.messages.findLast(({ role }) => role === "user"));
/** Words wherever one drags. */
const PAGE = `<h2>Plan</h2><p style="margin:0;font:32px/1.2 monospace">${"grow ".repeat(600)}</p>`;
/** Writes down how many passages were colored in it, one after the other. The viewer keeps that storage when it closes. */
const DIARY = `<script>
  setInterval(() => {
    const colored = String(CSS.highlights.get("pi-reply")?.size ?? 0);
    const seen = (localStorage.colored ?? "0").split(",");
    if (seen.at(-1) !== colored) localStorage.colored = [...seen, colored].join();
  }, 20);
</script>`;
const showing =
  (html) =>
  ({ messages }) => {
    if (messages.at(-1).role === "tool") return "Look at the page.";
    return said({ messages }) === "Show it." ? { tool: "artifact", args: { title: "Plans", html } } : "Understood.";
  };
const mouse = (ui, code, [column, row], end = "M") => ui.type(`\x1b[<${code};${column};${row}${end}`);
function dragCells(ui, from, to) {
  mouse(ui, 0, from);
  mouse(ui, 32, [Math.round((from[0] + to[0]) / 2), to[1]]);
  mouse(ui, 32, to);
  mouse(ui, 0, to, "m");
}
/** Selects in the page and answers to it with the shortcut, all at once. */
function comment(ui, from, to, words) {
  dragCells(ui, from, to);
  press(ui, "reply");
  ui.type(words);
  ui.key("Enter");
}

test(
  "a comment in the viewer's own pane is at the prompt of the chat, and an aside opens beside both",
  tty,
  async (t) => {
    const { pi, rex } = await piInRex(t, {
      env: { ...graphics, TERM_PROGRAM: "rex" },
      files: withKeys,
      respond: showing(PAGE + DIARY),
    });
    const ui = pi.terminal(t, { mode: "regular", session: "pane", args: ["--no-builtin-tools"] });
    await ui.see("Fixture ready");
    ui.send("Show it.");
    await until(() => rex().picture === "pi | Viewer", "the viewer opens beside the chat");
    const { command } = Object.values(rex().state.programs).at(-1);
    const pane = Terminal.start(t, { command, env: pi.env, cwd: pi.project, columns: 90, rows: 36 });
    await pane.see((view) => /Plans .*Close/.test(view) && view.includes("\u{10eeee}"), "the page in the pane", 9000);
    await ui.see("Look at the page.");
    comment(pane, [12, 9], [40, 9], "quite fast?");
    await ui.see(/^\[Reply #1\] quite fast\?$/m);
    comment(pane, [12, 20], [40, 22], "数据?");
    await ui.see(/^\[Reply #2\] 数据\?$/m);
    await ui.see(/\[Reply #1\] Plans, the \d+th of \d+ such passages · “grow( grow)+”/);
    ui.key("Enter");
    await ui.see("Understood.");
    const { path } = /\((?<path>\/.*\.html)\)/.exec(said(pi.model.requests.at(-1))).groups;
    assert.match(
      said(pi.model.requests.at(-1)).replaceAll(path, "FILE"),
      /^\[Reply #1\] to the page “Plans”, the \d+(?:st|nd|rd|th) of \d+ such passages \(FILE\):\n\n> [grow ]+\n\nquite fast\?\n\n\[Reply #2\] to the page “Plans”, the \d+(?:st|nd|rd|th) of \d+ such passages \(FILE\):\n\n> [grow ]+\n\n数据\?$/,
    );
    dragCells(pane, [12, 9], [40, 9]);
    press(pane, "aside");
    await until(
      () => /aside/.test(rex().picture),
      () => rex().picture,
    );
    await pane.see("Opening a side conversation…");
    await ui.exit();
    const states = join(pi.agentDir, "pi-rich-content", "artifact-state");
    await until(() => existsSync(states) && readdirSync(states).length > 0, "the page's storage is kept");
    const { colored } = readJson(join(states, readdirSync(states)[0]));
    assert.match(colored, /2.*,0$/, "both passages were marked in the pane, and none any more once they were sent");
  },
);

test(
  "beside the chat in one terminal, a comment waits at the prompt, and a selection there gets the keyboard",
  tty,
  async (t) => {
    const pi = await richPi(t, { env: graphics, files: withKeys, respond: showing(PAGE) });
    const ui = pi.terminal(t, { columns: 176, rows: 44, session: "dock", args: ["--no-builtin-tools"] });
    await ui.see("Fixture ready");
    ui.send("Show it.");
    await ui.see((view) => /Plans .*Close/.test(view) && view.includes("\u{10eeee}"), "the page beside the chat", 9000);
    await ui.see("Look at the page.");
    comment(ui, [110, 12], [140, 12], "Too fast?");
    await ui.see(/\[Reply #1\] Too fast\?/);
    await ui.see("At your prompt");
    // The viewer has the keyboard, for the next comment.
    press(ui, "reply");
    await ui.see("Select a passage first");
    drag(ui, "Look at", "page.");
    await ui.see("Reply ⌃⇧R │ Ask aside ⌃⇧Q");
    press(ui, "reply");
    await ui.see(/\[Reply #2\]/);
    ui.send("Which one?");
    await ui.see("Understood.");
    assert.match(
      said(pi.model.requests.at(-1)),
      /^\[Reply #1\] to the page “Plans”, the \d+(?:st|nd|rd|th) of \d+ such passages \(.*\.html\):\n\n> [grow ]+\n\nToo fast\?\n\n\[Reply #2\] to your answer:\n\n> Look at the page\.\n\nWhich one\?$/,
    );
    await ui.exit();
  },
);
