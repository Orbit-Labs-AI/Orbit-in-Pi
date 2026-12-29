import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { textOf } from "../../../../scripts/pi/testkit/model.mjs";
import { Terminal, TERMINAL_PLATFORM } from "../../../../scripts/pi/testkit/terminal.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { graphics, piInRex, richPi } from "../support/pi.mjs";
import { press, replyTo, withKeys } from "../support/replies.mjs";
import { pidOf, TOGGLE } from "../support/viewer-session.mjs";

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
const click = (ui, at) => (mouse(ui, 0, at), mouse(ui, 0, at, "m"));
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
    await ui.see("[Reply #1] quite fast?");
    comment(pane, [12, 20], [40, 22], "数据?");
    await ui.see("[Reply #2] 数据?");
    // A click on the marked words, and what is typed right behind it.
    click(pane, [20, 9]);
    pane.type(" Or slow?");
    pane.key("Enter");
    await ui.see("[Reply #1] quite fast? Or slow?");
    await ui.see(/^\[Reply #1\] \[Reply #2\]$/m, "changed, not added once more");
    comment(pane, [12, 28], [40, 28], "Not needed.");
    await ui.see("[Reply #3] Not needed.");
    click(pane, [20, 28]);
    pane.key("Tab", "Enter");
    await ui.see((view) => !view.includes("#3"), "Delete takes the chip along");
    ui.key("Enter");
    await ui.see("Understood.");
    const { path } = /\((?<path>\/.*\.html)\)/.exec(said(pi.model.requests.at(-1))).groups;
    assert.match(
      said(pi.model.requests.at(-1)).replaceAll(path, "FILE"),
      /^\[Reply #1\] to the page “Plans”, the \d+(?:st|nd|rd|th) of \d+ such passages \(FILE\):\n\n> [grow ]+\n\nquite fast\? Or slow\?\n\n\[Reply #2\] to the page “Plans”, the \d+(?:st|nd|rd|th) of \d+ such passages \(FILE\):\n\n> [grow ]+\n\n数据\?$/,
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

async function beside(t, files = withKeys) {
  const pi = await richPi(t, { env: graphics, files, respond: showing(PAGE) });
  const ui = pi.terminal(t, { columns: 176, rows: 44, session: "dock", args: ["--no-builtin-tools"] });
  await ui.see("Fixture ready");
  ui.send("Show it.");
  await ui.see((view) => /Plans .*Close/.test(view) && view.includes("\u{10eeee}"), "the page beside the chat", 9000);
  await ui.see("Look at the page.");
  return { ui, pi };
}

test(
  "a comment that is still being written is at the prompt once the viewer is closed, dies or goes with the session",
  tty,
  async (t) => {
    const { pi, ui } = await beside(t);
    const cursor = () =>
      ui.tmux("display-message", "-p", "-t", "pi:0.0", "#{cursor_x} #{cursor_y}").trim().split(" ").map(Number);
    const write = async (words) => {
      // A page that has just come back may still be drawing.
      const select = async () => {
        dragCells(ui, [110, 12], [140, 12]);
        return until(() => /Copied .*Keys go/.test(ui.screen), "a copy", { timeoutMs: 800 }).catch(() => false);
      };
      await until(select, "a passage is selected");
      press(ui, "reply");
      await until(() => cursor()[1] < 30, "the cursor is in the field for the comment");
      const [, row] = cursor();
      ui.key("C-d"); // In an open comment this key belongs to the field, not to Pi.
      ui.type(`\x1b[200~${words}\nIt\ngoes\non\nand\non.\x1b[201~`);
      await until(() => cursor()[1] > row, "the field grows with its lines");
    };
    const reopen = async () => {
      await ui.see((view) => !/Plans .*Close/.test(view), "the viewer is gone");
      ui.type(TOGGLE);
      await ui.see((view) => /Plans .*Close/.test(view) && view.includes("\u{10eeee}"), "the page again", 9000);
    };
    await write("Closed.");
    ui.clickOn("Close");
    await ui.see(/\[Reply #1\] Closed\. It goes/);
    await reopen();
    await write("Killed.");
    const rows = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" }).trim().split("\n");
    const parents = new Map(rows.map((row) => row.trim().split(/\s+/, 2).map(Number)));
    const isOurs = (pid) => pid === pidOf(ui) || (parents.has(pid) && isOurs(parents.get(pid)));
    const viewers = rows.filter((row) => row.includes("pane/main.mjs")).map((row) => Number.parseInt(row, 10));
    process.kill(viewers.find(isOurs), "SIGKILL");
    await ui.see("[Reply #2] Killed. It goes");
    ui.key("Enter");
    await ui.see("Understood.");
    assert.equal(said(pi.model.requests.at(-1)).match(/to the page “Plans”/g).length, 2);
    await reopen();
    await write("Left.");
    // The input field, two rows above the title of the artifact.
    ui.click(20, 38);
    ui.send("/new");
    await ui.see("New session started");
    await ui.see(/\[Reply #\d\] Left\. It goes/);
    ui.key("Enter");
    await ui.see("Understood.");
    assert.match(
      said(pi.model.requests.at(-1)),
      /^\[Reply #\d\] to the page “Plans”, [^]*\n\nLeft\.\nIt\ngoes\non\nand\non\.$/,
    );
    await ui.exit();
  },
);

test(
  "an unfinished comment follows the viewer through a fork without leaving a second reply behind",
  tty,
  async (t) => {
    const { pi, ui } = await beside(t);
    dragCells(ui, [110, 12], [140, 12]);
    await ui.see(/Copied .*Keys go/);
    press(ui, "reply");
    ui.type("Only once.");
    ui.click(20, 38);
    ui.send("/fork");
    await ui.see("Select a user message");
    ui.key("Enter");
    await ui.see("Save or discard the comment", "a fork before the artifact would close the comment", 4000);
    ui.send("Follow up.");
    await ui.see("Understood.");
    ui.send("/fork");
    await ui.see("Select a user message");
    ui.key("Enter");
    await ui.see(
      (view) => view.includes("Forked to new session") && /Plans .*Close/.test(view) && view.includes("\u{10eeee}"),
      "the viewer has come back in the fork",
    );
    ui.clickOn("Close");
    await ui.see(/\[Reply #\d+\] Only once\./);
    assert.match(ui.screen, /Follow up\. \[Reply #1\]/);
    ui.key("Enter");
    await ui.see("Understood.");
    assert.equal(said(pi.model.requests.at(-1)).split("Only once.").length, 2);
    await ui.exit();
  },
);

test("Select in the dock gives the next keys to the page without sending the draft", tty, async (t) => {
  const { pi, ui } = await beside(t);
  ui.type("Keep this draft.");
  await ui.see("Keep this draft.");
  const count = pi.model.requests.length;
  ui.clickOn("Select");
  await ui.see(/Plans .*Done/, "selection is on");
  ui.key("Space", "Down", "Space", "Enter");
  ui.type("Do they agree?");
  ui.key("Enter");
  await ui.see("[Reply #1] Do they agree?", "a comment beside the original draft", 4000);
  assert.match(ui.screen, /Keep this draft\..*\[Reply #1\]/);
  assert.equal(pi.model.requests.length, count);
  ui.clickOn("Close");
  await ui.see((view) => !/Plans .*Close/.test(view), "the page is closed");
  ui.key("Enter");
  await ui.see("Understood.");
  assert.match(said(pi.model.requests.at(-1)), /^Keep this draft\. \[Reply #1\][^]*\n\nDo they agree\?$/);
  await ui.exit();
});

test(
  "a comment the chat cannot queue reopens for editing without touching the command at the prompt",
  tty,
  async (t) => {
    const { ui } = await beside(t, { ...withKeys, "pi-rich-content/letters": "a file where the folder should be" });
    ui.type("!pwd");
    await ui.see("!pwd");
    comment(ui, [110, 12], [140, 12], "Too fast?");
    await ui.see(/╭ Reply .*\n.*Too fast\?/);
    ui.type(" For whom?");
    ui.key("Escape");
    await ui.see("Esc discards");
    const edited = "Too fast? For whom?";
    await ui.see(edited);
    ui.key("Escape");
    // The warning replaced the title on the first Escape. Only the second one closes the field.
    await ui.see((view) => view.includes("!pwd") && !view.includes(edited), "the comment closes but the command stays");
    ui.type(" -L");
    await ui.see("!pwd -L", "the prompt has the keyboard again");
    ui.key("C-u");
    await ui.see((view) => !view.includes("!pwd"), "the command clears");
    await ui.exit();
  },
);

test(
  "beside the chat in one terminal, a comment waits at the prompt, and a selection there gets the keyboard",
  tty,
  async (t) => {
    const { pi, ui } = await beside(t);
    comment(ui, [110, 12], [140, 12], "Too fast?");
    await ui.see(/\[Reply #1\] Too fast\?/);
    await ui.see("At your prompt");
    // The viewer has the keyboard, for the next comment.
    press(ui, "reply");
    await ui.see("Select a passage first");
    await replyTo(ui, "Look at", "page.", "Which one?");
    await ui.see("[Reply #2] Which one?");
    ui.key("Enter");
    await ui.see("Understood.");
    assert.match(
      said(pi.model.requests.at(-1)),
      /^\[Reply #1\] to the page “Plans”, the \d+(?:st|nd|rd|th) of \d+ such passages \(.*\.html\):\n\n> [grow ]+\n\nToo fast\?\n\n\[Reply #2\] to your answer:\n\n> Look at the page\.\n\nWhich one\?$/,
    );
    await ui.exit();
  },
);
