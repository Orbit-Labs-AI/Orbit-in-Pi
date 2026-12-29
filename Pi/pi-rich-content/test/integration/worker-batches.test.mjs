import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { inflateSync } from "node:zlib";
import { Resvg } from "@resvg/resvg-js";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { Renderer } from "../../src/app/renderer.ts";
import { Repaint } from "../../src/app/repaint.ts";
import { Repaints } from "../../src/markdown/repaints.ts";
import { MathCache } from "../../src/pictures/math-cache.ts";
import { typesetCells } from "../../src/pictures/math-typeset.mjs";
import { VisualCache } from "../../src/pictures/visual-cache.ts";
import { KittyTransport } from "../../src/terminal/kitty.ts";
import { sdk, tui } from "../support/host.mjs";
import { sessionScope } from "../support/scope.mjs";
import { capabilities, dark, Terminal, PLACEHOLDER } from "../support/viewer.mjs";

const request = (source) => ({ source, emPx: 16, foreground: "#dd7722" });
const inline = (source) => ({
  ...request(source),
  cells: { mode: "inline", cellWidthPx: 9, cellHeightPx: 18, maxColumns: 24, maxRows: 1 },
});
const sample = { result: { widthPx: 1, heightPx: 1, data: "cG5n" } };

class Controlled extends EventEmitter {
  batches = [];
  unref() {}
  async terminate() {}
  postMessage(batch) {
    assert.equal(batch.type, "render");
    this.batches.push(batch);
  }
  reply(offset = 0, results = this.batches.at(-1).requests.map(() => sample)) {
    this.emit("message", { type: "result", id: this.batches.at(-1).id, offset, results });
  }
}

function fixture(t, options = {}) {
  const workers = [];
  const redraws = [];
  const cache = new MathCache(() => redraws.push(cache.status().completed), 5000, options);
  t.mock.method(cache, "createWorker", () => {
    const worker = new Controlled();
    workers.push(worker);
    return worker;
  });
  t.after(() => cache.dispose());
  return { cache, workers, redraws };
}

test("hidden history is drawn from its end in small batches and causes one drawing, not one per result", async (t) => {
  const { cache, workers, redraws } = fixture(t);
  const inputs = Array.from({ length: 419 }, (_, i) => inline("x_" + i));
  for (const input of inputs) cache.get(input);
  await Promise.resolve();
  const [worker] = workers;
  const pixels = { result: { data: new Uint8Array(21), widthPx: 2, heightPx: 2, columns: 1, rows: 1 } };
  const { backfillWork } = cache.status().limits;
  for (let i = 0; i < 40 && cache.status().pending; i++) {
    const batch = worker.batches.at(-1);
    assert.ok(batch.requests.length <= backfillWork);
    worker.reply(
      0,
      batch.requests.map(() => pixels),
    );
  }
  assert.equal(cache.status().pending, 0);
  assert.deepEqual(
    worker.batches[0].requests,
    inputs.slice(-backfillWork).reverse(),
    "the latest are nearest to the user",
  );
  const drawn = worker.batches.flatMap(({ requests }) => requests.map((r) => r.source));
  assert.deepEqual(drawn.toSorted(), inputs.map((r) => r.source).toSorted(), "each once");
  assert.deepEqual(redraws, [inputs.length]);
  assert.equal(cache.status().cachedBytes, inputs.length * pixels.result.data.byteLength);
  assert.equal(cache.status().pendingBytes, 0);
  assert.equal(cache.status().pendingWork, 0);
  for (const input of inputs) assert.ok(cache.get(input)?.data, "every result is still available on that drawing");
});

test("hidden history reports progress even while the next worker batch is still busy", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { cache, workers, redraws } = fixture(t);
  for (let i = 0; i < 100; i++) cache.get(request("history" + i));
  await Promise.resolve();
  workers[0].reply();
  assert.deepEqual(redraws, []);
  t.mock.timers.tick(cache.status().limits.backfillMs);
  assert.deepEqual(redraws, [cache.status().completed]);
  assert.ok(cache.status().pending);
});

