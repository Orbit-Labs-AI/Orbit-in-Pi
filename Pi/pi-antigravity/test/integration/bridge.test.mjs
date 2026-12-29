import assert from "node:assert/strict";
import { readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { McpBridge } from "../../src/bridge/bridge.ts";
import { selectBridgeTools } from "../../src/bridge/tools.ts";
import { CODEMODE, image, tool } from "../support/transcript.mjs";

const TOOLS = [tool("read"), CODEMODE, tool("bash")];
const said = (text) => ({ content: [{ type: "text", text }], isError: false });
const textOf = ({ result }) => result.content.map((block) => block.text ?? "").join("\n");
const at = (conversation, root) => ({
  "antigravity.google/conversation_id": conversation,
  ...(root ? { "antigravity.google/root_conversation_id": root } : {}),
});

/** A turn that only counts what happens to it. */
function turnIn(sessionId) {
  const turn = { sessionId, calls: [], unparked: 0, cancelled: 0 };
  return Object.assign(turn, {
    pushBridgeCall: (call) => void turn.calls.push(call),
    noteUnparked: () => void turn.unparked++,
    cancel: async () => void turn.cancelled++,
  });
}

/** The bridge with a client that talks to it as AGY does. */
async function open(t, options = {}) {
  const savedTextsDir = tempDir(t);
  const bridge = new McpBridge({ savedTextsDir, ...options });
  t.after(() => bridge.close());
  const { url, token } = await bridge.start();
  const post = (body, { headers = {}, ...init } = {}) =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-bridge-token": token, ...headers },
      body: typeof body === "string" ? body : JSON.stringify({ jsonrpc: "2.0", ...body }),
      ...init,
    });
  let id = 0;
  const ask = async (method, params, init) => (await post({ id: ++id, method, params }, init)).json();
  const call = (name, args = {}, _meta = {}, init = undefined) =>
    ask("tools/call", { name, arguments: args, _meta }, init);
  /** A session with a turn that runs in a conversation of AGY's. */
  const session = (piSessionId, conversation, codemodeOnly = true, modelOnly = undefined) => {
    const turn = turnIn(conversation);
    bridge.setSessionTools(piSessionId, selectBridgeTools(TOOLS, codemodeOnly, modelOnly));
    bridge.bindTurn(piSessionId, turn);
    return turn;
  };
  const parked = (turn, count = 1) =>
    until(() => turn.calls.length >= count && turn.calls[count - 1], "the call to park");
  return { bridge, url, token, post, ask, call, session, parked, savedTextsDir };
}

test("only a client on this machine that has the token is served", async (t) => {
  const { url, token, post, ask } = await open(t);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  assert.ok(token.length >= 32);
  const ping = { id: 1, method: "ping" };
  assert.equal((await fetch(url, { method: "POST", body: JSON.stringify(ping) })).status, 403);
  assert.equal((await post(ping, { headers: { "x-bridge-token": "deadbeef" } })).status, 403);
  assert.equal((await fetch(url.replace("/mcp", "/other"), { method: "POST" })).status, 404);
  assert.equal((await fetch(url, { headers: { "x-bridge-token": token } })).status, 405);
  assert.equal((await fetch(url, { method: "DELETE", headers: { "x-bridge-token": token } })).status, 200);
  assert.deepEqual(await ask("ping"), { jsonrpc: "2.0", id: 1, result: {} });
});

test("the handshake answers in the version the client speaks, and malformed requests get the protocol's errors", async (t) => {
  const { post, ask } = await open(t);
  const { result } = await ask("initialize", { protocolVersion: "2025-06-18" });
  assert.equal(result.protocolVersion, "2025-06-18");
  assert.equal(result.serverInfo.name, "pi-antigravity");
  assert.equal((await post({ method: "notifications/initialized" })).status, 202);
  const errors = [
    ["{ broken", 400, -32700],
    ["[]", 400, -32600],
    ["x".repeat(2 * 1024 * 1024 + 1), 413, -32700],
  ];
  for (const [body, status, code] of errors) {
    const response = await post(body);
    assert.deepEqual([response.status, (await response.json()).error.code], [status, code]);
  }
  assert.equal((await ask("resources/list")).error.code, -32601);
});

test("AGY sees codemode alone, with the description Pi prepared, and is sent there for every other tool", async (t) => {
  const { ask, call, session } = await open(t);
  const turn = session("pi-1", "agy-1");
  const { tools } = (await ask("tools/list")).result;
  assert.deepEqual(tools, [
    {
      name: "codemode",
      description: CODEMODE.description,
      inputSchema: CODEMODE.parameters,
      _meta: { "antigravity/alwaysLoad": true },
    },
  ]);
  const refused = await call("read", { path: "a" }, at("agy-1"));
  assert.equal(refused.result.isError, true);
  assert.match(textOf(refused), /strict codemode-only mode.*tools\.read\(\.\.\.\)/);
  assert.deepEqual(turn.calls, []);
});

