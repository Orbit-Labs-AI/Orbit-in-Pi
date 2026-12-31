import assert from "node:assert/strict";
import test from "node:test";
import { answerRequest, ClientRequests } from "../../src/acp/client-requests.ts";
import { ActiveTurn } from "../../src/acp/turn.ts";
import { inDialog } from "../../src/dialogs/queue.ts";

const forms = { mode: "form", message: "settings", requestedSchema: { type: "object" } };
const permission = {
  toolCall: { toolCallId: "c" },
  options: [{ optionId: "once", kind: "allow_once", name: "Allow once" }],
};

function board(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const sessions = new Map();
  const ui = {};
  const active = [];
  const show = (_request, { source, signal }) =>
    inDialog({ ui }, signal, ({ signal: live }) => new Promise((resolve) => active.push({ resolve, source, live })));
  const accountId = "antigravity-1";
  const listener = {
    workerName: ({ id }, worker) => (worker === `${id}-child` ? "reader" : undefined),
    owns: () => true,
    permission: show,
    elicit: show,
  };
  const open = (id) => {
    const requests = new ClientRequests(listener, { id, accountId, profile: "orchestration" }, { mode: "default" });
    const check = t.mock.fn();
    const turn = new ActiveTurn(
      "orchestration",
      {
        id,
        sessionId: id,
        promptBlocks: [],
        timeoutMin: 0,
        inactivityMin: 5,
        steerMode: "concurrent",
      },
      { prompt: () => new Promise(() => {}), cancel: () => requests.cancel(), check },
    );
    t.after(() => turn.forceFail("finished test"));
    sessions.set(id, { open: true, replaying: false, requests, turn });
    return { requests, turn, check };
  };
  const ask = (sessionId, method = "elicitation/create") =>
    answerRequest(
      sessions,
      true,
      method,
      { sessionId, ...(method === "elicitation/create" ? forms : permission) },
      new AbortController().signal,
    );
  const minutes = (n) => t.mock.timers.tick(n * 60_000);
  return { sessions, open, ask, active, minutes };
}

test("time waiting in another worker's dialog does not time out a turn; ordinary silence still does", async (t) => {
  const { open, ask, active, minutes } = board(t);
  const first = open("one");
  const second = open("two");
  const a = ask("one-child");
  const b = ask("two", "session/request_permission");
  const c = ask("two-child");
  await new Promise(setImmediate);
  assert.equal(active.length, 1);
  assert.match(active[0].source, /reader \(one-child\)/);
  minutes(30);
  assert.equal(first.turn.settled, false);
  assert.equal(first.check.mock.callCount(), 0);
  assert.equal(second.turn.settled, false);
  active[0].resolve({ action: "decline" });
  assert.deepEqual(await a, { action: "decline" });
  await new Promise(setImmediate);
  active[1].resolve("once");
  assert.deepEqual(await b, { outcome: { outcome: "selected", optionId: "once" } });
  await new Promise(setImmediate);
  minutes(30);
  assert.equal(first.check.mock.callCount(), 1);
  assert.equal(first.turn.settled, true);
  assert.equal((await first.turn.outcome).stopReason, "inactivity_timeout");
  assert.equal(second.check.mock.callCount(), 0);
  assert.equal(second.turn.settled, false);
  active[2].resolve({ action: "cancel" });
  await c;
  minutes(5);
  assert.equal(second.check.mock.callCount(), 1);
  assert.equal(second.turn.settled, true);
  assert.equal((await second.turn.outcome).stopReason, "inactivity_timeout");
});