test("a long batch cannot evict the preceding shorter ones before the first repaint", async (t) => {
  const { cache, workers, redraws } = fixture(t, { cacheEntries: 64 });
  const rest = Array.from({ length: 84 }, (_, i) => inline("small" + i));
  const latest = Array.from({ length: 25 }, (_, i) => request("x".repeat(256) + i));
  for (const input of [...rest, ...latest]) cache.get(input);
  await Promise.resolve();
  const [worker] = workers;
  const drawn = [];
  while (!redraws.length) {
    const { requests } = worker.batches.at(-1);
    drawn.push(...requests);
    const small = { result: { data: new Uint8Array(20), widthPx: 2, heightPx: 2, columns: 1, rows: 1 } };
    worker.reply(
      0,
      requests.map((r) => (r.cells ? small : sample)),
    );
  }
  assert.ok(cache.status().pending > 0, "pressure triggers the repaint, not the end of the queue");
  for (const input of [...latest, ...drawn]) assert.ok(cache.get(input)?.data, "nothing is lost before it was shown");
});

test("what a scroll brings into view is shown with the next batch, whenever its pictures came", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { cache, workers, redraws } = fixture(t);
  let scrolled = false;
  for (let i = 0; i < 100; i++) cache.get(inline("above" + i), () => scrolled && i > 90);
  await Promise.resolve();
  const [worker] = workers;
  const pixels = () => ({ result: { data: new Uint8Array(20), widthPx: 2, heightPx: 2, columns: 1, rows: 1 } });
  const reply = () => worker.reply(0, worker.batches.at(-1).requests.map(pixels));
  assert.ok(worker.batches[0].requests.some(({ source }) => source === "above95"));
  reply();
  reply();
  assert.deepEqual(redraws, [], "nobody saw them");
  scrolled = true;
  reply();
  assert.deepEqual(redraws, [cache.status().completed]);
  reply();
  assert.equal(redraws.length, 1, "they are painted now");
});

test("an answer gets a picture that was evicted while it waited for its last one", async (t) => {
  const { cache, workers } = fixture(t, { cacheEntries: 2 });
  const repaints = new Repaints();
  const answer = {};
  let layouts = 0;
  const refresh = () =>
    repaints.refresh(
      () => layouts++,
      (picture) => cache.get(picture, undefined, true) === "waiting",
      () => false,
    );
  const needed = [request("first"), request("last")];
  for (const input of needed) {
    cache.get(input);
    repaints.wait(answer, input);
  }
  await Promise.resolve();
  const [worker] = workers;
  worker.reply(0, [sample]);
  refresh();
  assert.equal(layouts, 0, "one of the two has come");
  for (const name of ["x", "y", "z"]) cache.get(request(name));
  worker.reply(1, [sample]);
  for (let turn = 0; turn < 9 && !layouts; turn++) {
    refresh();
    await Promise.resolve();
    if (cache.status().pending) worker.reply();
  }
  assert.equal(layouts, 1);
  for (const input of needed) assert.ok(cache.get(input), input.source + " is there or on its way");
});

for (const [name, options] of [
  ["count", { cacheEntries: 2 }],
  ["bytes", { cacheBytes: 8 }],
]) {
  test(
    "an unread eviction by " + name + " can be retried after a delayed frame, a displayed picture cannot loop",
    async (t) => {
      const { cache, workers } = fixture(t, options);
      for (const key of ["unread", "seen", "other", "another"]) {
        cache.get(request(key));
        await Promise.resolve();
        workers[0].reply();
        if (key === "seen") assert.deepEqual(cache.get(request(key)), sample.result);
      }
      assert.equal(cache.get(request("seen")), undefined);
      assert.equal(cache.get(request("unread")), "waiting");
      assert.equal(cache.status().pending, 1);
      await Promise.resolve();
      workers[0].reply();
      assert.deepEqual(cache.get(request("unread")), sample.result);
    },
  );
}

