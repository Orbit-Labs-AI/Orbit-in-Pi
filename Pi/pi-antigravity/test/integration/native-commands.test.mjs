import assert from "node:assert/strict";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { AgyPanes } from "../../src/panes/panes.ts";
import { says, thinks } from "../support/agy.mjs";
import { PiWithAgy } from "../support/pi.mjs";

test("the task, subagent, diff and metrics views all open on the current conversation", async (t) => {
  const pi = await PiWithAgy.start(t, { settings: { commands: { native: true } } });
  await pi.ask("start");
  const opened = [];
  t.mock.method(AgyPanes.prototype, "view", async ({ command }, { id }) => {
    opened.push([command, id]);
    return true;
  });
  t.mock.method(AgyPanes.prototype, "page", async (page, { id }) => void opened.push([page, id]));
  for (const command of ["/agy tasks", "/agy subagents", "/diff", "/agy metrics"]) await pi.session.prompt(command);
  assert.deepEqual(
    opened,
    ["/tasks", "/agents", "/diff", "metrics"].map((name) => [name, pi.binding().strictSessionId]),
  );
});

test("an unavailable command and a planned command missing its task are never sent as text", async (t) => {
  const pi = await PiWithAgy.start(t, {
    scenario: { commands: { orchestration: ["goal", "plan"] }, listDelayMs: 120 },
    settings: { acp: { profile: "orchestration" }, commands: { native: true } },
  });
  // An ordinary turn can finish before AGY lists the commands of this conversation. /goal waits for that list.
  await pi.session.prompt("/goal start");
  await pi.asked("session/prompt");
  await pi.session.waitForIdle();
  await pi.session.prompt("/boost work");
  assert.match(pi.ui.text, /does not offer \/boost/);
  await pi.session.prompt("/plan /goal");
  assert.match(pi.ui.text, /Usage: \/plan \/goal <task>/);
  assert.deepEqual(pi.agy.prompts, ["/goal start"]);
});

test("/agy compact asks Pi for a summary in a strict conversation", async (t) => {
  const pi = await PiWithAgy.start(t, { piSettings: { compaction: { enabled: false, keepRecentTokens: 1 } } });
  await pi.ask("first question");
  await pi.ask("second question");
  await pi.session.prompt("/agy compact");
  await until(() => pi.entries().some(({ type }) => type === "compaction"), "Pi to compact the session");
  assert.match(pi.ui.text, /Compacting with Pi/);
  assert.ok(!pi.agy.prompts.includes("/compact"));
});

test("/agy compact reaches AGY itself when the active conversation offers it", async (t) => {
  const pi = await PiWithAgy.start(t, { settings: { acp: { profile: "orchestration" } } });
  await pi.ask("first question");
  await pi.session.prompt("/agy compact");
  const [first, compact] = await pi.asked("session/prompt", 2);
  assert.equal(compact.sessionId, first.sessionId);
  assert.equal(pi.agy.prompts[1], "/compact");
  await pi.session.waitForIdle();
});

test("/agy btw needs a question and an open conversation, even when native commands are off", async (t) => {
  const pi = await PiWithAgy.start(t);
  await pi.session.prompt("/agy btw");
  assert.match(pi.ui.text, /Usage: \/agy btw <question>/);
  await pi.session.prompt("/agy btw why?");
  assert.match(pi.ui.text, /no AGY conversation/i);
  assert.deepEqual(pi.agy.prompts, []);
});

test("/btw answers in a fork and displays only the answer, outside the session history", async (t) => {
  const aside = { match: "Side question", updates: [says("It is "), thinks("thinking"), says("42.")] };
  const pi = await PiWithAgy.start(t, { settings: { commands: { native: true } }, scenario: { prompts: [aside] } });
  await pi.ask("start");
  const history = pi.conversation;
  await pi.session.prompt("/btw what is the answer?");
  const [first, side] = pi.agy.requests("session/prompt");
  assert.equal(pi.agy.requests("session/fork")[0].sessionId, first.sessionId);
  assert.notEqual(first.sessionId, side.sessionId);
  assert.match(pi.agy.prompts[1], /what is the answer\?$/);
  assert.deepEqual(pi.conversation, history);
  assert.equal(pi.events.at(-1).text, "btw: what is the answer?\nIt is 42.");
});

test("Escape stops just the pending side question and clears its status", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: { prompts: [{ match: "Side question", hold: true }] } });
  await pi.ask("start");
  const side = pi.session.prompt("/agy btw wait");
  await pi.asked("session/prompt", 2);
  assert.match([...pi.ui.statuses.values()].join(), /Esc stops it/);
  pi.ui.press("a");
  pi.ui.press("\u001b");
  await side;
  assert.match(pi.ui.text, /Side question stopped/);
  assert.doesNotMatch([...pi.ui.statuses.values()].join(), /Esc stops it/);
  assert.ok(!pi.events.some(({ text }) => text?.includes("btw:")));
  await pi.ask("continue");
  const [first, , last] = pi.agy.requests("session/prompt");
  assert.equal(last.sessionId, first.sessionId);
});