test("closing a different session withdraws its queued requests, without waiting for the screen", async (t) => {
  const { open, ask, active } = board(t);
  const current = open("main");
  const background = open("other");
  const front = ask("main");
  const waiting = ask("other-child");
  const behind = ask("other", "session/request_permission");
  await new Promise(setImmediate);
  background.requests.cancel();
  assert.deepEqual(await waiting, { action: "cancel" });
  assert.deepEqual(await behind, { outcome: { outcome: "cancelled" } });
  assert.equal(active[0].live.aborted, false);
  current.requests.cancel();
  assert.equal(active[0].live.aborted, true);
  assert.deepEqual(await front, { action: "cancel" });
  active[0].resolve({ action: "accept", content: {} });
  await new Promise(setImmediate);
  assert.equal(active.length, 1);
});

test("a pending question assembled from two updates is retired only by its own form", async (t) => {
  const { open } = board(t);
  const { requests } = open("one");
  requests.track({ type: "tool_call", toolCallId: "q", name: "ask_question", args: {}, status: "pending" });
  const update = {
    type: "tool_call_update",
    toolCallId: "q",
    status: "pending",
    args: { questions: [{ question: "Pick an OS", options: ["Linux"] }] },
  };
  requests.track(update);
  assert.equal(update.askQuestions[0].question, "Pick an OS");
  requests.handled("one-child", "q");
  assert.equal(update.askQuestions[0].handled, undefined);
  requests.handled("one", "q");
  assert.equal(update.askQuestions[0].handled, true);
});

test("an unrelated foreground abort does not decide a background worker's request", async () => {
  const front = new AbortController();
  const worker = new AbortController();
  const answer = inDialog({ ui: {}, signal: front.signal }, worker.signal, ({ signal }) => {
    front.abort();
    return signal.aborted ? "cancelled" : "still open";
  });
  assert.equal(await answer, "still open");
});

test("an unknown session, a replay or a closed session never borrows another turn", async (t) => {
  const { sessions, open, ask, active } = board(t);
  open("a");
  open("b");
  sessions.get("a").replaying = true;
  sessions.get("b").open = false;
  for (const id of ["unknown", "a", "a-child", "b", "b-child"]) assert.deepEqual(await ask(id), { action: "cancel" });
  assert.deepEqual(active, []);
});

test("background worker permissions still reach the gate when autoApprovesPermissions is on, while forms cancel", async () => {
  const seen = [];
  const listener = {
    workerName: ({ id }, worker) => (worker === `${id}-child` ? "worker" : undefined),
    owns: () => false,
    autoApprovesPermissions: true,
    permission: async (_req, ctx) => {
      seen.push(ctx.source);
      return "once";
    },
    elicit: async () => ({ action: "accept", content: {} }),
  };
  const requests = new ClientRequests(
    listener,
    { id: "bg", accountId: "antigravity-1", profile: "orchestration" },
    { mode: "always-proceed" },
  );
  const sessions = new Map([["bg", { open: true, replaying: false, requests, turn: undefined }]]);
  const perm = await answerRequest(
    sessions,
    true,
    "session/request_permission",
    { sessionId: "bg-child", ...permission },
    new AbortController().signal,
  );
  assert.deepEqual(perm, { outcome: { outcome: "selected", optionId: "once" } });
  assert.equal(seen.length, 1);
  assert.match(seen[0], /worker \(bg-child\)/);
  const form = await answerRequest(
    sessions,
    true,
    "elicitation/create",
    { sessionId: "bg-child", ...forms },
    new AbortController().signal,
  );
  assert.deepEqual(form, { action: "cancel" });
  const planRequests = new ClientRequests(
    listener,
    { id: "bg-plan", accountId: "antigravity-1", profile: "orchestration" },
    { mode: "plan" },
  );
  const planSessions = new Map([
    ["bg-plan", { open: true, replaying: false, requests: planRequests, turn: undefined }],
  ]);
  const planPerm = await answerRequest(
    planSessions,
    true,
    "session/request_permission",
    { sessionId: "bg-plan-child", ...permission },
    new AbortController().signal,
  );
  assert.deepEqual(planPerm, { outcome: { outcome: "cancelled" } });
  assert.equal(seen.length, 1);
});
