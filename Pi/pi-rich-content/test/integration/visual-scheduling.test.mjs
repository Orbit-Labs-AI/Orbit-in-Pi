import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { VisualCache } from "../../src/pictures/visual-cache.ts";
import { WorkerQueue } from "../../src/pictures/worker-queue.ts";
import { request } from "../support/visual-fixtures.mjs";

class Worker extends EventEmitter {
  renders = [];
  unref() {}
  postMessage(packet) {
    if (packet.type === "shutdown") this.emit("message", { type: "shutdown" });
    else this.renders.push({ id: packet.id, request: packet.requests[0] });
  }
  async terminate() {}
  answer(problem = "time") {
    this.emit("message", { type: "result", id: this.renders.at(-1).id, offset: 0, results: [{ problem }] });
  }
}

class Queue extends WorkerQueue {
  constructor(worker, prep, timing = {}) {
    super(
      { pendingWork: 8, pendingBytes: 2000, cacheBytes: 100, cacheEntries: 8 },
      { onChange() {}, url: new URL(import.meta.url), timeoutMs: 5000, ...timing },
    );
    this.fake = worker;
    this.prepare = prep;
  }
  createWorker() {
    return this.fake;
  }
  decode() {
    return 1;
  }
  sizeOf() {
    return 1;
  }
  add(name, options) {
    this.enqueue(name, name, 10, options);
  }
  status() {
    return this.diagnostics();
  }
}

test("disposal joins an aborted preparation before reporting success", async () => {
  const gate = Promise.withResolvers(),
    started = Promise.withResolvers();
  let closed = false;
  const q = new Queue(new Worker(), async (v, signal) => {
    started.resolve();
    await gate.promise;
    closed = signal.aborted;
    return v;
  });
  q.add("one");
  await started.promise;
  const disposed = q.dispose().then(() => closed);
  await new Promise(setImmediate);
  gate.resolve();
  assert.equal(await disposed, true);
});

test("an unresponsive preparation settles the backlog and reports a bounded failure", async () => {
  const gate = Promise.withResolvers(),
    w = new Worker(),
    q = new Queue(w, () => gate.promise, { timeoutMs: 20, retireMs: 80 });
  try {
    q.add("one");
    q.add("two");
    await until(() => q.status().disabled, "bounded cancellation", { timeoutMs: 1000 });
    assert.equal(q.status().pending, 0);
    assert.equal(w.renders.length, 0);
    await assert.rejects(q.dispose(), /stop|shutdown|cleanup/i);
  } finally {
    gate.resolve();
  }
});

test("shutdown errors reach every disposer, even after cancellation", async () => {
  const worker = new Worker();
  worker.terminate = async () => {
    throw Error("termination failed");
  };
  const q = new Queue(worker, async (x) => x);
  q.add("x");
  await until(() => worker.renders.length);
  await Promise.all([
    assert.rejects(q.dispose(), /termination failed/),
    assert.rejects(q.dispose(), /termination failed/),
  ]);
});

test("a foreground repaint replaces queued geometry without starving a waiting row", async () => {
  const w = new Worker(),
    q = new Queue(w, async (x) => x);
  q.add("busy");
  q.add("waiting");
  q.add("old", { group: "same", visible: () => true });
  q.add("current", { group: "same", visible: () => true });
  const finish = async () => {
    const before = w.renders.length;
    w.answer();
    await until(() => w.renders.length > before);
  };
  try {
    await until(() => w.renders.length);
    await finish();
    assert.equal(w.renders[1].request, "current");
    for (let i = 0; i < 6; i++) {
      q.add("new-" + i, { visible: () => true });
      await finish();
    }
    assert.ok(w.renders.some((x) => x.request === "waiting"));
    assert.ok(!w.renders.some((x) => x.request === "old"));
  } finally {
    await q.dispose();
  }
});

test("an explicit repaint recovers after a dead worker, after retirement", async (t) => {
  const workers = [];
  const cache = new VisualCache({
    onChange() {},
    createWorker() {
      const w = new Worker();
      workers.push(w);
      return w;
    },
  });
  t.after(() => cache.dispose());
  const req = request("graph LR; a-->b");
  cache.get(req);
  workers[0].emit("error", Error("synthetic"));
  await until(() => !cache.status().retiring);
  assert.equal(cache.get(req).state, "error");
  cache.clear();
  assert.equal(cache.get(req).state, "loading");
  assert.equal(workers.length, 2);
});

test("the drawing layer obeys the worker byte limit and retries failures only after expiry", async (t) => {
  let now = 1;
  const worker = new Worker();
  const cache = new VisualCache({ createWorker: () => worker, now: () => now, negativeMs: 5, onChange() {} });
  t.after(() => cache.dispose());
  const req = request("graph TD; a-->b");
  const show = () => cache.drawing(req, "key", { group: "a" });
  assert.equal(show().state, "loading");
  worker.answer();
  assert.equal(show().state, "error");
  now += 10;
  assert.equal(show().state, "loading");
  for (let i = 0; i < 600; i++) cache.drawing(req, String(i), { group: String(i) });
  assert.equal(cache.status().pending, 8);
  assert.ok(cache.status().pendingBytes <= cache.status().limits.pendingBytes);
});
