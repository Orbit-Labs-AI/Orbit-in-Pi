import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createConnection } from "node:net";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { DashboardServer } from "../../src/dashboard/server.ts";
import { createNdjsonParser, encodeFrame } from "../../src/protocol/messages.ts";
import { openEngine } from "../support/engine.mjs";

const MIB = 1024 * 1024;

/** A source that says what the test tells it. */
const stub = (fields = {}) => {
  const listeners = new Set();
  return {
    getSnapshot: () => ({ version: 1, turns: [], trajectory: { points: [], events: [] } }),
    subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    answer: () => null,
    emit: (delta) => listeners.forEach((listener) => listener(delta)),
    listeners,
    ...fields,
  };
};

async function serve(t, source) {
  const events = { abandoned: 0 };
  const server = await DashboardServer.start(source, () => void events.abandoned++);
  t.after(() => server.close());
  /** A dashboard: what it was sent, and what it asks. */
  const connect = async () => {
    const socket = createConnection(server.folder.socket);
    t.after(() => socket.destroy());
    const messages = [];
    socket.on(
      "data",
      createNdjsonParser((message) => messages.push(message), 64 * MIB),
    );
    socket.on("error", () => undefined);
    let closed = false;
    socket.on("close", () => {
      closed = true;
    });
    await once(socket, "connect");
    let id = 0;
    const deltas = (type) => messages.flatMap(({ delta }) => (delta?.type === type ? [delta] : []));
    return {
      socket,
      messages,
      deltas,
      get closed() {
        return closed;
      },
      send: (message) => socket.write(encodeFrame(message)),
      async ask(question) {
        const own = ++id;
        socket.write(encodeFrame({ type: "ask", id: own, question }));
        const answered = () => messages.find((message) => message.type === "answer" && message.id === own);
        return (await until(answered, "the answer")).answer;
      },
    };
  };
  return { server, events, connect };
}

test("a dashboard in another process gets the snapshot, every change, and the answers to its questions", async (t) => {
  const s = openEngine(t);
  const id = s.reply("An answer.", { input: 10, output: 5 });
  const { connect } = await serve(t, s.feed);
  const dashboard = await connect();
  dashboard.send({ type: "refresh" });
  const [{ snapshot }] = await until(() => dashboard.deltas("snapshot").length && dashboard.deltas("snapshot"));
  assert.deepEqual([snapshot.turns.length, snapshot.turns[0].preview], [1, "An answer."]);
  s.engine.recordHttpError(429);
  const failed = () => dashboard.deltas("patch").find(({ telemetry }) => telemetry?.httpErrors.length);
  assert.deepEqual((await until(failed, "the error")).telemetry.httpErrors, [{ status: 429, count: 1 }]);
  s.feed.ticked();
  await until(() => dashboard.deltas("live_tick").length, "the live figures");
  for (const question of [
    { kind: "turn", entryId: id },
    { kind: "context", blockId: "msg:0:text" },
    { kind: "codemode", callId: "none" },
    { kind: "agent", agentKey: "main" },
    { kind: "page", list: "turns", start: 0, limit: 5 },
  ]) {
    const answer = await dashboard.ask(question);
    assert.deepEqual(answer, JSON.parse(JSON.stringify(s.feed.answer(question))), question.kind);
    assert.equal(answer === null, ["codemode", "agent"].includes(question.kind), question.kind);
  }
});

test("every question is answered: with nothing when it is broken, fails, or its answer is too long to be read", async (t) => {
  const asked = [];
  const source = stub({
    answer(question) {
      asked.push(question);
      if (question.entryId === "stale") throw new Error("This extension ctx is stale");
      return { content: "x".repeat(question.entryId === "huge" ? 17 * MIB : 1) };
    },
  });
  const { connect } = await serve(t, source);
  const dashboard = await connect();
  for (const broken of [
    { kind: "turn", entryId: 5 },
    { kind: "turn", entryId: "x".repeat(16 * 1024 + 1) },
    { kind: "turn", entryId: "e", more: 1 },
    { kind: "page", list: "secrets", start: 0, limit: 5 },
    { kind: "page", list: "turns", start: -1, limit: 5 },
    { kind: "constructor" },
    null,
  ])
    assert.equal(await dashboard.ask(broken), null, JSON.stringify(broken));
  assert.equal(asked.length, 0);
  assert.equal(await dashboard.ask({ kind: "turn", entryId: "stale" }), null);
  assert.equal(await dashboard.ask({ kind: "turn", entryId: "huge" }), null);
  dashboard.socket.write('not json\n{"type":"unknown"}\n{"type":"ask","id":"one"}\n');
  assert.deepEqual(await dashboard.ask({ kind: "turn", entryId: "e" }), { content: "x" }, "the connection goes on");
});