test("which tools AGY gets: all of them, or codemode with those no script can call, or none without codemode", () => {
  const names = (...args) => selectBridgeTools(...args).definitions.map(({ name }) => name);
  const direct = TOOLS.filter((each) => each !== CODEMODE);
  assert.deepEqual(names(TOOLS, false), ["read", "codemode", "bash"]);
  assert.deepEqual(names(TOOLS, true), ["codemode"]);
  assert.deepEqual(names(TOOLS, true, new Set(["bash", "gone"])), ["codemode", "bash"]);
  assert.deepEqual(names(direct, true, new Set(["bash"])), [], "without codemode not even one no script can call");
  const quoting = tool(
    "codemode",
    "Runs inside pi, a coding agent harness.\n- When asked about: extensions (docs/x)\nKeep this.",
  );
  const [{ description }] = selectBridgeTools([quoting], true).definitions;
  assert.equal(
    description,
    "Runs inside the pi coding agent harness.\nKeep this.",
    "Google's server refuses the original",
  );
});

test("a call waits for Pi's result, with a sign of life for AGY while the tool runs", async (t) => {
  const { bridge, post, session, parked } = await open(t, { progressMs: 20 });
  const turn = session("pi-1", "agy-1");
  const started = Date.now();
  const response = await post(
    {
      id: 7,
      method: "tools/call",
      params: { name: "codemode", arguments: { code: "42" }, _meta: { progressToken: "p", ...at("agy-1") } },
    },
    { headers: { Accept: "application/json, text/event-stream" } },
  );
  assert.match(response.headers.get("content-type"), /text\/event-stream/);
  const { callId, toolName, args } = await parked(turn);
  assert.deepEqual([toolName, args, bridge.pendingCallIds("pi-1")], ["codemode", { code: "42" }, [callId]]);
  await until(() => Date.now() - started > 100, "a few signs");
  assert.equal(bridge.resolveToolResult(callId, said("the answer")), true);
  assert.equal(bridge.resolveToolResult(callId, said("again")), false);
  const events = (await response.text())
    .split("\n\n")
    .filter(Boolean)
    .map((frame) => JSON.parse(frame.split("data: ")[1]));
  const last = events.pop();
  assert.ok(events.length >= 2);
  assert.deepEqual(
    events.slice(0, 2).map(({ params }) => [params.progressToken, params.progress]),
    [
      ["p", 1],
      ["p", 2],
    ],
  );
  assert.deepEqual(last, { jsonrpc: "2.0", id: 7, result: said("the answer") });
  assert.deepEqual([turn.unparked, bridge.pendingCallIds()], [1, []]);
});

test("the stream begins at once, before the first sign of life, so that AGY does not give a long build up", async (t) => {
  const { bridge, post, session, parked } = await open(t, { progressMs: 60_000, parkTimeoutMs: 0 });
  const turn = session("pi-1", "agy-1");
  const params = { name: "codemode", arguments: {}, _meta: { progressToken: 1, ...at("agy-1") } };
  const response = await post({ id: 1, method: "tools/call", params }, { headers: { Accept: "text/event-stream" } });
  assert.equal(response.status, 200);
  bridge.resolveToolResult((await parked(turn)).callId, said("built"));
  assert.match(await response.text(), /built/);
});

test("a result carries what the user said meanwhile, and a long one the path of a file with all of it", async (t) => {
  const { bridge, call, session, parked, savedTextsDir } = await open(t);
  const turn = session("pi-1", "agy-1");
  const answers = [];
  const results = [
    [said("short"), { text: "now the tests", images: [image("shot")] }],
    [said(`START ${"中".repeat(13_000)} END`), { text: "keep going" }],
    [said(`START ${"中".repeat(30_000)} END`), undefined],
  ];
  for (const [index, [result, steer]] of results.entries()) {
    const answer = call("codemode", {}, at("agy-1"));
    bridge.resolveToolResult((await parked(turn, index + 1)).callId, result, steer);
    answers.push(await answer);
  }
  const [steered, whole, cut] = answers;
  assert.deepEqual(
    steered.result.content.map(({ type }) => type),
    ["image", "text"],
  );
  assert.match(textOf(steered), /short[^]*USER STEERING MESSAGE[^]*now the tests/);
  assert.match(textOf(whole), /^Tool completed\nSTART 中{13000} END[^]*keep going/);
  assert.match(textOf(cut), /^Tool completed\nSTART 中+[^]*中+ END[^]*saved to: /);
  assert.equal(readdirSync(savedTextsDir).length, 1);
});

test("files with long results are swept when the bridge starts and when it ends", async (t) => {
  const { bridge, savedTextsDir } = await open(t);
  const old = () => {
    const file = join(savedTextsDir, "old.txt");
    writeFileSync(file, "");
    utimesSync(file, 0, 0);
  };
  old();
  await bridge.close();
  assert.deepEqual(readdirSync(savedTextsDir), []);
  old();
  const next = new McpBridge({ savedTextsDir });
  t.after(() => next.close());
  await next.start();
  assert.deepEqual(readdirSync(savedTextsDir), []);
});

