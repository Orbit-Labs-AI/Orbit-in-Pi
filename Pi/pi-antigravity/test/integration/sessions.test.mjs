import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { AGENT_EVENT_V2 } from "../../src/kit/metrics/contract.ts";
import { callsOwnTool, says, toolUpdate } from "../support/agy.mjs";
import { ACCOUNT, PiWithAgy } from "../support/pi.mjs";
import { claude, user } from "../support/transcript.mjs";

const KEPT = Symbol.for("orbit.pi-antigravity.runtime");
const answers = (...texts) => ({ prompts: texts.map((text) => ({ updates: [says(text)] })) });
const inputs = (pi) => pi.replies.map(({ usage }) => usage.input);

test("a fork before a question goes on in a branch of AGY's conversation, and nothing is sent or billed twice", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: answers("one", "two", "three") });
  const observed = [];
  pi.bus.on(AGENT_EVENT_V2, (observation) => observed.push(observation));
  await pi.ask("first question");
  await pi.ask("second question");
  const original = pi.binding().strictSessionId;
  await pi.runtime.fork(pi.promptEntry("second question").id);
  const { _meta, sessionId } = pi.agy.requests("session/fork")[0];
  assert.equal(sessionId, original);
  assert.deepEqual(_meta.jetbrains, { air: { fork: { messageId: "message-1" } } }, "after the reply to the first");
  assert.equal(await pi.ask("another direction"), "three");
  const { prompt, sessionId: branch } = pi.agy.requests("session/prompt")[2];
  assert.deepEqual(prompt, [{ type: "text", text: "another direction" }]);
  assert.notEqual(branch, original);
  assert.deepEqual([inputs(pi), observed], [[100, 100], []], "the steps the branch began with are the original's");
});

test("a fork stored with its first prompt bills only new steps, even when the original ran further", async (t) => {
  const pi = await PiWithAgy.start(t, {
    scenario: {
      lazyForkThrough: 1,
      prompts: [50_000, 60_000, 100, 200].map((input) => ({ updates: [says("Answer.")], tokens: { input } })),
    },
  });
  await pi.ask("first question");
  await pi.ask("later question");
  await pi.runtime.fork(pi.promptEntry("later question").id);
  await pi.ask("another direction");
  await pi.ask("continue");
  assert.deepEqual(inputs(pi), [50_000, 100, 200]);
});

test("a fork that AGY cannot make begins with Pi's history instead", async (t) => {
  const pi = await PiWithAgy.start(t, { history: [user("old question"), claude("old answer")] });
  await pi.runtime.fork(pi.promptEntry("old question").id, { position: "at" });
  await pi.ask("go on");
  assert.deepEqual(pi.agy.requests("session/fork"), []);
  assert.match(pi.agy.prompts[0], /old question[^]*go on$/);
});

test("a clone of a whole session goes on in a branch too", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: answers("one") });
  await pi.ask("first question");
  await pi.runtime.fork(pi.session.sessionManager.getLeafId(), { position: "at" });
  await pi.ask("second question");
  assert.deepEqual(pi.agy.prompts, ["first question", "second question"]);
  assert.equal(pi.agy.requests("session/fork").length, 1);
});

test("/tree to another branch leaves AGY's conversation, and the next one begins with that branch", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: answers("ANSWER ONE", "ANSWER TWO", "three") });
  await pi.ask("first question");
  await pi.ask("second question");
  const left = pi.binding().strictSessionId;
  const { id } = pi.entries().find(({ message }) => message?.role === "assistant");
  await pi.session.navigateTree(id);
  assert.deepEqual(pi.agy.requests("session/close"), [{ sessionId: left }]);
  await pi.ask("another way");
  assert.match(pi.agy.prompts[2], /ANSWER ONE[^]*another way$/);
  assert.doesNotMatch(pi.agy.prompts[2], /second question|ANSWER TWO/);
  assert.notEqual(pi.binding().strictSessionId, left);
});