test("whatever name the engine gave something, a dashboard can ask for it", async (t) => {
  const s = openEngine(t);
  s.reply([{ type: "toolCall", id: "t".repeat(512), name: "subagent", arguments: {} }], { input: 1 });
  const usage = { input: 5, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.1 };
  s.result("t".repeat(512), "subagent", { details: { mode: "single", results: [{ agent: "a", exitCode: 0, usage }] } });
  const { agentKey } = s.view.agents.nodes.at(-1);
  assert.ok(agentKey.length > 512);
  const { connect } = await serve(t, s.feed);
  const answer = await (await connect()).ask({ kind: "agent", agentKey });
  assert.deepEqual(answer, { requests: [] });
});

test("a dashboard that reads nothing does not keep its connection when Pi closes it", async (t) => {
  let answered = 0;
  const { connect, server } = await serve(
    t,
    stub({ answer: () => ({ content: "y".repeat(2 * MIB), of: ++answered }) }),
  );
  const dashboard = await connect();
  dashboard.socket.pause();
  dashboard.send({ type: "ask", id: 1, question: { kind: "agent", agentKey: "a" } });
  await until(() => answered, "the answer nobody reads");
  server.close();
  await until(() => !server.connected, "its end", 1000);
});

test("a dashboard that reads slowly misses changes and gets the whole snapshot once it caught up", async (t) => {
  let version = 1;
  const source = stub({ getSnapshot: () => ({ version, turns: [], trajectory: { points: [], events: [] } }) });
  const { connect } = await serve(t, source);
  const dashboard = await connect();
  await dashboard.ask({ kind: "agent", agentKey: "a" });
  dashboard.socket.pause();
  for (; version <= 40; version++) source.emit({ type: "patch", version, session: "x".repeat(50_000) });
  dashboard.socket.resume();
  const [{ snapshot }] = await until(() => dashboard.deltas("snapshot").length && dashboard.deltas("snapshot"));
  assert.equal(snapshot.version, version);
  const patches = dashboard.deltas("patch").map((patch) => patch.version);
  assert.ok(patches.length < 40, `${patches.length} of 40 changes`);
  assert.deepEqual(
    patches,
    patches.map((_, at) => at + 1),
    "the first ones, in order",
  );
  source.emit({ type: "patch", version: ++version });
  await until(() => dashboard.deltas("patch").at(-1).version === version, "changes again");
});

test("one that asks on without reading is cut off before it fills Pi's memory", async (t) => {
  const { connect, server } = await serve(t, stub({ answer: () => ({ content: "y".repeat(10 * MIB) }) }));
  const dashboard = await connect();
  dashboard.socket.pause();
  for (let id = 1; id <= 6; id++) dashboard.send({ type: "ask", id, question: { kind: "agent", agentKey: "a" } });
  await until(() => server.served && !server.connected, "the end of the connection");
});

test("a few dashboards can connect, Pi hears when the last one left, and nothing stays behind", async (t) => {
  const source = stub();
  const { connect, server, events } = await serve(t, source);
  assert.deepEqual([server.served, server.connected], [false, false]);
  const dashboards = [];
  for (let n = 0; n < 6; n++) dashboards.push(await connect());
  await until(() => dashboards.filter(({ closed }) => closed).length === 2, "two were refused");
  const [first, ...others] = dashboards.filter(({ closed }) => !closed);
  for (const { socket } of others) socket.destroy();
  await until(() => others.every(({ closed }) => closed), "three left");
  assert.deepEqual([events.abandoned, server.connected], [0, true]);
  first.socket.destroy();
  await until(() => events.abandoned === 1, "the last one left");

  const last = await connect();
  server.close();
  await until(() => last.closed, "Pi closed it");
  assert.deepEqual([events.abandoned, source.listeners.size, existsSync(server.folder.path)], [1, 0, false]);
});

test("a new count sends no texts, and a nested call sends only its own script", (t) => {
  const s = openEngine(t);
  for (let i = 0; i < 1000; i++) s.user("turn " + i);
  const { deltas, both } = s.dashboard();
  assert.ok(JSON.stringify(s.view.contents).length > 100000);
  s.engine.observeContext(24000);
  const [shown, actual] = both();
  assert.deepEqual(shown, actual);
  assert.equal(deltas.length, 1);
  assert.equal(deltas[0].context.usedTokens, 24000);
  const bytes = Buffer.byteLength(JSON.stringify(deltas[0]));
  assert.ok(bytes < 1024, bytes + " bytes for a count");
  const script = (toolCallId) =>
    s.engine.toolStarted({ toolCallId, toolName: "codemode", args: { code: "await tools.read()" } });
  script("done");
  s.engine.toolEnded({ toolCallId: "done", result: {}, isError: false });
  script("running");
  script("other");
  s.feed.getSnapshot();
  s.engine.toolStarted({ toolName: "read", parentToolCallId: "running", toolCallId: "nested" });
  s.feed.getSnapshot();
  const patch = deltas.at(-1);
  assert.equal(patch.codemode, undefined);
  assert.deepEqual(
    patch.codemodeLive.executions.map(({ callId }) => callId),
    ["running"],
  );
  assert.equal(patch.codemodeLive.executions[0].spans[0].name, "read");
});
