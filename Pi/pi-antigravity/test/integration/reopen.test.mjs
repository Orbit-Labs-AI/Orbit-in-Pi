import assert from "node:assert/strict";
import test from "node:test";
import { says } from "../support/agy.mjs";
import { PiWithAgy } from "../support/pi.mjs";

/** A session with one answer of AGY's, opened again in a new Pi whose agy plays another scenario. */
async function reopened(t, scenario, options = {}) {
  const pi = await PiWithAgy.start(t, { scenario: { prompts: [{ updates: [says("FIRST ANSWER")] }] }, ...options });
  await pi.ask("first question");
  const { strictSessionId: conversation } = pi.binding();
  await pi.restart(scenario);
  const count = (method) =>
    pi.agy.requests(method).filter((params) => !params.sessionId || params.sessionId === conversation).length;
  return { pi, conversation, count };
}

const last = (pi) => pi.replies.at(-1);

test("a session opened again goes on in its conversation, which has the history already", async (t) => {
  const { pi, conversation, count } = await reopened(t);
  await pi.ask("second question");
  assert.deepEqual([count("session/resume"), count("session/load"), count("session/new")], [1, 0, 1]);
  assert.deepEqual(pi.agy.prompts, ["first question", "second question"]);
  assert.equal(pi.binding().strictSessionId, conversation);
  assert.deepEqual(
    pi.replies.map(({ usage }) => usage.input),
    [100, 100],
    "no step is billed again",
  );
});

test("a conversation AGY cannot resume is loaded, and the history AGY replays then is no new answer", async (t) => {
  const { pi, count } = await reopened(t, {
    locked: 1,
    replay: [says("FIRST ANSWER"), says("replayed")],
    prompts: [{ updates: [says("SECOND ANSWER")] }],
  });
  assert.equal(await pi.ask("second question"), "SECOND ANSWER");
  assert.deepEqual([count("session/resume"), count("session/load"), count("session/new")], [1, 1, 1]);
  assert.deepEqual(pi.agy.prompts.slice(1), ["second question"]);
});

const SLOW = { settings: { acp: { sessionTimeoutMs: 1_000 } } };
const LONG_REPLAY = [says("old, one"), says("old, two", { delayMs: 1_200 }), says("old, three")];

test("a history that is still being replayed when loading has taken too long is not taken for news either", async (t) => {
  const { pi } = await reopened(t, { locked: 1, replay: LONG_REPLAY }, SLOW);
  await pi.ask("second question");
  assert.match(last(pi).errorMessage, /could not open this session's conversation/);
  await pi.agy.sent("available_commands_update", 2);
  assert.equal(await pi.ask("second question"), "ok");
  assert.equal(
    pi.conversation.some((line) => line.includes("old, ")),
    false,
  );
});

test("a request repeated while AGY still replays the history gets its answer", async (t) => {
  const { pi } = await reopened(t, { locked: 1, replay: LONG_REPLAY.slice(0, 2) }, SLOW);
  await pi.ask("second question");
  assert.equal(last(pi).stopReason, "error");
  assert.equal(await pi.ask("second question"), "ok");
});

test("a conversation whose database is busy fails the turn unsent, and opens on the next one", async (t) => {
  const { pi, count } = await reopened(t, { locked: 2 });
  await pi.ask("second question");
  assert.match(
    last(pi).errorMessage,
    /could not open this session's conversation .*database is locked.*try your request again/,
  );
  assert.deepEqual([pi.agy.prompts.length, count("session/new")], [1, 1]);
  assert.equal(await pi.ask("second question"), "ok");
  assert.match(pi.agy.prompts[1], /second question$/);
  assert.equal(count("session/new"), 1);
});

test("one that cannot be opened for three turns in a row is given up for a new one with Pi's history", async (t) => {
  const { pi, conversation } = await reopened(t, { locked: 99 });
  await pi.ask("second question");
  await pi.ask("second question");
  assert.equal(pi.agy.prompts.length, 1);
  assert.equal(await pi.ask("second question"), "ok");
  assert.match(pi.agy.prompts[1], /first question[^]*FIRST ANSWER[^]*second question$/);
  assert.notEqual(pi.binding().strictSessionId, conversation);
});

test("one AGY no longer has is replaced at once, and the user hears of it", async (t) => {
  const { pi } = await reopened(t, { gone: true });
  assert.equal(await pi.ask("second question"), "ok");
  assert.match(pi.agy.prompts[1], /first question[^]*FIRST ANSWER[^]*second question$/);
  assert.match(pi.events.at(-1).text, /AGY no longer has this session's conversation; the turn starts a new one/);
});

test("an agy that ends while it opens a conversation is replaced once, without the user seeing it", async (t) => {
  const { pi, count } = await reopened(t, { diesOnceAt: "session/resume" });
  assert.equal(await pi.ask("second question"), "ok");
  assert.deepEqual([count("session/resume"), count("session/new"), pi.agy.prompts.length], [2, 1, 2]);
});

test("a conversation AGY has closed by itself is opened again instead of being replaced", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: { prompts: [{ updates: [says("one")], closes: true }] } });
  await pi.ask("first");
  const { sessionId } = pi.agy.requests("session/prompt")[0];
  await pi.session.setThinkingLevel("low");
  assert.equal(await pi.ask("second"), "ok");
  assert.deepEqual(
    pi.agy.requests("session/resume").map((params) => params.sessionId),
    [sessionId],
  );
  assert.deepEqual(pi.agy.prompts, ["first", "second"]);
});

test("one that only the prompt finds closed fails that turn, and not every later one", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: { prompts: [{ updates: [says("one")], closes: true }] } });
  await pi.ask("first");
  await pi.ask("second");
  assert.match(last(pi).errorMessage, /try your request again/);
  assert.equal(await pi.ask("second"), "ok");
  assert.equal(pi.agy.requests("session/new").length, 1);
});