test("after a compaction a new conversation begins with the summary, which knows the files AGY's own tools changed", async (t) => {
  const edit = { content: [{ type: "diff", path: "/src/a.ts", oldText: "a", newText: "b" }] };
  const pi = await PiWithAgy.start(t, {
    piSettings: { compaction: { enabled: false, keepRecentTokens: 1 } },
    scenario: {
      prompts: [
        {
          updates: [
            callsOwnTool("e", "pending", { name: "edit_file" }),
            toolUpdate("e", "completed", edit),
            callsOwnTool("v", "pending", { name: "view_file", rawInput: { AbsolutePath: "/src/seen.ts" } }),
            toolUpdate("v", "completed"),
            callsOwnTool("w", "pending", { name: "write_to_file", rawInput: { TargetFile: "/src/new.ts" } }),
            toolUpdate("w", "completed"),
            says("ANSWER ONE"),
          ],
        },
        { updates: [says("ANSWER TWO")] },
        { updates: [says("THE SUMMARY")] },
      ],
    },
  });
  await pi.ask("first question");
  await pi.ask("second question");
  const before = pi.binding().strictSessionId;
  const { details } = await pi.session.compact();
  assert.deepEqual([details.modifiedFiles.sort(), details.readFiles], [["/src/a.ts", "/src/new.ts"], ["/src/seen.ts"]]);
  await pi.ask("third question");
  const prompt = pi.agy.prompts.at(-1);
  assert.match(prompt, /\[pi compaction summary\]\n[^]*THE SUMMARY[^]*third question$/);
  assert.doesNotMatch(prompt, /ANSWER ONE/);
  assert.notEqual(pi.binding().strictSessionId, before);
});

test("a session is not compacted because one turn of AGY read much in many small steps, and Pi says why", async (t) => {
  const steps = (count, cacheRead) => Array.from({ length: count }, () => ({ input: 10_000, cacheRead }));
  const pi = await PiWithAgy.start(t, {
    piSettings: { compaction: { enabled: true, keepRecentTokens: 1 } },
    scenario: { prompts: [{ updates: [says("Done.")], tokens: steps(12, 90_000) }] },
  });
  await pi.ask("first question");
  await pi.ask("a long task");
  assert.equal(
    pi.entries().some(({ type }) => type === "compaction"),
    false,
  );
  assert.match(
    pi.ui.text,
    /Not compacted: the last AGY turn read 1,200,000 tokens over many steps, but the context holds only/,
  );
});

test("a session whose context is really full is compacted", async (t) => {
  const pi = await PiWithAgy.start(t, {
    piSettings: { compaction: { enabled: true, keepRecentTokens: 1 } },
    scenario: {
      prompts: [
        { updates: [says("One.")] },
        { updates: [says("Two.")], tokens: { input: 200_000, cacheRead: 900_000 } },
      ],
    },
  });
  await pi.ask("first question");
  await pi.ask("second question");
  await until(() => pi.entries().some(({ type }) => type === "compaction"), "the compaction");
  assert.doesNotMatch(pi.ui.text, /Not compacted/);
});

test("another session leaves agy running and frees what the last one had open; coming back goes on with it", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: answers("one") });
  await pi.ask("first question");
  const [file, conversation] = [pi.session.sessionFile, pi.binding().strictSessionId];
  await pi.runtime.newSession();
  assert.deepEqual(pi.agy.requests("session/close"), [{ sessionId: conversation }]);
  await pi.ask("elsewhere");
  assert.notEqual(pi.agy.requests("session/prompt")[1].sessionId, conversation);
  await pi.runtime.switchSession(file);
  await pi.ask("second question");
  assert.equal(pi.agy.requests("session/prompt")[2].sessionId, conversation);
  assert.deepEqual(pi.agy.prompts, ["first question", "elsewhere", "second question"]);
  assert.equal(pi.agy.processes.length, 1);
});

test("/reload goes on with the same agy and the same conversation", async (t) => {
  const pi = await PiWithAgy.start(t);
  await pi.ask("one");
  await pi.session.reload();
  await pi.ask("two");
  assert.deepEqual([pi.agy.processes.length, pi.agy.requests("session/new").length], [1, 1]);
  assert.deepEqual(pi.agy.prompts, ["one", "two"]);
  assert.deepEqual(
    pi.replies.map(({ stopReason }) => stopReason),
    ["stop", "stop"],
  );
});