test("an individual picture over budget counts as a failure, never as a completion", async (t) => {
  const { cache, workers } = fixture(t, { cacheBytes: 3 });
  cache.get(request("too big"));
  await Promise.resolve();
  workers[0].reply();
  assert.equal(cache.status().completed, 0);
  assert.equal(cache.status().failures, 1);
  assert.equal(cache.get(request("too big")), undefined);
});

for (const [name, small, large] of [
  ["work", 1, 300],
  ["bytes", 2000, 6000],
]) {
  test(
    "a visible job can reclaim several hidden jobs' " + name + " without sacrificing the oldest or blocking retries",
    async (t) => {
      const { cache, workers } = fixture(t);
      const hidden = [];
      for (let i = 0; i <= cache.status().limits.pendingWork; i++) {
        const input = request("h".repeat(small) + i);
        cache.get(input, () => false);
        if (cache.status().deferred) break;
        hidden.push(input);
      }
      const visible = request("v".repeat(large));
      cache.get(visible, () => true);
      await Promise.resolve();
      const [worker] = workers;
      assert.deepEqual(worker.batches[0].requests, [visible]);
      const full = cache.status();
      assert.ok(full.pending <= hidden.length - 1);
      assert.ok(full.pendingBytes <= full.limits.pendingBytes && full.pendingWork <= full.limits.pendingWork);
      worker.reply();
      assert.deepEqual(worker.batches[1].requests[0], hidden.at(-1));
      const before = cache.status().pending;
      cache.get(hidden[0]);
      assert.equal(cache.status().pending, before, "the oldest kept its place");
      cache.get(hidden[1]);
      assert.equal(cache.status().pending, before + 1, "a displaced row is free to try again");
    },
  );
}

test("a steady stream announces each finished batch even when the terminal has no viewport", async (t) => {
  const { cache, workers, redraws } = fixture(t);
  const hidden = () => false;
  cache.get(request("a"), hidden);
  await Promise.resolve();
  for (const next of ["b", "c", "d"]) {
    cache.get(request(next), hidden);
    workers[0].reply();
  }
  assert.deepEqual(redraws, [1, 2, 3]);
  assert.equal(cache.status().pending, 1);
});

test("on reopen the first batch contains only visible rows, even after several batches of earlier history", async (t) => {
  const { cache, workers } = fixture(t);
  for (let i = 0; i < 100; i++) cache.get(request("old" + i), () => false);
  cache.get(request("shown"), () => true);
  cache.get(request("below"), () => false);
  assert.equal(workers.length, 1, "worker startup overlaps layout");
  await Promise.resolve();
  assert.deepEqual(workers[0].batches[0].requests, [request("shown")]);
});

test("a resize or theme switch discards queued geometry while keeping the active worker and usable pictures", async (t) => {
  const { cache, workers } = fixture(t);
  const old = Array.from({ length: 100 }, (_, i) => request("old" + i));
  for (const input of old) cache.get(input);
  await Promise.resolve();
  const [worker] = workers;
  const first = worker.batches[0].requests;
  cache.readmit();
  assert.equal(cache.status().pending, first.length);
  assert.equal(cache.status().queued, 0);
  const current = { ...old[0], foreground: "#ffffff" };
  cache.get(current);
  worker.reply();
  assert.deepEqual(worker.batches[1].requests, [current]);
  worker.reply();
  assert.equal(cache.status().pendingBytes, 0);
  assert.equal(cache.status().pendingWork, 0);
  assert.equal(workers.length, 1);
  cache.readmit();
  assert.deepEqual(cache.get(first[0]), sample.result);
  assert.equal(cache.get(old[0]), "waiting", "discarded work is not a failed attempt");
});

test("visibility is sampled at dispatch, a duplicate can promote work, and an older hidden row still advances", async (t) => {
  const { cache, workers, redraws } = fixture(t);
  let visible = false;
  cache.get(request("oldest"));
  cache.get(request("appeared"), () => visible);
  cache.get(request("twice"), () => false);
  cache.get(request("twice"), () => true);
  visible = true;
  await Promise.resolve();
  const [worker] = workers;
  const sources = () => worker.batches.at(-1).requests.map((r) => r.source);
  assert.deepEqual(sources(), ["appeared", "twice"]);
  for (let i = 0; i < 3; i++) {
    cache.get(request("new" + i), () => true);
    worker.reply();
  }
  assert.deepEqual(sources(), ["oldest"]);
  assert.deepEqual(redraws, [2, 3, 4]);
  worker.reply();
  assert.deepEqual(sources(), ["new2"]);
  worker.reply();
  assert.equal(cache.status().completed, 6);
});

