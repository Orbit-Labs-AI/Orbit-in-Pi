import assert from "node:assert/strict";
import test from "node:test";
import { ErrorTail, JsonRpcResponseError, JsonRpcSession, JsonRpcTimeoutError } from "../../src/acp/jsonrpc.ts";

/** A session whose other side is the test. */
function session(options = {}) {
  const [sent, notified, overflows] = [[], [], []];
  const rpc = new JsonRpcSession({
    send: (frame) => void sent.push(JSON.parse(frame)),
    onRequest: async (method, params) => ({ method, params }),
    onNotification: (method, params) => void notified.push([method, params]),
    onOverflow: (detail) => void overflows.push(detail),
    ...options,
  });
  const receive = (message, end = "\n") => rpc.feed(`${JSON.stringify({ jsonrpc: "2.0", ...message })}${end}`);
  return { rpc, sent, notified, overflows, receive };
}

test("an answer reaches its request, however the output is cut and whatever stands around it", async () => {
  const { rpc, sent } = session();
  const [first, second] = [rpc.request("a", { x: 1 }), rpc.request("b")];
  assert.deepEqual(
    sent.map(({ id, method, params }) => [id, method, params]),
    [
      [1, "a", { x: 1 }],
      [2, "b", {}],
    ],
  );
  rpc.feed(
    'DevTools listening on ws://127.0.0.1\nCreated TensorFlow Lite XNNPACK delegate for CPU.{"jsonrpc":"2.0","id":2,"res',
  );
  rpc.feed('ult":{"ok":2}}\n\n[1]\n"text"\nnull\n{"jsonrpc":"2.0","id":1,"result":{"ok":1}}\n');
  assert.deepEqual(await Promise.all([first, second]), [{ ok: 1 }, { ok: 2 }]);
});

test("an error keeps its code, and AGY's own words when it has some", async () => {
  const { rpc, receive } = session();
  const request = rpc.request("a");
  receive({ id: 1, error: { code: -32601, message: "Internal", data: { message: "no such method" } } });
  await assert.rejects(request, (error) => {
    assert.ok(error instanceof JsonRpcResponseError);
    assert.deepEqual([error.code, error.message, error.detail], [-32601, "Internal", "no such method"]);
    return true;
  });
});

test("a request of the other side gets an answer, also when it fails, without secrets", async () => {
  const { sent, receive } = session({
    onRequest: async (method) => {
      if (method === "bad") throw new Error("Bearer abcdefgh12345678 refused");
      return { ok: true };
    },
  });
  receive({ id: "x", method: "good" });
  receive({ id: "y", method: "bad" });
  await new Promise(setImmediate);
  assert.deepEqual(
    sent.map(({ id, result, error }) => [id, result ?? error]),
    [
      ["x", { ok: true }],
      ["y", { code: -32000, message: "Bearer [REDACTED] refused" }],
    ],
  );
});

test("incoming request IDs are distinct, reusable after completion, and cancelled on process death", async () => {
  const active = [];
  const { sent, receive, rpc } = session({
    onRequest: async (_method, _params, signal) => {
      active.push(signal);
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      return { action: "cancel" };
    },
  });
  for (const id of ["1", 1, 1]) receive({ id, method: "elicitation/create" });
  assert.equal(active.length, 2);
  receive({ method: "$/cancel_request", params: { requestId: 1 } });
  await new Promise(setImmediate);
  assert.deepEqual(
    active.map(({ aborted }) => aborted),
    [false, true],
  );
  assert.deepEqual(
    sent.map(({ id }) => id),
    [1],
  );
  receive({ id: 1, method: "elicitation/create" });
  rpc.end("process exited");
  await new Promise(setImmediate);
  assert.deepEqual(
    active.map(({ aborted }) => aborted),
    [true, true, true],
  );
  assert.equal(sent.length, 1, "nothing else goes to a dead process");
});

test("an error over one notification costs none of the others", () => {
  const seen = [];
  const { receive } = session({
    onNotification: (method) => {
      seen.push(method);
      if (method === "first") throw new Error("handler");
    },
  });
  receive({ method: "first" });
  receive({ method: "second" });
  assert.deepEqual(seen, ["first", "second"]);
});

test("a request gives up in time, and hears of an answer that comes later", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { rpc, receive } = session();
  let late = 0;
  const request = rpc.request("session/load", {}, { timeoutMs: 1000, onLateAnswer: () => late++ });
  t.mock.timers.tick(1000);
  await assert.rejects(request, JsonRpcTimeoutError);
  receive({ id: 1, result: {} });
  receive({ id: 1, result: {} });
  assert.equal(late, 1);
});

test("the limit holds for each line in bytes, and one beyond it ends the session with all that waits", async () => {
  const { rpc, notified, overflows, receive } = session({ maxFrameBytes: 200 });
  const text = "汉".repeat(40);
  rpc.feed(
    Array.from({ length: 6 }, () => `${JSON.stringify({ jsonrpc: "2.0", method: "m", params: { text } })}\n`).join(""),
  );
  assert.equal(notified.length, 6, "many short lines in one piece are fine");
  const waiting = rpc.request("a");
  receive({ method: "m", params: { text: "汉".repeat(80) } }, "");
  await assert.rejects(waiting, /stdout frame overflow/);
  assert.match(overflows[0], /cap 200/);
  await assert.rejects(rpc.request("b"), /connection aborted/);
});

test("the end of a process fails what waits, with its last words and without its secrets", async () => {
  const { rpc } = session();
  const request = rpc.request("a");
  rpc.end("ACP connection exited: code 1");
  await assert.rejects(request, /code 1 \(request: a\)/);
  const errors = new ErrorTail();
  errors.push("x".repeat(20_000));
  errors.push("token ya29.a0AbCdEfGhIjKlMnOp expired\n");
  assert.equal(errors.last(60).length <= 60, true);
  assert.match(errors.last(60), /REDACTED_TOKEN\] expired$/);
});
