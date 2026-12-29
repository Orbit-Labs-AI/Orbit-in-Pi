import assert from "node:assert/strict";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { callsOwnTool, says } from "../support/agy.mjs";
import { dialogs } from "../support/dialogs.mjs";
import hiddenNote from "../support/hidden-note.ts";
import { PiWithAgy } from "../support/pi.mjs";

const OTHER = "other/other-model";
const NEON = "antigravity-1/gemini-4-neon";
const QUIET = { rex: { swarmPane: false } };
const HOLD = { match: "long task", updates: [says("On it.")], hold: true };

/** What reached AGY: on which profile, the prompt itself, and what went along as context. */
const sent = (pi) =>
  pi.agy
    .requests()
    .filter(({ method }) => method === "session/prompt")
    .map(({ profile, params: { prompt } }) => ({
      profile,
      text: prompt.flatMap(({ type, text }) => (type === "text" ? [text] : [])).join("\n"),
      context: prompt.flatMap(({ resource }) => resource?.text ?? []).join("\n"),
    }));

const command = (text) => ({ profile: "orchestration", text });
const last = (pi) => {
  const { profile, text } = sent(pi).at(-1);
  return { profile, text };
};

/** A command returns before its turn has ended. */
async function runs(pi, text, count = sent(pi).length + 1) {
  await pi.session.prompt(text);
  await pi.asked("session/prompt", count);
  await pi.session.waitForIdle();
}

test("the first command of a session is one, though another extension put a message before it", async (t) => {
  const pi = await PiWithAgy.start(t, { settings: QUIET, extensions: [hiddenNote] });
  await runs(pi, "/agy swarm audit the code\nand the docs");
  const [{ context, ...first }] = sent(pi);
  assert.deepEqual(first, command("/swarm audit the code\nand the docs"));
  assert.equal(context.match(/You run in pane 7\./g).length, 1, "AGY hears the message as context");
});

test("what an extension adds behind a command is context, not a part of its task", async (t) => {
  const memory = (pi) =>
    pi.on("before_agent_start", () => ({
      message: { customType: "memory", content: "The user prefers tabs.", display: false },
    }));
  const pi = await PiWithAgy.start(t, { settings: QUIET, extensions: [memory] });
  await runs(pi, "/agy goal finish it");
  const [{ context, ...first }] = sent(pi);
  assert.deepEqual(first, command("/goal finish it"));
  assert.match(context, /The user prefers tabs\./);
});

test("a slash in an extension's note neither starts a workflow nor replaces the user's command", async (t) => {
  const notes = (api) =>
    api.on("before_agent_start", () => {
      api.sendMessage({ customType: "before", content: "/plan yesterday", display: false }, { triggerTurn: false });
      return { message: { customType: "after", content: "/goal tomorrow", display: false } };
    });
  const pi = await PiWithAgy.start(t, { settings: QUIET, extensions: [notes] });
  await pi.ask("an ordinary question");
  await runs(pi, "/agy swarm audit");
  assert.deepEqual(
    sent(pi).map(({ profile, text }) => ({ profile, text })),
    [{ profile: "strict", text: "an ordinary question" }, command("/swarm audit")],
  );
  for (const { context } of sent(pi)) assert.match(context, /\/plan yesterday[^]*\/goal tomorrow/);
});

test("a command given right after Escape runs, though AGY has not let go of its turn yet", async (t) => {
  const pi = await PiWithAgy.start(t, {
    settings: QUIET,
    scenario: { ignoreCancel: true, prompts: [HOLD] },
  });
  const run = pi.ask("a long task");
  await pi.wrote("On it.");
  const stopping = pi.session.abort();
  await pi.session.prompt("/agy swarm audit");
  await Promise.all([stopping, run]);
  await pi.asked("session/prompt", 2);
  assert.deepEqual(last(pi), command("/swarm audit"));
  await pi.session.waitForIdle();
});

test("Escape takes back what waited before it, and says so", async (t) => {
  const pi = await PiWithAgy.start(t, { settings: QUIET, scenario: { prompts: [HOLD] } });
  const run = pi.ask("a long task");
  await pi.wrote("On it.");
  await pi.session.prompt("/agy boost refactor");
  await pi.session.abort();
  await run;
  assert.match(pi.ui.text, /No longer waiting, and not sent: \/boost/);
  await pi.ask("something else");
  assert.equal(sent(pi).length, 2);
  assert.equal(last(pi).text, "something else");
});