for (const failure of ["error", "timeout"]) {
  test("a mid-batch " + failure + " preserves the prefix, isolates the rest and ignores retired replies", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { cache, workers } = fixture(t);
    const inputs = ["a", "b", "c", "d", "e"].map(request);
    for (const input of inputs.toReversed()) cache.get(input);
    await turn();
    const [worker] = workers;
    worker.reply(0, [sample, sample]);
    worker.reply(0, [sample]);
    worker.reply(3, [sample]);
    worker.reply(2, [sample, sample, sample, sample]);
    assert.equal(cache.status().completed, 2);
    assert.equal(cache.status().pending, 3);
    const stop = Promise.withResolvers();
    worker.terminate = () => stop.promise;
    if (failure === "error") worker.emit("error", Error("lost worker"));
    else t.mock.timers.tick(cache.status().limits.timeoutMs);
    await turn();
    worker.reply(2, [sample, sample, sample]);
    assert.equal(cache.status().pending, 3);
    assert.equal(workers.length, 1, "replacement waits for a confirmed stop");
    stop.resolve();
    await turn();
    const second = workers[1];
    worker.reply(2, [sample, sample, sample]);
    second.reply();
    second.reply();
    second.reply(0, [{}]);
    assert.deepEqual(
      second.batches.map((b) => b.requests.map((r) => r.source)),
      [["e"], ["d"], ["c"]],
      "each on its own, and the one that was being drawn last",
    );
    assert.equal(cache.status().completed, 4);
    assert.equal(cache.status().failures, 1);
    assert.equal(cache.status().pendingBytes, 0);
    assert.equal(cache.status().pendingWork, 0);
    assert.deepEqual(
      inputs.map((i) => Boolean(cache.get(i))),
      [true, true, false, true, true],
    );
  });
}

test("an isolated crash during streaming fails one formula, healthy replies reset the circuit breaker", async (t) => {
  const { cache, workers } = fixture(t);
  for (let i = 0; i < 4; i++) {
    cache.get(request("toxic" + i));
    await Promise.resolve();
    workers.at(-1).emit("error", Error("synthetic failure"));
    assert.equal(cache.status().disabled, false);
    const healthy = request("healthy" + i);
    cache.get(healthy);
    await turn();
    workers.at(-1).reply();
    assert.deepEqual(cache.get(healthy), sample.result);
  }
  assert.equal(cache.status().failures, 4);
  assert.equal(cache.status().completed, 4);
  assert.equal(cache.status().pendingBytes, 0);
});

test("a too-wide Kitty image fails before it can displace usable cache entries", async (t) => {
  const { cache, workers } = fixture(t);
  cache.get(inline("wide"));
  await Promise.resolve();
  workers[0].reply(0, [{ result: { data: new Uint8Array(10), widthPx: 4097, heightPx: 1, rows: 1, columns: 1 } }]);
  assert.equal(cache.status().failures, 1);
  assert.equal(cache.status().cachedBytes, 0);
});

test("the real worker splits a large PNG batch into consecutive byte-bounded replies", async (t) => {
  const cache = new MathCache(() => {});
  t.after(() => cache.dispose());
  const source = String.raw`\sum_{i=0}^{N}\frac{x_i^2}{n}\sqrt{1234}`.repeat(8);
  const inputs = Array.from({ length: 14 }, (_, i) => ({ ...request(source + "+" + i), emPx: 64 }));
  for (const input of inputs) cache.get(input, () => true);
  const replies = [];
  cache.worker.on("message", (message) => replies.push(message));
  await until(() => !cache.status().pending, "large PNG reply", { timeoutMs: 10000 });
  assert.ok(replies.length > 1);
  let offset = 0;
  for (const reply of replies) {
    assert.equal(reply.id, replies[0].id, "one render request");
    assert.equal(reply.offset, offset);
    assert.ok(reply.results.reduce((sum, r) => sum + r.result.data.length, 0) <= 2_666_668);
    offset += reply.results.length;
  }
  assert.equal(offset, inputs.length);
  for (const input of inputs) assert.ok(cache.get(input)?.data);
});

