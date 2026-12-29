import assert from "node:assert/strict";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { callsOwnTool, says } from "../support/agy.mjs";
import { dialogs } from "../support/dialogs.mjs";
import { PiWithAgy } from "../support/pi.mjs";

const permission = (id, toolCallId = "call", extra = {}) => ({
  id,
  method: "session/request_permission",
  params: {
    toolCall: { toolCallId, name: "run_command", args: { CommandLine: id }, kind: "execute" },
    options: [
      { optionId: "allow", name: "Allow once", kind: "allow_once" },
      { optionId: "deny", name: "Decline", kind: "reject_once" },
    ],
    ...extra,
  },
});

const form = (id, properties = {}, extra = {}) => ({
  id,
  method: "elicitation/create",
  params: { mode: "form", message: "Choose settings", requestedSchema: { type: "object", properties }, ...extra },
});

async function run(t, requests, { steps, size, input, ...options } = {}) {
  const { custom, shown, screen } = dialogs(t, steps, size);
  const pi = await PiWithAgy.start(t, {
    answers: { custom, input },
    scenario: { version: "1.6.4", prompts: [{ requests, updates: [says("Answered.")] }] },
    ...options,
  });
  return Object.assign(pi, { shown, screen });
}

const responses = (pi) => pi.agy.requests("response");
const selected = (optionId) => ({ outcome: { outcome: "selected", optionId } });
const cancelled = { outcome: { outcome: "cancelled" } };

test("Pi advertises only form mode and an escaped form never accepts its defaults", async (t) => {
  const pi = await run(t, [form("q", { ok: { type: "boolean", default: true } })]);
  await pi.ask("ask");
  const { clientCapabilities } = pi.agy.requests("initialize")[0];
  assert.deepEqual(clientCapabilities.elicitation, { form: {} });
  assert.deepEqual(responses(pi), [{ id: "q", result: { action: "cancel" } }]);
  assert.equal(pi.shown.length, 1);
  assert.match(pi.shown[0].text, /true \(default\)/);
});

test("a question of AGY's shows the words of its options, before and after the choice, and sends their numbers", async (t) => {
  const oneOf = ["green", "blue"].map((title, index) => ({ const: String(index + 1), title }));
  const description = "Optional free-form answer to: Which color do you like?";
  const question = form("ask", {
    q1: { type: "string", title: "Which color do you like?", oneOf },
    q1_other: { type: "string", title: "Other", description },
  });
  const pi = await run(t, [question], { steps: [["enter"], ["down", "enter"], ["r"], ["end", "s"]] });
  await pi.ask("ask");
  assert.deepEqual(responses(pi), [{ id: "ask", result: { action: "accept", content: { q1: "2" } } }]);
  const [list, choices, , review] = pi.shown.map(({ text }) => text);
  assert.match(list, /Which color do you like\?: Not set/);
  assert.match(choices, /\[ \] green\n[^]*\[ \] blue\n/);
  assert.match(review, /Which color do you like\?: blue\n/);
});

test("without a TUI Pi does not offer forms or send default answers", async (t) => {
  const pi = await run(t, [form("q", { ok: { type: "boolean", default: true } })], { mode: "print" });
  await pi.ask("ask");
  assert.equal(pi.agy.requests("initialize")[0].clientCapabilities.elicitation, undefined);
  assert.equal(responses(pi)[0].error?.code, -32602);
  assert.equal(pi.shown.length, 0);
});

test("a stale session, ambiguous options and bad or unadvertised forms cannot ask or grant permission", async (t) => {
  const pi = await run(t, [
    permission("stale", "call", { sessionId: "foreign" }),
    permission("missing", "call", { sessionId: null }),
    permission("ambiguous", "call", {
      options: permission("p").params.options.map((o) => ({ ...o, optionId: "a" })),
    }),
    form("stale-form", {}, { sessionId: "foreign" }),
    form("invalid-id", {}, { toolCallId: 22 }),
    form("url", {}, { mode: "url", url: "https://example.com" }),
    form("request", {}, { requestId: 1 }),
    form("nested", { a: { type: "object" } }),
    form("missing-mode", {}, { mode: undefined }),
  ]);
  await pi.ask("ask");
  assert.equal(pi.shown.length, 0);
  assert.deepEqual(
    responses(pi)
      .slice(0, 3)
      .map(({ result }) => result),
    [cancelled, cancelled, cancelled],
  );
  assert.deepEqual(responses(pi)[3].result, { action: "cancel" });
  assert.deepEqual(
    responses(pi)
      .slice(4)
      .map(({ error }) => error?.code),
    Array(5).fill(-32602),
  );
});

