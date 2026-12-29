import assert from "node:assert/strict";
import test from "node:test";
import { ANSWER_AGAIN, ORPHANED_RESULTS, TAKEN_OVER } from "../../src/history/prompt-blocks.ts";
import { says } from "../support/agy.mjs";
import { ACCOUNT, PiWithAgy } from "../support/pi.mjs";
import { call, claude, DOT, reply, result, user } from "../support/transcript.mjs";

const HOLD = { updates: [says("Let me see")], hold: true };
const script = (code) => ({ name: "codemode", arguments: { code } });
const last = (pi) => pi.replies.at(-1);

test("Escape ends the reply at once, stops AGY, and what AGY has stored is not sent again", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: { prompts: [HOLD, { updates: [says("Second answer.")] }] } });
  const run = pi.ask("first");
  await pi.wrote("Let me see");
  await pi.session.abort();
  await run;
  assert.equal(last(pi).stopReason, "aborted");
  assert.equal(pi.agy.requests("session/cancel").length, 1);
  await pi.ask("second");
  assert.deepEqual(pi.agy.prompts, ["first", "second"], "no history: the conversation holds the first prompt");
  assert.equal(pi.agy.requests("session/new").length, 1);
});

test("Escape while the answer is there and only AGY's last step is waited for ends the reply too, with its usage", async (t) => {
  const usage = { inputTokens: 500, outputTokens: 20, totalTokens: 520 };
  const pi = await PiWithAgy.start(t, {
    scenario: { prompts: [{ updates: [says("The answer.")], tokens: null, usage }] },
  });
  const run = pi.ask("first");
  await pi.wrote("The answer.");
  await new Promise((resolve) => setTimeout(resolve, 100));
  const pressed = Date.now();
  await pi.session.abort();
  await run;
  assert.ok(Date.now() - pressed < 1_000, `${Date.now() - pressed} ms`);
  assert.deepEqual([last(pi).stopReason, last(pi).usage.input, pi.answer], ["aborted", 500, "The answer."]);
  await pi.ask("second");
  assert.deepEqual(pi.agy.prompts, ["first", "second"]);
});

test("a prompt AGY never got goes with the next one, and Escape does not wait for a slow start", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: { openDelayMs: 600 } });
  const run = pi.ask("first");
  await pi.asked("session/new");
  const pressed = Date.now();
  await pi.session.abort();
  await run;
  assert.ok(Date.now() - pressed < 400, `${Date.now() - pressed} ms`);
  assert.equal(last(pi).stopReason, "aborted");
  assert.deepEqual(pi.agy.prompts, []);
  await pi.ask("second");
  assert.equal(pi.agy.prompts.length, 1);
  assert.match(pi.agy.prompts[0], /\[user\]\nfirst[^]*second$/);
});

const FAILURES = [
  ["a used-up quota names the commands that help", "RESOURCE_EXHAUSTED (code 429)", /\/agy usage/, [200, 429]],
  ["a missing sign-in names the command for it", "please sign in to continue", /\/agy login antigravity-1/, [200]],
  ["a broken connection says that it may pass", "dial tcp: no such host", /check connectivity or retry/, [200]],
  ["any other error stands as AGY said it", "something odd", /^something odd$/, [200]],
];
for (const [name, message, expected, statuses] of FAILURES)
  test(`${name}`, async (t) => {
    const seen = [];
    const watcher = (api) => api.on("after_provider_response", ({ status }) => void seen.push(status));
    const pi = await PiWithAgy.start(t, {
      extensions: [watcher],
      scenario: { prompts: [{ error: { code: -32000, message } }] },
    });
    await pi.ask("go");
    assert.equal(last(pi).stopReason, "error");
    assert.match(last(pi).errorMessage, expected);
    assert.deepEqual(seen, statuses);
  });