test("commands that wait run one by one, each with a turn of its own, also when Pi hands out its queue at once", async (t) => {
  const pi = await PiWithAgy.start(t, {
    settings: QUIET,
    piSettings: { followUpMode: "all", steeringMode: "all" },
    scenario: { prompts: [{ match: "a task", updates: [says("On it."), says("Done.", { delayMs: 300 })] }] },
  });
  const run = pi.ask("a task");
  await pi.wrote("On it.");
  await pi.session.prompt("/agy boost one");
  await pi.say("and the changelog", { streamingBehavior: "followUp" });
  await pi.say("/goal two", { streamingBehavior: "followUp" });
  await pi.session.prompt("/agy swarm three");
  await run;
  await pi.asked("session/prompt", 5);
  await pi.session.waitForIdle();
  assert.deepEqual(
    sent(pi).map(({ text }) => text),
    ["a task", "and the changelog", "/boost one", "/goal two", "/swarm three"],
  );
});

test("a command typed while AGY writes is no steer: it runs once the turn has ended", async (t) => {
  const pi = await PiWithAgy.start(t, {
    settings: QUIET,
    scenario: { prompts: [{ match: "a task", updates: [says("On it."), says("Done.", { delayMs: 300 })] }] },
  });
  const run = pi.ask("a task");
  await pi.wrote("On it.");
  await pi.say("/goal ship it");
  await run;
  await pi.asked("session/prompt", 2);
  assert.deepEqual(last(pi), command("/goal ship it"));
  assert.equal(pi.replies[0].content.map(({ text }) => text).join(""), "On it.Done.");
  await pi.session.waitForIdle();
});

test("a command that Pi hands over together with a tool's result begins a turn of its own", async (t) => {
  const typed = (api) =>
    api.on("tool_call", async ({ toolName }) => {
      if (toolName === "codemode") await pi.say("/goal use [Image #1]");
    });
  const call = { name: "codemode", arguments: { code: "return 'tool output'" } };
  const pi = await PiWithAgy.start(t, {
    settings: QUIET,
    extensions: [typed],
    scenario: { prompts: [{ callTools: [call], updates: [says("Done.")] }] },
  });
  await pi.ask("run it");
  await pi.asked("session/prompt", 2);
  assert.deepEqual(last(pi), command("/goal use [Image #1]"));
  assert.match(sent(pi).at(-1).context, /tool output/);
  await pi.session.waitForIdle();
});

test("a command that waits runs on AGY, though the user has switched to another model meanwhile", async (t) => {
  const pi = await PiWithAgy.start(t, {
    settings: QUIET,
    scenario: { prompts: [{ match: "a task", updates: [says("On it."), says("Done.", { delayMs: 300 })] }] },
  });
  const run = pi.ask("a task");
  await pi.wrote("On it.");
  await pi.session.prompt("/agy boost it");
  await pi.use(OTHER);
  await run;
  await pi.asked("session/prompt", 2);
  assert.deepEqual(last(pi), command("/boost it"));
  await pi.session.waitForIdle();
  assert.equal(`${pi.session.model.provider}/${pi.session.model.id}`, NEON);
});

test("a command queued for an account stays on that account after a switch to another AGY account", async (t) => {
  const pi = await PiWithAgy.start(t, {
    accounts: ["antigravity-1", "antigravity-2"],
    settings: QUIET,
    scenario: { prompts: [{ match: "a task", updates: [says("On it."), says("Done.", { delayMs: 300 })] }] },
  });
  const run = pi.ask("a task");
  await pi.wrote("On it.");
  await pi.session.prompt("/agy boost it");
  await pi.use("antigravity-2/gemini-4-neon");
  await run;
  await pi.asked("session/prompt", 2);
  await pi.session.waitForIdle();
  assert.equal(pi.replies.at(-1).provider, "antigravity-1");
  assert.deepEqual(last(pi), command("/boost it"));
});

test("a command given on another model outlives the compaction that ends the run", async (t) => {
  const pi = await PiWithAgy.start(t, {
    model: OTHER,
    settings: QUIET,
    piSettings: { compaction: { enabled: true, reserveTokens: 960_000, keepRecentTokens: 1 } },
  });
  const typed = async () => {
    await pi.session.prompt("/agy boost it");
    return pi.text("word ".repeat(40_000));
  };
  pi.others.appendResponses([pi.text("first"), typed, pi.text("THE SUMMARY"), pi.text("THE SUMMARY")]);
  await pi.ask("one");
  await pi.ask("two");
  assert.ok(
    pi.entries().some(({ type }) => type === "compaction"),
    "the run ended with a compaction",
  );
  await pi.asked("session/prompt");
  assert.deepEqual(last(pi), command("/boost it"));
  await pi.session.waitForIdle();
});

test("commands given during manual compaction run separately, even if Pi sends all follow-ups together", async (t) => {
  const pi = await PiWithAgy.start(t, {
    settings: QUIET,
    piSettings: { compaction: { enabled: false, keepRecentTokens: 1 }, followUpMode: "all" },
    scenario: {
      prompts: [
        { match: "first" },
        { match: "second" },
        { match: "conversation", updates: [says("THE SUMMARY", { delayMs: 200 })] },
      ],
    },
  });
  await pi.ask("first");
  await pi.ask("second");
  const compacting = pi.session.compact();
  await until(() => pi.session.isCompacting, "the compaction");
  const tasks = ["boost it", "goal finish it", "plan ahead"];
  for (const task of tasks) await pi.session.prompt(`/agy ${task}`);
  await compacting;
  await until(() => last(pi).text === "/plan ahead", "the commands after the compaction");
  await pi.session.waitForIdle();
  assert.deepEqual(
    sent(pi)
      .slice(-3)
      .map(({ profile, text }) => ({ profile, text })),
    tasks.map((task) => command(`/${task}`)),
  );
});

