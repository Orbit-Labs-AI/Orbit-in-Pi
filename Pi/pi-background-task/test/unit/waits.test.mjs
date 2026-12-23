import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { fakeTasks } from "../support/tasks.mjs";

const ids = (tasks) => tasks.map((task) => task.taskId);

test("a wait returns when all or any of its tasks ended, each once, and reads nothing before", async (t) => {
  const { registry, start, end } = fakeTasks(t);
  const [first, second] = [await start(), await start()];
  const get = t.mock.method(registry, "get");
  const all = registry.wait([first.taskId, second.taskId, first.taskId]);
  const any = registry.wait([first.taskId, second.taskId], { mode: "any" });
  await delay(60);
  assert.equal(get.mock.callCount(), 4, "one look at each task to see that it can be waited for");
  await end(first);
  const { completed, pending, timedOut } = await any;
  assert.deepEqual([ids(completed), pending, timedOut], [[first.taskId], [second.taskId], false]);
  await end(second);
  assert.deepEqual(ids((await all).completed), [first.taskId, second.taskId]);
});

test("a wait that runs out of time names what still runs, and the tasks run on", async (t) => {
  const { registry, start } = fakeTasks(t);
  const task = await start();
  const { completed, pending, timedOut } = await registry.wait([task.taskId], { timeoutSeconds: 0.05 });
  assert.deepEqual([completed, pending, timedOut], [[], [task.taskId], true]);
  assert.equal((await registry.get(task.taskId)).status, "running");
  await assert.rejects(registry.wait([]), /must not be empty/);
});

test("many waits for one task end together without a warning about listeners", async (t) => {
  const { registry, start, end } = fakeTasks(t);
  const task = await start();
  const warnings = [];
  const warn = (warning) => warnings.push(warning.name);
  process.on("warning", warn);
  t.after(() => process.off("warning", warn));
  const waits = Array.from({ length: 15 }, () => registry.wait([task.taskId]));
  await delay(30);
  await end(task);
  assert.ok((await Promise.all(waits)).every(({ completed }) => completed[0]?.status === "completed"));
  await delay(5);
  assert.deepEqual(warnings, []);
});

test("an end that a wait returned is no news; one that an aborted wait held is told after all", async (t) => {
  const { registry, start, end } = fakeTasks(t);
  const told = [];
  registry.on("ended", ({ taskId }) => told.push(taskId));
  const [returned, held, running] = [await start(), await start(), await start()];
  const wait = registry.wait([returned.taskId]);
  await end(returned);
  await wait;
  assert.equal(await registry.ledger.isDue(returned.taskId), false);
  const abort = new AbortController();
  const aborted = registry.wait([held.taskId, running.taskId], { signal: abort.signal });
  await end(held);
  await until(() => told.includes(held.taskId), "the end while the wait holds it");
  assert.equal(await registry.ledger.isDue(held.taskId), false);
  abort.abort();
  await assert.rejects(aborted, { name: "AbortError" });
  await until(() => told.filter((taskId) => taskId === held.taskId).length === 2, "the end told again");
  assert.equal(await registry.ledger.isDue(held.taskId), true);
});

test("a wait aborted while it reads its result leaves the news to the agent", async (t) => {
  const { registry, start, end } = fakeTasks(t);
  const task = await start();
  await end(task);
  await until(() => !registry.active, "the end");
  const abort = new AbortController();
  const get = registry.get.bind(registry);
  let reads = 0;
  registry.get = async (taskId) => {
    const found = await get(taskId);
    if (++reads === 2) abort.abort();
    return found;
  };
  await assert.rejects(registry.wait([task.taskId], { signal: abort.signal }), { name: "AbortError" });
  assert.equal(await registry.ledger.isDue(task.taskId), true);
});

test("a wait succeeds also when nobody can write down that it told the agent", async (t) => {
  const { registry, start, end, store } = fakeTasks(t);
  const task = await start();
  await end(task);
  t.mock.method(store.own(task.taskId).constructor.prototype, "update", async () => {
    throw new Error("ENOSPC: no space left on device");
  });
  const { completed } = await registry.wait([task.taskId]);
  assert.deepEqual([ids(completed), await registry.ledger.isDue(task.taskId)], [[task.taskId], false]);
});

test("a wait for a task whose folder went with its project ends with an error instead of never", async (t) => {
  const { rmSync } = await import("node:fs");
  const { registry, start, store } = fakeTasks(t);
  const task = await start();
  const wait = registry.wait([task.taskId]);
  await delay(20);
  rmSync(store.own(task.taskId).folder, { recursive: true });
  await assert.rejects(wait, /Task not found/);
});

test("an abort during the final metadata write restores delivery to the agent", async (t) => {
  const { registry, start, end, store } = fakeTasks(t);
  const task = await start();
  await end(task);
  await until(() => !registry.active, "the recorded end");
  const abort = new AbortController();
  const prototype = store.own(task.taskId).constructor.prototype;
  const update = prototype.update;
  t.mock.method(prototype, "update", async function (change) {
    await update.call(this, change);
    abort.abort();
  });
  await assert.rejects(registry.wait([task.taskId], { signal: abort.signal }), { name: "AbortError" });
  assert.equal(await registry.ledger.isDue(task.taskId), true);
  assert.equal((await store.own(task.taskId).meta()).notifiedAt, undefined);
});

test("a corrupt first task cannot swallow another task's completion when a wait fails", async (t) => {
  const { registry, start, end } = fakeTasks(t);
  const broken = await start(),
    good = await start();
  await end(broken);
  await end(good);
  await until(() => !registry.active, "both ends");
  const due = registry.ledger.isDue.bind(registry.ledger);
  const get = registry.get.bind(registry);
  registry.get = async (id) => {
    if (id === broken.taskId) throw Error("bad record");
    return get(id);
  };
  registry.ledger.isDue = async (id) => {
    if (id === broken.taskId) throw Error("bad record");
    return due(id);
  };
  const told = [];
  registry.on("ended", (task) => told.push(task.taskId));
  await assert.rejects(registry.wait([broken.taskId, good.taskId]), /bad record/);
  await until(() => told.includes(good.taskId), "the other end", { timeoutMs: 1000 });
});