test("an agy that ends during a turn fails it, and the next prompt starts another process", async (t) => {
  const pi = await PiWithAgy.start(t, { scenario: { prompts: [{ dies: true }] } });
  await pi.ask("first");
  assert.equal(last(pi).stopReason, "error");
  assert.match(last(pi).errorMessage, /ACP process exited: code 1/);
  assert.equal(await pi.ask("second"), "ok");
  assert.equal(pi.agy.processes.length, 2);
  assert.equal(pi.agy.requests("session/resume")[0].sessionId, pi.agy.requests("session/prompt")[0].sessionId);
});

for (const [where, leave] of [
  ["a new session", (pi) => pi.runtime.newSession()],
  ["another branch", (pi) => pi.session.navigateTree(pi.promptEntry("one").id, { summarize: false })],
])
  test(`${where} does not wait for an AGY that has stopped answering`, { timeout: 20_000 }, async (t) => {
    const pi = await PiWithAgy.start(t, {
      settings: { acp: { sessionTimeoutMs: 300_000 } },
      scenario: { prompts: [{ updates: [says("fine")] }, { hangs: true }] },
    });
    await pi.ask("one");
    const run = pi.ask("two");
    await pi.asked("session/prompt", 2);
    await pi.session.abort();
    await run;
    await leave(pi);
    assert.equal(pi.agy.processes.length, 1, "it has not even been given up yet");
  });

test("a failure of AGY's agent ends the turn with an error, not with an answer that quotes it", async (t) => {
  const failure = says(
    "\n⚠ agent executor error: generating and executing: maxMessageTokens must be positive, got 0\n",
  );
  const pi = await PiWithAgy.start(t, {
    scenario: { prompts: [{ updates: [failure], unstored: true }, { updates: [failure, says("The answer.")] }] },
  });
  await pi.ask("hi");
  assert.equal(last(pi).stopReason, "error");
  assert.match(last(pi).errorMessage, /maxMessageTokens must be positive/);
  assert.deepEqual(last(pi).content, []);
  assert.equal(await pi.ask("again"), "The answer.");
  assert.match(pi.agy.prompts[1], /hi[^]*again/, "what AGY did not store is sent once more");
  assert.match(
    pi.events.find(({ kind }) => kind === "notice").text,
    /maxMessageTokens/,
    "one it recovered from is a note",
  );
});

test("Pi retries a transient 429 but stops at a quota with a reset time", async (t) => {
  const failure = (message) => ({ error: { code: -32000, message } });
  const pi = await PiWithAgy.start(t, {
    piSettings: { retry: { enabled: true, maxRetries: 3, baseDelayMs: 1 } },
    scenario: {
      prompts: [
        failure("429 Too many requests; rate limit resets in 3 seconds."),
        failure("RESOURCE_EXHAUSTED (code 429): Your quota will reset after 71h."),
      ],
    },
  });
  await pi.ask("go");
  assert.equal(pi.agy.prompts.length, 2);
  assert.equal(last(pi).stopReason, "error");
  assert.match(last(pi).errorMessage, /429.*71h.*\/agy usage/);
});

test("a request Pi repeats after a failed answer is not sent to AGY a second time", async (t) => {
  const failing = { error: { code: -32000, message: "503 try again" } };
  const pi = await PiWithAgy.start(t, {
    piSettings: { retry: { enabled: true, maxRetries: 2, baseDelayMs: 1 } },
    scenario: { prompts: [failing, failing, { updates: [says("Finally.")] }] },
  });
  assert.equal(await pi.ask("add one line"), "Finally.");
  assert.deepEqual(pi.agy.prompts, ["add one line", ANSWER_AGAIN, ANSWER_AGAIN]);
});

test("a request AGY did not store is repeated in full", async (t) => {
  const pi = await PiWithAgy.start(t, {
    piSettings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 1 } },
    scenario: { prompts: [{ error: { code: -32000, message: "503 try again" }, unstored: true }] },
  });
  await pi.ask("add one line");
  assert.deepEqual(pi.agy.prompts, ["add one line", "add one line"]);
});

