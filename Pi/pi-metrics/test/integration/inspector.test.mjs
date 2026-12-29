import assert from "node:assert/strict";
import test from "node:test";
import { display } from "../support/dashboard-host.mjs";
import { openEngine } from "../support/engine.mjs";
import { close, FREE, NO_COST } from "../support/pricing.mjs";

const injected = (content) => ({ role: "custom", customType: "reminder", content, timestamp: 1 });
const turn = ({ feed }, entryId) => feed.answer({ kind: "turn", entryId });
const sections = (s, id, kind) => turn(s, id).sections.filter((section) => section.kind === kind);

test("a reply shows its thinking, its text, its calls and what they answered, also when a call id comes again", (t) => {
  const s = openEngine(t);
  s.user("question");
  const replies = ["first", "second"].map((answer) => {
    const call = { type: "toolCall", id: "reused", name: "read", arguments: { path: answer } };
    const thinking = { type: "thinking", thinking: `About ${answer}.` };
    const id = s.reply([thinking, { type: "text", text: "Reading." }, call]);
    s.result("reused", "read", { content: [{ type: "text", text: answer }], isError: answer === "second" });
    return id;
  });
  s.engine.sync(s.ctx);
  for (const [at, id] of replies.entries()) {
    const answer = ["first", "second"][at];
    assert.deepEqual(
      turn(s, id).sections.map(({ kind, badge, content }) => [kind, badge, content]),
      [
        ["thinking", "thinking", `About ${answer}.`],
        ["assistant", "text", "Reading."],
        ["tool_call", "read", `{\n  "path": "${answer}"\n}`],
        ["tool_result", at ? "error" : "read", answer],
      ],
    );
  }
  assert.equal(turn(s, "nothing"), null);
});

test("what extensions added to the request of a reply can still be read after later ones, cut to a bearable length", (t) => {
  const s = openEngine(t);
  const ask = (reminder) => {
    s.user("question");
    s.request([{ role: "user", content: "question", timestamp: 1 }, injected(reminder)]);
    const id = s.reply("answer");
    s.engine.sync(s.ctx);
    return id;
  };
  const first = ask(`first ${"x".repeat(50_000)}`);
  const second = ask("second");
  const [long] = sections(s, first, "ephemeral");
  assert.match(long.content, /^first x+\n… \d+ characters omitted …\nx+$/);
  assert.ok(long.content.length <= 4100);
  assert.deepEqual(
    sections(s, second, "ephemeral").map(({ content }) => content),
    ["second"],
  );
  assert.equal(s.view.turns.at(-1).harnessInjectionCount, 1);
});

test("what is no reply can be read too: prompts, system messages, notes of extensions, shell commands, summaries", (t) => {
  const s = openEngine(t);
  const user = s.user("A prompt.");
  const system = s.sm.appendMessage({
    role: "system",
    content: "",
    sections: { skills: null, rex_terminal: "terminal rules" },
    toolsAdded: [{ name: "late" }],
    toolsRemoved: [{ name: "read" }],
    timestamp: 2,
  });
  const note = s.sm.appendCustomMessageEntry("note", "From an extension.", true);
  const bash = s.sm.appendMessage({ role: "bashExecution", command: "ls", output: "a", exitCode: 0, timestamp: 3 });
  const summary = s.sm.appendCompaction("What happened.", user, 10);
  s.engine.sync(s.ctx);
  const read = (id) => turn(s, id).sections.map(({ title, content }) => [title, content]);
  assert.deepEqual(read(user), [["User Prompt", "A prompt."]]);
  assert.deepEqual(read(system), [
    ["Section removed: skills", ""],
    ["Section: rex_terminal", "terminal rules"],
    ["Tools added", "late"],
    ["Tools removed", "read"],
  ]);
  assert.deepEqual(read(note), [["Harness Custom Message (note)", "From an extension."]]);
  assert.deepEqual(read(bash), [["Bash Execution", "$ ls\na"]]);
  assert.deepEqual(read(summary), [["Compaction Summary", "What happened."]]);
  assert.deepEqual(
    s.view.turns.map(({ role, isHarnessInjected, preview }) => [role, isHarnessInjected, preview]),
    [
      ["user", false, "A prompt."],
      ["system", true, "System: skills removed, rex_terminal, +1 tools, −1 tools"],
      ["custom", true, "From an extension."],
      ["bashExecution", true, "!ls"],
      ["compactionSummary", true, "What happened."],
    ],
  );
});

test("a summary costs its turn what it costs the totals, at the price of the plan's model", (t) => {
  const plan = { provider: "google-sub-1", id: "orchard", cost: FREE };
  const s = openEngine(t, {
    model: plan,
    models: [plan, { ...plan, provider: "google", cost: { ...FREE, input: 2, output: 12 } }],
  });
  s.sm.appendModelChange(plan.provider, plan.id);
  const usage = { ...FREE, input: 100_000, output: 2000, totalTokens: 102_000, cost: { ...NO_COST } };
  s.sm.appendCompaction("summary", s.sm.getLeafId(), 120_000, undefined, false, usage);
  const [turn] = s.view.turns;
  for (const cost of [turn.costUsd, turn.equivalentCost, s.view.telemetry.nativeTotals.cost]) close(cost, 0.224);
});

test("a long session keeps every turn, step and event, and hands them out in pages", (t) => {
  const s = openEngine(t);
  for (let n = 0; n < 1200; n++) s.reply(`answer ${n}`, { output: 1 }, { model: n % 2 ? "one" : "another" });
  const { turns, listTotals } = s.view;
  assert.deepEqual([turns.length, turns[0].preview], [1000, "answer 200"], "a snapshot has the latest");
  assert.deepEqual(listTotals, { turns: 1200, points: 1200, events: 1199, codemode: 0 });
  const page = (list, from, limit) => s.feed.answer({ kind: "page", list, start: from, limit });
  const { items, start, total } = page("turns", 0, 3);
  assert.deepEqual(
    [items.map(({ preview }) => preview), start, total],
    [["answer 0", "answer 1", "answer 2"], 0, 1200],
  );
  const size = (...asked) => page(...asked).items.length;
  assert.deepEqual(
    [size("points", 1199, 5), size("events", 0, 5000), size("turns", -5, NaN), size("turns", 9999, 5)],
    [1, 1000, 0, 0],
  );
});

test("a tool result joins an open reply once, without refreshing every other turn", (t) => {
  const s = openEngine(t);
  s.user("question");
  const entryId = s.reply([{ type: "toolCall", id: "t", name: "read", arguments: { path: "notes" } }]);
  const dashboard = display(s.view, { ask: (question, receive) => receive(s.feed.answer(question)) });
  t.after(s.feed.subscribe((delta) => dashboard.view.receive(delta)));
  dashboard.keys("4", "enter");
  assert.match(dashboard.screen(96, 27), /notes/);
  s.result("t", "read", { content: [{ type: "text", text: "result arrived" }] });
  s.feed.getSnapshot();
  assert.match(dashboard.screen(), /result arrived/);
  dashboard.screen();
  assert.deepEqual(
    dashboard.questions.map((q) => q.entryId),
    [entryId, entryId],
  );
  assert.equal(s.view.agents.nodes[0].turns, 1, "neither prompt nor tool output is another reply");
});