test("sessions that share the bridge are told apart by their conversation, and end apart", async (t) => {
  const { bridge, call, session, parked } = await open(t);
  const [a, b] = [session("pi-a", "agy-a"), session("pi-b", "agy-b")];
  const [answerA, answerB] = [call("codemode", {}, at("agy-a")), call("codemode", {}, at("agy-b"))];
  const [callA] = [await parked(a), await parked(b)];
  bridge.failPendingCalls("turn cancelled", "pi-b");
  bridge.resolveToolResult(callA.callId, said("from A"));
  assert.equal(textOf(await answerA), "from A");
  assert.match(textOf(await answerB), /turn cancelled/);
});

const STRAY = [
  ["a conversation no turn runs in", at("agy-late")],
  ["two conversations at once", { ...at("agy-a"), "antigravity.google/root_conversation_id": "agy-b" }],
  ["no conversation at all while two turns run", {}],
  ["a conversation of another session than the header names", at("agy-b"), { "x-pi-session-id": "pi-a" }],
];
for (const [name, meta, headers = {}] of STRAY)
  test(`a call from ${name} is refused, for it would act in a stranger's session`, async (t) => {
    const { call, session } = await open(t);
    const turns = [session("pi-a", "agy-a"), session("pi-b", "agy-b")];
    const answer = await call("codemode", {}, meta, { headers });
    assert.equal(answer.result.isError, true);
    assert.match(textOf(answer), /no Pi tools are exposed/);
    assert.deepEqual(
      turns.flatMap(({ calls }) => calls),
      [],
    );
  });

test("a side question's calls never run in the turn it was forked from: while it runs, and when they come late", async (t) => {
  const { bridge, call, session } = await open(t);
  const turn = session("pi-1", "agy-1");
  bridge.setAsideFork("agy-fork", true);
  const answers = [await call("codemode", {}, at("agy-fork", "agy-1")), await call("codemode")];
  bridge.setAsideFork("agy-fork", false);
  answers.push(await call("codemode", {}, at("agy-fork", "agy-1")));
  assert.ok(answers.every(({ result }) => result.isError));
  assert.deepEqual(turn.calls, []);
  void call("codemode").catch(() => undefined);
  await until(() => turn.calls.length, "an unnamed call to run in the only turn again");
});

test("when AGY hangs up, its turn ends with the call, and what it still sends there is refused at once", async (t) => {
  const { bridge, call, session, parked } = await open(t);
  const turn = session("pi-1", "agy-1");
  const abort = new AbortController();
  const dropped = call("codemode", {}, at("agy-1"), { signal: abort.signal });
  const other = call("codemode", {}, at("agy-1"));
  await parked(turn, 2);
  abort.abort();
  await assert.rejects(dropped);
  assert.match(textOf(await other), /MCP client disconnected/);
  assert.ok(turn.cancelled >= 1);
  assert.deepEqual(bridge.pendingCallIds("pi-1"), []);
  assert.match(textOf(await call("codemode", {}, at("agy-1"))), /no Pi tools are exposed|no active Antigravity turn/);
  assert.equal(turn.calls.length, 2);
});

test("a call that hangs up after its session has begun another turn leaves that one alone", async (t) => {
  const { bridge, call, session, parked } = await open(t);
  const first = session("pi-1", "agy-1");
  const abort = new AbortController();
  const dropped = call("codemode", {}, at("agy-1"), { signal: abort.signal });
  await parked(first);
  const next = turnIn("agy-1");
  bridge.bindTurn("pi-1", next);
  const answer = call("codemode", {}, at("agy-1"));
  await parked(next);
  abort.abort();
  await assert.rejects(dropped);
  await until(() => first.cancelled, "the end of the first turn");
  bridge.resolveToolResult(next.calls[0].callId, said("ok"));
  assert.equal(textOf(await answer), "ok");
  assert.equal(next.cancelled, 0);
});

test("a tool that outlasts the limit fails its call, and the turn goes with it", async (t) => {
  const { bridge, call, session } = await open(t, { parkTimeoutMs: 30 });
  const turn = session("pi-1", "agy-1");
  const answer = await call("codemode", {}, at("agy-1"));
  assert.equal(answer.result.isError, true);
  assert.match(textOf(answer), /Pi tool "codemode" timed out/);
  await until(() => turn.cancelled === 1, "the end of the turn");
  assert.deepEqual(bridge.pendingCallIds(), []);
});

test("whoever starts the bridge at the same time gets the same one, and one that is closed stays closed", async (t) => {
  const bridge = new McpBridge({ savedTextsDir: tempDir(t) });
  t.after(() => bridge.close());
  const [a, b, c] = await Promise.all([bridge.start(), bridge.start(), bridge.ready()]);
  assert.deepEqual([a, b], [c, c]);
  assert.equal(bridge.endpoint, a);
  const racing = new McpBridge({ savedTextsDir: tempDir(t) });
  const starting = racing.start();
  await racing.close();
  await assert.rejects(starting, /closed during startup/);
  assert.equal(racing.endpoint, undefined);
  assert.equal(await racing.ready(), null, "a warm-up that comes late opens no server nobody would close");
});