test("a tool that outlasts AGY's patience goes on: its result is the next message of the same conversation", async (t) => {
  const pi = await PiWithAgy.start(t, {
    scenario: {
      prompts: [
        {
          callTools: [
            { ...script("return (await tools.bash({ command: 'sleep 0.5; echo survived' })).output;"), hangUpMs: 250 },
          ],
          hold: true,
        },
        { updates: [says("Finished with it.")] },
      ],
    },
  });
  assert.equal(await pi.ask("inspect it"), "Finished with it.");
  const [first, next] = pi.agy.requests("session/prompt");
  assert.equal(next.sessionId, first.sessionId);
  assert.equal(next.prompt.length, 1, "no history beside it");
  assert.ok(next.prompt[0].text.startsWith(ORPHANED_RESULTS));
  assert.match(next.prompt[0].text, /\[tool result: codemode\][^]*survived/);
  assert.match(pi.events.map(({ text }) => text).join(), /MCP bridge closed while Pi was running a tool/);
});

test("AGY takes over in the middle of another model's work, from its tool results", async (t) => {
  const history = [
    user("delete the old branch"),
    claude([{ type: "text", text: "On it." }, call("c1", { code: "first" })], { stopReason: "toolUse" }),
    result("c1", [{ type: "text", text: "RESULT ONE" }, DOT]),
  ];
  const pi = await PiWithAgy.start(t, { history });
  await pi.session.agent.continue();
  await pi.session.waitForIdle();
  const [{ prompt }] = pi.agy.requests("session/prompt");
  assert.match(prompt[0].resource.text, /delete the old branch[^]*tool call: codemode\(\{"code":"first"\}\)/);
  assert.deepEqual(prompt.slice(1), [
    { type: "image", data: DOT.data, mimeType: DOT.mimeType },
    { type: "text", text: `${TAKEN_OVER}\n\n[tool result: codemode]\nRESULT ONE` },
  ]);
});

test("what the user added to tool results nobody waits for goes along with them", async (t) => {
  const history = [user("audit it"), reply([call("c1")], { stopReason: "toolUse" }), result("c1", "audit complete")];
  const pi = await PiWithAgy.start(t, { history });
  await pi.ask("and be brief");
  assert.equal(
    pi.agy.requests("session/prompt")[0].prompt.at(-1).text,
    `${ORPHANED_RESULTS}\n\n[tool result: codemode]\naudit complete\n\n[User steering message]\nand be brief`,
  );
});

test("a turn the user leaves for another account is called off, and each account is billed for its own steps", async (t) => {
  const second = "antigravity-2";
  const pi = await PiWithAgy.start(t, {
    accounts: [ACCOUNT, second],
    scenario: {
      prompts: [
        {
          callTools: [
            {
              ...script("return (await tools.bash({ command: 'sleep 0.4; echo ONE' })).output;"),
              tokens: { input: 900 },
            },
          ],
          hold: true,
        },
        { updates: [says("I take over.")], tokens: { input: 300 } },
      ],
    },
  });
  const run = pi.ask("work");
  await pi.asked("bridge/tools");
  await pi.use(`${second}/gemini-4-neon`);
  await run;
  assert.equal(pi.answer, "I take over.");
  assert.deepEqual(
    pi.replies.map(({ provider, usage }) => [provider, usage.input]),
    [
      [ACCOUNT, 900],
      [second, 300],
    ],
  );
  const taken = pi.agy
    .requests()
    .filter(({ method }) => method === "session/prompt")
    .at(-1);
  assert.equal(taken.home, pi.accountHome(second));
  assert.match(taken.params.prompt.at(-1).text, /take over this task from another model[^]*ONE/);
  assert.equal(pi.agy.requests("session/cancel").length, 1);
});

test("a branch that ends with an answer has nothing to ask", async (t) => {
  const pi = await PiWithAgy.start(t, { history: [user("hi"), claude("hello")] });
  const { modelRuntime } = pi.session;
  const messages = [user("hi"), reply("hello")];
  const answer = await modelRuntime.completeSimple(pi.session.model, { messages }, { sessionId: "elsewhere" });
  assert.equal(answer.errorMessage, "No user message to send to Antigravity.");
});