test("shutdown during a split reply discards pending bytes, delayed drawings and late results", async (t) => {
  const { cache, workers, redraws } = fixture(t);
  for (let i = 0; i < 50; i++) cache.get(request("item" + i));
  await Promise.resolve();
  const [worker] = workers;
  worker.reply(0, [sample, sample]);
  assert.equal(cache.status().completed, 2);
  assert.equal(cache.status().pending, 48);
  await cache.dispose();
  worker.reply(2, [sample]);
  assert.deepEqual(redraws, []);
  assert.equal(cache.status().completed, 2);
  assert.equal(cache.status().cachedBytes + cache.status().pendingBytes + cache.status().pendingWork, 0);
});

test("a resting worker releases its thread, not cached pictures or a newly started job", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { cache, workers } = fixture(t, { idleMs: 50 });
  const original = request("x");
  cache.prewarm();
  t.mock.timers.tick(40);
  cache.get(original);
  await turn();
  t.mock.timers.tick(50);
  assert.equal(cache.status().worker, true);
  workers[0].reply();
  t.mock.timers.tick(50);
  await turn();
  assert.equal(cache.status().worker, false);
  assert.ok(cache.get(original));
  assert.equal(workers.length, 1);
  cache.get(request("next"));
  await turn();
  assert.equal(workers.length, 2);
  workers[1].reply();
  assert.equal(cache.status().completed, 2);
});

test("after the first frame, separate worker turns in a burst share one redraw of the widest scope", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const scopes = [];
  const paint = new Repaint((scope) => scopes.push(scope));
  for (const scope of ["draft", "waiting", "draft", "all", "waiting"]) paint.request(scope);
  await turn();
  assert.deepEqual(scopes, ["all"]);
  for (const scope of ["draft", "waiting", "draft"]) {
    paint.request(scope);
    await turn();
    t.mock.timers.tick(5);
  }
  assert.deepEqual(scopes, ["all"]);
  t.mock.timers.tick(32);
  assert.deepEqual(scopes, ["all", "waiting"]);
  paint.request("draft");
  paint.cancel();
  t.mock.timers.tick(200);
  paint.request("all");
  await turn();
  assert.deepEqual(scopes, ["all", "waiting", "all"]);
});

test("the real worker transfers compressed pixels once; the wire reproduces the PNG ink on every channel", async (t) => {
  const writes = [];
  const transport = new KittyTransport({ enabled: () => true, write: (line) => writes.push(line) });
  const cache = new MathCache(() => {});
  t.after(() => transport.dispose());
  t.after(() => cache.dispose());
  const input = inline(String.raw`x_{i+1}^2`);
  cache.get(input);
  const replies = [];
  cache.worker.on("message", (message) => replies.push(message));
  await until(() => !cache.status().pending);
  const { data, columns, rows, widthPx, heightPx } = cache.get(input);
  const raw = replies[0].results[0].result.data;
  assert.ok(raw instanceof Uint8Array && raw.byteLength === raw.buffer.byteLength);
  assert.equal(cache.status().cachedBytes, raw.byteLength);
  const id = transport.id("inline");
  transport.transmit(id, data, columns, rows);
  await turn();
  transport.renew();
  transport.placed(id);
  await turn();
  assert.equal(writes.length, 1);
  assert.equal(transport.status().bytes, raw.byteLength);
  assert.ok(writes[0].includes("f=32,o=z,s=" + widthPx + ",v=" + heightPx));
  const payload = Array.from(writes[0].matchAll(/\x1b_G[^;]*;([^\x1b]*)\x1b\\/g), (m) => m[1]).join("");
  assert.deepEqual(Buffer.from(payload, "base64"), Buffer.from(raw));
  const rgba = inflateSync(raw);
  assert.equal(rgba.length, widthPx * heightPx * 4);
  const png = typesetCells({ ...input, ...input.cells }).data;
  const reference = new Resvg(
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
      widthPx +
      '" height="' +
      heightPx +
      '"><image href="data:image/png;base64,' +
      png +
      '" width="' +
      widthPx +
      '" height="' +
      heightPx +
      '"/></svg>',
    { font: { loadSystemFonts: false } },
  ).render().pixels;
  assert.ok(reference.some((x) => x > 0));
  for (let i = 0; i < rgba.length; i++) {
    const premultiplied = i % 4 === 3 ? rgba[i] : Math.round((rgba[i] * rgba[i - (i % 4) + 3]) / 255);
    assert.ok(Math.abs(reference[i] - premultiplied) <= 1, "colored ink and antialiasing are unchanged");
  }
});