test("a word with a slash in the middle of a message, or one AGY has no command for, is text", async (t) => {
  const pi = await PiWithAgy.start(t);
  for (const text of ["please /swarm this", "/etc is a folder", "/usr/bin holds what?"]) {
    await pi.ask(text);
    assert.deepEqual(last(pi), { profile: "strict", text });
  }
});

const asks = callsOwnTool("q", "pending", {
  name: "ask_question",
  rawInput: { questions: [{ question: "Color?", options: ["Red", "Blue"] }] },
});
const interview = { match: "/grill-me", updates: [asks, says("I need to know.")] };
const delayedInterview = { ...interview, updates: [says("Starting."), { ...asks, delayMs: 300 }] };

for (const [how, choose, answer] of [
  ["chosen in the dialog", true, "Red"],
  ["typed instead", false, "a dark red"],
])
  test(`an answer ${how} goes to the workflow that asked, and what comes after it does not`, async (t) => {
    const { custom, shown } = dialogs(t, choose ? [["1"]] : []);
    const pi = await PiWithAgy.start(t, { answers: { custom }, scenario: { prompts: [interview] } });
    await pi.ask("start");
    await pi.session.prompt("/agy grill-me colors");
    await pi.asked("session/prompt", 2);
    await pi.session.waitForIdle();
    assert.match(shown[0].text, /Color\?/);
    if (!choose) await pi.ask(answer);
    await pi.asked("session/prompt", 3);
    await pi.session.waitForIdle();
    const [, asked, answered] = pi.agy.requests("session/prompt");
    assert.equal(answered.sessionId, asked.sessionId);
    assert.deepEqual(answered.prompt, [{ type: "text", text: answer }]);
    await pi.ask("thanks");
    assert.equal(last(pi).profile, "strict");
  });

test("an answer chosen after a switch of account goes to the original workflow", async (t) => {
  const pi = await PiWithAgy.start(t, {
    accounts: ["antigravity-1", "antigravity-2"],
    answers: { custom: dialogs(t, [["1"]]).custom },
    scenario: { prompts: [delayedInterview] },
  });
  await pi.session.prompt("/agy grill-me colors");
  await pi.asked("session/prompt");
  await pi.use("antigravity-2/gemini-4-neon");
  await pi.asked("session/prompt", 2);
  await pi.session.waitForIdle();
  const [asked, answered] = pi.agy.requests("session/prompt");
  assert.equal(answered.sessionId, asked.sessionId);
  assert.equal(last(pi).text, "Red");
});

test("a workflow question is answered before the next waiting command", async (t) => {
  const pi = await PiWithAgy.start(t, {
    answers: { custom: dialogs(t, [["1"]]).custom },
    scenario: { prompts: [delayedInterview] },
  });
  await pi.session.prompt("/agy grill-me colors");
  await pi.asked("session/prompt");
  await pi.session.prompt("/agy goal publish it");
  await pi.asked("session/prompt", 2);
  await pi.session.waitForIdle();
  assert.deepEqual(
    sent(pi).map(({ text }) => text),
    ["/grill-me colors", "Red", "/goal publish it"],
  );
});

test("a follow-up written before a question was asked is not its answer, and the old dialog stays closed", async (t) => {
  const { custom, shown } = dialogs(t);
  const pi = await PiWithAgy.start(t, {
    answers: { custom },
    scenario: { prompts: [delayedInterview] },
  });
  await pi.session.prompt("/agy grill-me colors");
  await pi.asked("session/prompt");
  await pi.say("check the docs", { streamingBehavior: "followUp" });
  await pi.session.waitForIdle();
  assert.deepEqual(last(pi), { profile: "strict", text: "check the docs" });
  assert.deepEqual(shown, []);
});

test("an answer that Pi repeats after an error goes to the workflow again", async (t) => {
  const failing = { match: "Red", error: { code: -32000, message: "503 try again" } };
  const pi = await PiWithAgy.start(t, {
    piSettings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 1 } },
    answers: { custom: dialogs(t, [["1"]]).custom },
    scenario: { prompts: [interview, failing] },
  });
  await pi.session.prompt("/agy grill-me colors");
  await pi.asked("session/prompt", 3);
  await pi.session.waitForIdle();
  const ids = pi.agy.requests("session/prompt").map(({ sessionId }) => sessionId);
  assert.equal(new Set(ids).size, 1, ids.join());
});