test("a repeated frame asks once; separate requests for the same tool queue in order", async (t) => {
  const pi = await run(t, [[{ ...permission("first"), repeat: true }, permission("second"), form("third")]], {
    steps: [["2"], ["2"], ["d"]],
  });
  await pi.ask("ask");
  assert.deepEqual(
    pi.shown.map(({ kind }) => kind),
    ["permission", "permission", "question"],
  );
  assert.deepEqual(responses(pi), [
    { id: "first", result: selected("deny") },
    { id: "second", result: selected("deny") },
    { id: "third", result: { action: "decline" } },
  ]);
});

test("a permission followed by an ask_question form cannot ask again through the chat fallback", async (t) => {
  const toolCallId = "worker:ask";
  const questions = [{ question: "Legacy question", options: ["legacy answer"] }];
  const request = permission("approve", toolCallId);
  request.params.toolCall.name = "ask_question";
  const pi = await run(t, [], {
    steps: [["1"], ["r"], ["s"]],
    scenario: {
      version: "1.6.4",
      prompts: [
        {
          swarm: { reader: { conversation_id: "worker", phase: "RUNNING" } },
          first: [callsOwnTool(toolCallId, "pending", { name: "ask_question", rawInput: { questions } })],
          requests: [
            request,
            form("ask", { q1: { type: "string", enum: ["Mac", "Linux"], default: "Linux" } }, { toolCallId }),
          ],
          updates: [says("Answered.")],
        },
      ],
    },
  });
  await pi.ask("ask");
  assert.deepEqual(responses(pi), [
    { id: "approve", result: selected("allow") },
    { id: "ask", result: { action: "accept", content: { q1: "Linux" } } },
  ]);
  const { sessionId } = pi.agy.requests("session/prompt")[0];
  assert.equal(pi.shown.length, 3);
  for (const { text } of pi.shown) {
    assert.match(text, /reader/);
    assert.ok(text.includes(sessionId), text);
    assert.doesNotMatch(text, /Legacy question/);
  }
  assert.equal(pi.agy.prompts.length, 1);
});

test("review and change typed fields, titled choices, defaults and AGY write-ins before sending", async (t) => {
  const properties = {
    q1: {
      type: "string",
      oneOf: [
        { const: "blue", title: "海" },
        { const: "red", title: "海" },
      ],
    },
    q1_other: { type: "string", title: "Other", description: "Optional free-form answer" },
    q2: {
      type: "array",
      items: {
        anyOf: [
          { const: "one", title: "A" },
          { const: "two", title: "B" },
        ],
      },
      default: ["one"],
      minItems: 1,
    },
    count: { type: "integer", minimum: 1, maximum: 3 },
    rate: { type: "number", default: 0.5 },
    enabled: { type: "boolean", default: false },
    optional: { type: "boolean" },
  };
  const request = form("q", properties);
  request.params.requestedSchema.required = ["q1", "count", "enabled"];
  const item = (index) => [String(index + 1)];
  const steps = [
    item(0),
    item(1),
    item(1),
    item(2),
    item(1),
    item(2),
    item(3),
    item(5),
    item(0),
    ["r"],
    ["e"],
    item(0),
    item(0),
    ["r"],
    ["s"],
  ];
  const typed = ["自由回答", "1.5", "4", "2"];
  const pi = await run(t, [request], { steps, input: () => typed.shift() });
  await pi.ask("ask");
  assert.deepEqual(responses(pi), [
    {
      id: "q",
      result: {
        action: "accept",
        content: {
          q1: "blue",
          q1_other: "自由回答",
          q2: ["one", "two"],
          count: 2,
          rate: 0.5,
          enabled: true,
        },
      },
    },
  ]);
  assert.doesNotMatch(pi.shown[0].text, /Review|Submit/);
  assert.match(pi.shown[6].text, /›.*q2:/, "the field stays selected after a change");
  const reviewed = pi.shown.at(-1).text;
  for (const shown of ['海 ("blue")', "自由回答", "A, B", "true", "0.5 (default)"])
    assert.ok(reviewed.includes(shown), reviewed);
  assert.match(pi.ui.text, /whole number/);
  assert.match(pi.ui.text, /At most 3/);
  assert.equal(pi.shown.length, steps.length);
});