test("Pi's final transcript prints the answer without starting new pictures or formulas", async (t) => {
  capabilities(t);
  sdk.initTheme("dark", false);
  const dir = tempDir(t);
  const scope = sessionScope(dir, { ui: { theme: dark, getEditorText: () => "" } });
  const math = t.mock.method(MathCache.prototype, "get");
  const pictures = t.mock.method(VisualCache.prototype, "drawing");
  const renderer = new Renderer(scope, { openVisual() {} });
  const screen = new tui.TuiMainScreen(new Terminal(), false, dir);
  t.after(async () => {
    screen.stop();
    scope.end();
    await renderer.dispose();
  });
  renderer.attach(screen);
  const component = new sdk.AssistantMessageComponent(undefined, false, sdk.getMarkdownTheme(), "Thinking", 1, [
    (m, c) => renderer.transform(m, c),
  ]);
  const text = "The result is $z_1$ and\n\n![Chart](./chart.png)\n\n$$x_2$$";
  component.updateContent({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" });
  const transcript = component.render(80).join("\n");
  assert.match(transcript, /The result is/);
  assert.match(transcript, /x/);
  assert.equal(math.mock.callCount(), 0);
  assert.equal(pictures.mock.callCount(), 0);
  screen.start();
  component.invalidate();
  component.render(80);
  assert.ok(math.mock.callCount() > 0, "a regular, running Pi draws the formula");
  assert.ok(pictures.mock.callCount() > 0, "and the picture");
});

test("a session doing no math starts no typesetter, then answers and the live draft share one", async (t) => {
  capabilities(t);
  sdk.initTheme("dark", false);
  let source = "draft prose";
  const scope = sessionScope(tempDir(t), {
    ui: { theme: dark, getEditorText: () => source },
    settings: { "input.dock": true },
  });
  const workers = t.mock.method(MathCache.prototype, "createWorker");
  const renderer = new Renderer(scope, { openVisual() {} });
  t.after(async () => {
    scope.end();
    await renderer.dispose();
  });
  const draft = renderer.attach({ terminal: new Terminal(), requestRender() {} });
  const component = new sdk.AssistantMessageComponent(undefined, false, sdk.getMarkdownTheme(), "Thinking", 1, [
    (m, c) => renderer.transform(m, c),
  ]);
  const update = (text) =>
    component.updateContent({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" }, true);
  update("Nothing to typeset.");
  component.render(80);
  draft.render(80);
  assert.equal(workers.mock.callCount(), 0);
  update("Now $x_1");
  component.render(80);
  assert.equal(workers.mock.callCount(), 1);
  assert.equal(renderer.status.math.attempted, 0);
  update("Now $x_1$.");
  source = "draft $y_2$";
  component.render(80);
  draft.render(80);
  for (const drawing of [component, draft])
    await until(() => drawing.render(80).join("").includes(PLACEHOLDER), "a picture of each formula");
  assert.equal(renderer.status.math.completed, 2);
  assert.equal(workers.mock.callCount(), 1);
});
