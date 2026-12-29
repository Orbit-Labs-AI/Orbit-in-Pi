import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { plainTheme } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { SwarmStatus } from "../../src/swarm/status.ts";
import { displaySafe } from "../../src/text/display.ts";
import { teamRows } from "../../src/transcript/team-rows.ts";
import { View } from "../../src/transcript/view.ts";
import { drawing } from "../support/cards.mjs";

const WIDTHS = [32, 40, 60, 80, 120, 160];
/** Narrower than a phone, where a row that is too wide would still end Pi. */
const NARROWEST = [8, 12, 20, 26];
const parser = {
  name: "parser",
  role: "worker",
  model: "gemini-4-neon-high",
  task: "Find every place that drops a token",
};
const coordinator = { name: "coordinator", role: "coordinator", model: "gemini-4-neon-high" };
const call = (name, about, state = "done") => ({ name, about, state });
const calls = [
  call("read_file", "parser.ts"),
  call("read_file", "lexer.ts"),
  call("run_command", "$ npm test", "failed"),
];
const long = Array.from({ length: 30 }, (_, line) => `${line + 1}. 第 ${line + 1} 处：\`parser.ts\` 会丢掉词元。`).join(
  "\n",
);
const message = { kind: "agent_message", from: parser, to: ["coordinator", "history"], text: long, seq: 4, calls };