test("an AGY cancellation retires one request, not the other requests for its tool", async (t) => {
  let pi;
  // The cancellation comes a moment after the requests, while the user still reads the first.
  const first = async (screen) => {
    await until(() => responses(pi).length, "the end of the cancelled request");
    screen.press("2");
  };
  const requests = [
    permission("first"),
    { ...form("cancel", {}, { toolCallId: "call" }), cancel: true },
    permission("last"),
  ];
  pi = await run(t, [requests], { steps: [first, ["2"]] });
  await pi.ask("ask");
  const byId = Object.fromEntries(responses(pi).map(({ id, result }) => [id, result]));
  assert.deepEqual(byId, { first: selected("deny"), cancel: { action: "cancel" }, last: selected("deny") });
  assert.equal(pi.shown.length, 2);
});

test("the end of a prompt closes a dialog even if AGY did not explicitly cancel it", async (t) => {
  const pi = await run(t, [], {
    steps: [null],
    scenario: { prompts: [{ requests: [[permission("late"), form("next")]], finishPending: "end_turn" }] },
  });
  await pi.ask("ask");
  await pi.asked("response", 2);
  assert.deepEqual(Object.fromEntries(responses(pi).map(({ id, result }) => [id, result])), {
    late: cancelled,
    next: { action: "cancel" },
  });
  assert.ok(pi.shown.every(({ closed }) => closed));
});

test("a worker's request outlives its coordinator's turn, and the user's answer reaches the worker", async (t) => {
  const turn = Promise.withResolvers();
  const answer = async (screen) => {
    await turn.promise;
    screen.press("1");
  };
  const swarm = { reader: { conversation_id: "worker", phase: "RUNNING" } };
  const requests = [[permission("worker's", "worker:call"), permission("own")]];
  const pi = await run(t, [], {
    steps: [answer],
    scenario: { version: "1.6.4", prompts: [{ swarm, requests, finishPending: "end_turn" }] },
  });
  await pi.ask("ask");
  await pi.asked("response");
  assert.deepEqual(responses(pi), [{ id: "own", result: cancelled }]);
  assert.match(pi.screen.text, /Worker: reader/);
  turn.resolve();
  await pi.asked("response", 2);
  assert.deepEqual(responses(pi)[1], { id: "worker's", result: selected("allow") });
});

test("a dead ACP process leaves no active or queued dialogs on Pi's screen", async (t) => {
  const pi = await run(t, [[form("open"), permission("queued")]], { steps: [null] });
  const asking = pi.ask("ask");
  await until(() => pi.screen.text.includes("Choose settings"), "the form");
  const { pid } = pi.agy.requests().find(({ method }) => method === "session/prompt");
  process.kill(pid, "SIGTERM");
  await asking;
  await pi.agy.ended(pid);
  assert.equal(pi.shown.length, 1);
  assert.equal(pi.shown[0].closed, true);
  assert.doesNotMatch(pi.screen.text, /Choose settings|AGY permission/);
  assert.deepEqual(responses(pi), []);
});

test("a long form choice can be read to its end at 32 columns, before it is made and before it is sent", async (t) => {
  const common = "长选项".repeat(60);
  const q1 = {
    type: "string",
    oneOf: [
      { const: "left", title: common + "甲" },
      { const: "right", title: common + "乙" },
    ],
  };
  const steps = [
    ["1"],
    (screen) => {
      screen.press("2");
      assert.match(screen.text, /read on/);
      screen.press("end");
      assert.match(screen.text, /乙/);
      screen.press("enter");
    },
    ["r"],
    (screen) => {
      screen.press("end");
      assert.match(screen.text, /乙/);
      screen.press("s");
    },
  ];
  const pi = await run(t, [form("choice", { q1 })], { steps, size: { columns: 32, rows: 10 } });
  await pi.ask("ask");
  assert.deepEqual(responses(pi), [{ id: "choice", result: { action: "accept", content: { q1: "right" } } }]);
});

test("a stop dismisses the open and waiting requests, a worker's too, before a late approval", async (t) => {
  const requests = [permission("running", "worker:call"), permission("queued"), form("also-queued")];
  const pi = await run(t, [requests], { steps: [null] });
  const asking = pi.ask("ask");
  await until(() => pi.screen.text.includes("AGY permission"), "an open dialog");
  await pi.session.abort();
  await asking;
  await pi.asked("response", 3);
  assert.equal(pi.shown.length, 1);
  assert.equal(pi.shown[0].closed, true);
  assert.doesNotMatch(pi.screen.text, /AGY permission/);
  assert.deepEqual(Object.fromEntries(responses(pi).map(({ id, result }) => [id, result])), {
    running: cancelled,
    queued: cancelled,
    "also-queued": { action: "cancel" },
  });
});