test("a runtime kept for a reload that never comes ends itself, and agy with it", async (t) => {
  const pi = await PiWithAgy.start(t);
  await pi.ask("one");
  const { runtime } = globalThis[KEPT];
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await runtime.dispose({ preserveForReload: true });
  t.mock.timers.tick(14_000);
  assert.ok(globalThis[KEPT]);
  t.mock.timers.tick(1_000);
  t.mock.timers.reset();
  await pi.agy.ended();
  await until(() => globalThis[KEPT] === undefined, "the runtime to go");
});

test("a runtime another release left in the process ends before this one begins", async (t) => {
  const ended = [];
  globalThis[KEPT] = { facade: { dispose: async (options) => void ended.push(options) } };
  const pi = await PiWithAgy.start(t);
  assert.deepEqual(ended, [{ preserveForReload: false }]);
  assert.equal(await pi.ask("hello"), "ok");
});

test("a session on another model loads nothing for AGY, and has no agy to end", async (t) => {
  const pi = await PiWithAgy.start(t, { model: "other/other-model" });
  pi.otherSays("hi");
  await pi.ask("hello");
  assert.equal(globalThis[KEPT], undefined);
  assert.equal(existsSync(join(pi.agentDir, "pi-antigravity", "sessions.json")), false);
  await pi.ask("/agy models");
  assert.ok(globalThis[KEPT], "a command needs it");
});

test("AGY's title for a conversation names Pi's session, unless the user has named it", async (t) => {
  const titled = (title) => ({ updates: [says("ok"), { sessionUpdate: "session_info_update", title }] });
  const pi = await PiWithAgy.start(t, {
    scenario: { prompts: [titled("Fix the login\u001b]0;x\u0007 redirect"), titled("Another")] },
  });
  await pi.ask("one");
  assert.equal(pi.session.sessionName, "Fix the login redirect");
  await pi.ask("two");
  assert.equal(pi.session.sessionName, "Fix the login redirect");
});

test("choosing an account says what its model will get of the session, once", async (t) => {
  const pi = await PiWithAgy.start(t, { model: "other/other-model" });
  await pi.use(`${ACCOUNT}/gemini-4-neon`);
  assert.equal(pi.ui.text, "", "there is nothing to hand over");
  await pi.use("other/other-model");
  pi.otherSays("hi");
  await pi.ask("hello");
  await pi.use(`${ACCOUNT}/gemini-4-neon`);
  assert.match(pi.ui.text, /Its next turn gets this session's history: up to 150 kB of text and the newest 10 images/);
  await pi.ask("go on");
  pi.ui.notices.length = 0;
  await pi.use("other/other-model");
  await pi.use(`${ACCOUNT}/gemini-4-neon`);
  assert.equal(pi.ui.text, "");
});

test("loading the plugin leaves another package's data in place even when that package is not installed", async (t) => {
  const file = "antigravity-bridge/notes.txt";
  const pi = await PiWithAgy.start(t, { files: { [file]: "keep" } });
  assert.equal(readFileSync(join(pi.agentDir, file), "utf8"), "keep");
});

test("settings and accounts that cannot be used are named at the start", async (t) => {
  const pi = await PiWithAgy.start(t, {
    files: {
      "pi-antigravity/config.json": {
        steer: { mode: "sideways" },
        accounts: { list: [{ id: ACCOUNT }, { id: "bad" }] },
      },
    },
  });
  const [{ message, level }] = pi.ui.notices;
  assert.equal(level, "warning");
  assert.match(message, /steer\.mode/);
  assert.match(message, /skipped account "bad"/);
});

test("a print run answers, and neither updates agy nor asks for the quota", async (t) => {
  const pi = await PiWithAgy.start(t, { mode: "print", env: { PI_OFFLINE: undefined } });
  assert.equal(await pi.ask("hello"), "ok");
  assert.deepEqual(
    pi.agy.commands.filter((command) => command !== "models"),
    [],
  );
});
