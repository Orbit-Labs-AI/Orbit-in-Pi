import { createRequire } from "node:module";
import { host } from "../../../../scripts/pi/host.mjs";

const { visibleWidth } = createRequire(host().sdkEntry)("@earendil-works/pi-tui");

/** An answer with what a selection has to get right: emphasis, a formula, wide characters, a table and code. */
export const ANSWER = [
  "The **advantage** $A_t$ tells how much better an action is than the average one, 所以需要基线。",
  "| Name | Rate |\n|---|---|\n| Pi | 42 |\n| Rex | 7 |",
  "```python\ndef step(x):\n    return x * 2\n```",
  "The end.",
].join("\n\n");
/** Its last words are on the screen before the session has it. The tokens are counted when it does. */
export const ANSWERED = /The end\.[^]*↓20/;

/** The shortcuts of the tests, the same on every platform, as a terminal with the Kitty keyboard protocol sends them. */
const KEYS = { select: "ctrl+shift+x", reply: "ctrl+shift+r", aside: "ctrl+shift+q" };
export const press = (ui, key) => ui.type(`\x1b[${{ select: 120, reply: 114, aside: 113 }[key]};6u`);
export const withKeys = { "pi-rich-content/config.json": { keys: KEYS } };

/** Answers to a passage as a person does: drags over it, presses the shortcut, writes into the box and saves with Enter. */
export async function replyTo(ui, from, to, comment = "") {
  drag(ui, from, to);
  press(ui, "reply");
  await ui.see("╭ Reply · ", "the box for the comment");
  if (comment) ui.type(comment);
  ui.key("Enter");
  await ui.see((view) => !view.includes("╭ Reply"), "the comment is saved");
}

/** Drags the mouse from the beginning of one text on the screen to the end of another, in the same row or below it. */
export function drag(ui, from, to = from) {
  const { rows } = ui;
  const first = rows.findIndex((row) => row.includes(from));
  const last = rows.findIndex(
    (row, index) => index >= first && row.includes(to, index === first ? row.indexOf(from) : 0),
  );
  if (first < 0 || last < 0) throw new Error(`${from} … ${to} is not on the screen\n${rows.join("\n")}`);
  const start = rows[first].indexOf(from);
  const end = rows[last].indexOf(to, last === first ? start : 0) + to.length;
  const [left, right] = [visibleWidth(rows[first].slice(0, start)) + 1, visibleWidth(rows[last].slice(0, end))];
  ui.type(`\x1b[<0;${left};${first + 1}M`);
  ui.type(`\x1b[<32;${right};${last + 1}M`);
  ui.type(`\x1b[<0;${right};${last + 1}m`);
}
