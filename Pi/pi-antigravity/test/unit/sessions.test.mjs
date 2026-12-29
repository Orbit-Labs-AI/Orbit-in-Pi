import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { readJson, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { HOST_JSON_BYTES } from "../../src/kit/json.ts";
import { currentConversation, swarmEnded, swarmStarted } from "../../src/sessions/binding.ts";
import { forkPoint } from "../../src/sessions/fork.ts";
import { SessionStore } from "../../src/sessions/store.ts";
import { reply, user } from "../support/transcript.mjs";

const storeFile = (t) => join(tempDir(t), "pi-antigravity", "sessions.json");

test("a binding survives a restart with everything it holds; its maps grow, its fields are replaced", (t) => {
  const file = storeFile(t);
  const store = new SessionStore(file);
  store.patch("pi-1::antigravity-1", {
    strictSessionId: "agy-strict",
    lastSyncedCount: 4,
    strictPromptHash: "abc",
    syncedByProfile: { strict: { count: 4, boundary: "user:400" } },
    lastTelemetryStepIdx: { "agy-strict": 7 },
    fallbackBilled: { "agy-strict": { input: 1, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0 } },
  });
  store.patch("pi-1::antigravity-1", {
    orchSessionId: "agy-orch",
    activeProfile: "orchestration",
    strictPromptHash: undefined,
    syncedByProfile: { orchestration: { count: 6, boundary: "user:600" } },
    lastTelemetryStepIdx: { "agy-orch": 1 },
  });
  store.flush();
  const { updatedAt, ...binding } = new SessionStore(file).get("pi-1::antigravity-1");
  assert.ok(Date.now() - updatedAt < 5_000);
  assert.deepEqual(binding, {
    piSessionId: "pi-1::antigravity-1",
    accountId: "antigravity-1",
    strictSessionId: "agy-strict",
    orchSessionId: "agy-orch",
    activeProfile: "orchestration",
    lastSyncedCount: 4,
    syncedByProfile: { strict: { count: 4, boundary: "user:400" }, orchestration: { count: 6, boundary: "user:600" } },
    lastTelemetryStepIdx: { "agy-strict": 7, "agy-orch": 1 },
    fallbackBilled: { "agy-strict": { input: 1, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0 } },
  });
});

test("Pi processes that share the file see each other's bindings, and none overwrites another's", (t) => {
  const file = storeFile(t);
  const [a, b] = [new SessionStore(file), new SessionStore(file)];
  a.patch("pi-1", { strictSessionId: "agy-1" });
  a.flush();
  assert.equal(b.get("pi-1").strictSessionId, "agy-1", "the session is not bound a second time");
  b.patch("pi-2", { strictSessionId: "agy-2" });
  a.patch("pi-1", { lastSyncedCount: 4 });
  a.flush();
  b.flush();
  const third = new SessionStore(file);
  assert.deepEqual([third.get("pi-1").lastSyncedCount, third.get("pi-2").strictSessionId], [4, "agy-2"]);
  b.delete("pi-2");
  b.flush();
  assert.equal(a.get("pi-2"), undefined, "a removal reaches the others too");
});

test("a store reads another Pi's writes but never parses its own write again", (t) => {
  const file = storeFile(t);
  const [a, b] = [new SessionStore(file), new SessionStore(file)];
  a.patch("pi-1", { strictSessionId: "agy-1" });
  a.flush();
  const parse = t.mock.method(JSON, "parse");
  assert.equal(a.get("pi-1").strictSessionId, "agy-1");
  assert.equal(a.list().length, 1);
  assert.equal(parse.mock.callCount(), 0);
  b.patch("pi-2", { strictSessionId: "agy-2" });
  b.flush();
  parse.mock.resetCalls();
  assert.equal(a.get("pi-2").strictSessionId, "agy-2");
  assert.equal(a.list().length, 2);
  assert.equal(parse.mock.callCount(), 1);
});

test("a burst of changes is written once, soon, and a change that changes nothing is not written", async (t) => {
  const file = storeFile(t);
  const store = new SessionStore(file);
  for (let i = 0; i < 50; i++) store.patch("pi-1", { lastContextWindow: 1_000 + i });
  assert.equal(existsSync(file), false);
  await Promise.resolve();
  assert.equal(readJson(file)["pi-1"].lastContextWindow, 1_049);
  writeFileSync(file, "{}");
  const untouched = new SessionStore(file);
  untouched.patch("pi-2", {});
  untouched.flush();
  untouched.patch("pi-2", { lastSyncedCount: 0 });
  const written = readJson(file)["pi-2"].updatedAt;
  untouched.flush();
  assert.equal(readJson(file)["pi-2"].updatedAt, written);
});

test("the bindings of many sessions are read whatever they take, and those of a month ago are dropped at a write", (t) => {
  const file = storeFile(t);
  const store = new SessionStore(file);
  for (let i = 0; i < 300; i++)
    store.patch(`pi-${i}`, { strictSessionId: `agy-${i}`, forkBoundary: "x".repeat(2_600) });
  store.patch("old", { strictSessionId: "agy-old", updatedAt: Date.now() - 31 * 24 * 3_600_000 });
  store.flush();
  const later = new SessionStore(file);
  assert.equal(later.list().length, 301);
  later.patch("pi-0", { lastSyncedCount: 1 });
  later.flush();
  assert.equal(Object.keys(readJson(file)).length, 300);
  assert.equal(new SessionStore(file).get("old"), undefined);
});

test("two Pi windows on one session keep what each changes of its binding", (t) => {
  const file = storeFile(t);
  const [a, b] = [new SessionStore(file), new SessionStore(file)];
  const billed = { input: 1, output: 2, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
  a.patch("pi-1", { strictSessionId: "agy-1", forkBoundary: "user:1" });
  a.flush();
  b.get("pi-1");
  a.patch("pi-1", { lastTelemetryStepIdx: { "agy-1": 44 }, forkBoundary: undefined, fallbackBilled: { one: billed } });
  b.patch("pi-1", { orchSessionId: "agy-2" });
  b.patch("pi-1", { fallbackBilled: { two: billed } });
  a.flush();
  b.flush();
  const { orchSessionId, lastTelemetryStepIdx, forkBoundary, fallbackBilled } = new SessionStore(file).get("pi-1");
  assert.deepEqual([orchSessionId, lastTelemetryStepIdx, forkBoundary], ["agy-2", { "agy-1": 44 }, undefined]);
  assert.deepEqual(Object.keys(fallbackBilled).sort(), ["one", "two"]);
  b.delete("pi-1");
  b.patch("pi-1", { lastSyncedCount: 3 });
  b.flush();
  assert.equal(a.get("pi-1").strictSessionId, undefined, "one that was forgotten begins with nothing");
});

test("a file that is only too long is left as it is", (t) => {
  const file = storeFile(t);
  const store = new SessionStore(file);
  store.patch("pi-1", { strictSessionId: "agy-1" });
  store.flush();
  writeFileSync(file, `\uFEFF${readFileSync(file, "utf8")}${" ".repeat(HOST_JSON_BYTES)}`);
  const later = new SessionStore(file);
  later.patch("pi-2", { strictSessionId: "agy-2" });
  later.flush();
  assert.equal(later.get("pi-2").strictSessionId, "agy-2", "this process still knows its own");
  assert.match(readFileSync(file, "utf8"), /agy-1/);
  assert.equal(existsSync(`${file}.damaged`), false);
});

for (const damage of ["{ broken", "[]"])
  test(`a damaged file is made anew, from what this process knows, and set aside: ${damage}`, (t) => {
    const file = storeFile(t);
    const store = new SessionStore(file);
    store.patch("pi-1", { strictSessionId: "agy-1" });
    store.flush();
    writeFileSync(file, damage);
    assert.equal(store.get("pi-1").strictSessionId, "agy-1");
    store.patch("pi-2", { strictSessionId: "agy-2" });
    store.flush();
    assert.deepEqual(Object.keys(readJson(file)).sort(), ["pi-1", "pi-2"]);
    assert.equal(readFileSync(`${file}.damaged`, "utf8"), damage);
  });

test("a damaged file stays where it is when no new one can be written", { skip: process.getuid?.() === 0 }, (t) => {
  const file = storeFile(t);
  mkdirSync(`${file}.damaged`, { recursive: true });
  writeFileSync(file, "{ broken");
  const store = new SessionStore(file);
  store.patch("pi-1", { strictSessionId: "agy-1" });
  store.flush();
  assert.equal(readFileSync(file, "utf8"), "{ broken");
  assert.equal(store.get("pi-1").strictSessionId, "agy-1");
});

test("a Swarm that has ended is still the last one, also in the file of an early release", (t) => {
  const file = storeFile(t);
  const store = new SessionStore(file);
  store.patch("pi-1", swarmStarted("swarm-1"));
  store.patch("pi-1", swarmEnded(store.get("pi-1")));
  store.flush();
  const { activeSwarmConvId, lastSwarmConvId } = new SessionStore(file).get("pi-1");
  assert.deepEqual([activeSwarmConvId, lastSwarmConvId], [undefined, "swarm-1"]);
  writeFileSync(
    file,
    JSON.stringify({ "pi-0": { piSessionId: "pi-0", activeSwarmConvId: "swarm-0", updatedAt: Date.now() } }),
  );
  assert.equal(new SessionStore(file).get("pi-0").lastSwarmConvId, "swarm-0");
});

test("the session is on the conversation of its profile, else on the other one's", () => {
  const binding = { activeProfile: "strict", orchSessionId: "o", accountId: "antigravity-2" };
  assert.deepEqual(currentConversation(binding), { id: "o", profile: "orchestration", accountId: "antigravity-2" });
  assert.equal(currentConversation({ ...binding, strictSessionId: "s" }).id, "s");
  assert.equal(currentConversation({ activeProfile: "strict" }), undefined);
});

const entry = (message) => ({ type: "message", message });
const fromAgy = (text, messageId) =>
  reply(text, { antigravity: { conversationId: "conv-1", messageId, accountId: "antigravity-1" } });

test("a fork branches AGY after its last reply before the message, whatever other models said since", () => {
  const [first, second] = [fromAgy("a1", "m1"), fromAgy("a2", "m2")];
  const branch = [user("u1"), first, reply("claude's", { provider: "anthropic" }), user("u2"), second].map(entry);
  const point = (ref, { timestamp }) => ({
    conversationId: "conv-1",
    messageId: ref,
    accountId: "antigravity-1",
    boundary: `assistant:${timestamp}`,
  });
  assert.deepEqual(forkPoint(branch.slice(0, 4), "before"), point("m1", first));
  assert.deepEqual(forkPoint(branch, "at"), point("m2", second));
  assert.equal(
    forkPoint([user("u1"), reply("a reply of an early release"), user("u2")].map(entry), "before"),
    undefined,
  );
});