test("a message says who speaks to whom, in which role, on which model and with which task", async () => {
  const { card } = await drawing();
  const [head, about] = card({ ...message, text: "Found." }, { width: 80 }).rows;
  assert.equal(head, " ● parser → coordinator, history  #4");
  assert.equal(about, "   worker · gemini-4-neon-high · Find every place that drops a token");
  const { rows } = card({ ...message, text: "Found.", to: [] }, { width: 160 });
  assert.match(rows[0], /● parser → the board {2}#4 {2}worker · gemini-4-neon-high · Find/, "in one row where it fits");
  assert.equal(
    card({ kind: "agent_message", from: coordinator, to: ["you"] }).text,
    "◆ coordinator → you  gemini-4-neon-high",
  );
});

test("a long message shows its beginning, how long it is and the key that opens it; a click opens it alone", async () => {
  const { card } = await drawing();
  const shown = card(message, { width: 80 });
  assert.match(
    shown.text,
    /1\. 第 1 处[^]*… 30 lines in all \(ctrl\+o opens it\)\n {3}▸ 3 calls, 1 failed: read_file ×2, run_command$/,
  );
  assert.doesNotMatch(shown.text, /第 30 处/);
  assert.equal(shown.click(), true);
  assert.match(shown.text, /第 30 处[^]*▾ 3 calls[^]*✓ read_file parser\.ts\n[^]*✗ run_command \$ npm test$/);
  assert.equal(shown.click(), true);
  assert.doesNotMatch(shown.text, /第 30 处/, "and a second one closes it");
  const short = card({ ...message, text: "Found.", calls: [], from: { name: "parser" } });
  assert.equal(short.click(), false, "Pi keeps the click on what has no more to show");
});

test("an attachment has its decoded size before and after Pi started storing only the size", async () => {
  const { card } = await drawing();
  const data = Buffer.alloc(10).toString("base64");
  const image = { kind: "content_block", block: { type: "image", mimeType: "image/png", data } };
  for (const entry of [image, displaySafe(image)]) assert.match(card(entry).text, /image\/png \(10 B\)/);
});

test("no card is wider than the chat, closed or open, at any width", async () => {
  const { card, steer, reply } = await drawing();
  const over = {
    kind: "swarm_activity",
    team: "root",
    isCutOff: true,
    swarmTitle: "Dropped tokens",
    swarmMembers: [
      { ...parser, phase: "stopped" },
      { ...coordinator, phase: "done" },
    ],
  };
  const content = [{ type: "text", text: long }];
  for (const width of [...NARROWEST, ...WIDTHS])
    for (const expanded of [false, true])
      for (const [draw, data] of [
        [card, message],
        [card, { kind: "tool_calls", from: parser, calls, state: "failed", reason: "The model is overloaded." }],
        [card, { kind: "tool_calls", from: coordinator, calls }],
        [
          card,
          { kind: "tool_call", from: coordinator, name: "run_command", args: { CommandLine: "echo ".repeat(40) } },
        ],
        [card, over],
        [steer, { content, details: { to: "coordinator" } }],
        [reply, { content, details: { from: coordinator } }],
      ])
        for (const row of draw(data, { expanded, width }).rows)
          assert.ok(visibleWidth(row) <= width, `${width}: ${row}`);
});

test("damaged data shows its error in its place, because an error while drawing would end Pi", async () => {
  const { card } = await drawing();
  const { text } = card({ kind: "agent_message", from: { name: "parser", task: 5 }, to: [], text: "x" }, { width: 80 });
  assert.match(text, /^AGY's part cannot be drawn: /);
});

test("what AGY said between turns is the coordinator's word to the user, with its calls in one row", async () => {
  const { reply } = await drawing();
  const tools = [
    { name: "read_board", status: "completed", title: "Read the board" },
    { name: "run_command", status: "in_progress", title: "npm test" },
  ];
  const content = [
    { type: "text", text: "[Antigravity background reply]\nBoth have reported.\n✓ Read the board\n… npm test" },
  ];
  const shown = reply({ content, details: { from: coordinator, tools } }, { width: 80 });
  assert.equal(
    shown.text,
    [
      "◆ coordinator → you  between turns  gemini-4-neon-high",
      "   Both have reported.",
      "   ▸ 2 calls: read_board, run_command",
    ].join("\n"),
  );
  shown.click();
  assert.match(
    shown.text,
    /✓ read_board Read the board\n {5}… run_command npm test/,
    "what still runs is not called done",
  );
  assert.match(
    reply({ content: "[Antigravity background reply]\nOld." }).text,
    /^◆ AGY → you {2}between turns\n {3}Old\.$/,
  );
});

const STATES = ["working", "asking", "failed", "waiting", "done", "working", "working", "waiting", "stopped"];

/** A coordinator with workers, one in each state. */
const team = (states = STATES, name = "worker") => {
  const lead = { ...coordinator, conversationId: "root", state: "working", doing: "swarm_wait" };
  const workers = states.map((state, index) => ({
    name: `${name}-${index + 1}`,
    role: "worker",
    conversationId: String(index),
    state,
    doing: `run_command $ step ${index + 1} of the long build`,
  }));
  const post = { seq: 7, author: "worker-1", text: "@coordinator **Found** `parser.ts`.", at: 1, isBrief: false };
  return new SwarmStatus("root", "Dropped tokens", [lead, ...workers], [post], () => 0);
};

test("above the editor a team of ten fits every width, who needs somebody stays, and the rest is counted", () => {
  for (const width of WIDTHS)
    for (const rows of [3, 5, 7]) {
      const lines = teamRows(team(), width, rows, new View(false, plainTheme), () => undefined);
      const text = lines.map((line) => line.text).join("\n");
      assert.ok(lines.length <= rows, `${width}x${rows}\n${text}`);
      for (const line of lines) assert.ok(line.width <= width, `${width}: ${line.text}`);
      assert.match(text, /! worker-2/, `${width}x${rows}\n${text}`);
      const shown = text.match(/[◐○!✗✓■] (?:worker-\d|coordinator)/g).length;
      const hidden = Number(/\+(\d+)$/m.exec(text)?.[1] ?? 0);
      assert.equal(shown + hidden, 10, `${width}x${rows}\n${text}`);
    }
});

test("few agents with long names keep to the width as well", async (t) => {
  const { ActivityWidget } = await import("../../src/transcript/widget.ts");
  let component;
  const ui = { theme: plainTheme, setWidget: (_key, create) => (component = create) };
  const widget = new ActivityWidget({ ui, context: { mode: "tui" } }, () => undefined);
  t.after(() => widget.clear());
  widget.showTeam(team(["asking", "failed"], "reviewer-of-the-migration-plan"));
  for (const width of [...NARROWEST, ...WIDTHS])
    for (const rows of [10, 24, 60])
      for (const row of component({ terminal: { rows }, requestRender() {} }).render(width))
        assert.ok(visibleWidth(row) <= width, `${width}: ${row}`);
});

test("the team tells its numbers in words where they fit, and a click opens what it is on", () => {
  const opened = [];
  const lines = teamRows(team(), 160, 7, new View(false, plainTheme), (about = "all") => opened.push(about));
  const [head, first] = lines;
  assert.match(
    head.text,
    /^◆ Dropped tokens {2}1 needs approval · 1 failed · 4 working · 2 waiting · 1 done · 1 stopped {2}\/agy activity$/,
  );
  assert.match(lines.at(-1).text, /^worker-1 → coordinator: Found parser\.ts\.$/);
  head.at(0)();
  first.at(first.text.indexOf("worker-1"))();
  lines.at(-1).at(3)();
  assert.deepEqual(opened, ["all", "@worker-1", "#7"]);
});
