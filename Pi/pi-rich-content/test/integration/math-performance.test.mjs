import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { MathCache } from "../../src/pictures/math-cache.ts";
import { typesetCells, geometryCacheStatus } from "../../src/pictures/math-typeset.mjs";
import { tui, piVersion, plainTheme } from "../support/host.mjs";
import { capabilities } from "../support/viewer.mjs";

const request = (source) => ({ source, foreground: "#dddddd", emPx: 16 });
const cells = (source, extra = {}) => ({
  ...request(source),
  mode: "display",
  cellWidthPx: 9,
  cellHeightPx: 18,
  maxColumns: 80,
  maxRows: 32,
  ...extra,
});
const sample = { data: "cG5n", widthPx: 1, heightPx: 1 }; // Accounting-only worker response, not a raster fixture.

async function waitFor(predicate, timeoutMs = 10_000) {
  const deadline = performance.now() + timeoutMs;
  while (!predicate()) {
    if (performance.now() > deadline) throw new Error("Math worker did not settle within the test deadline.");
    await pause(5);
  }
}

function cacheFor(t, onChange = () => {}, timeoutMs = 5000, limits) {
  const cache = new MathCache(onChange, timeoutMs, limits);
  t.after(() => cache.dispose());
  return cache;
}

// Keep the real Worker lifecycle, but control replies for queue/accounting tests.
// TS-private state is inspected only here; no production injection API is needed.
function controlled(t, onChange, limits) {
  const cache = cacheFor(t, onChange, undefined, limits);
  cache.prewarm();
  const worker = cache.worker;
  const messages = [];
  t.mock.method(worker, "postMessage", (message) => messages.push(message));
  const reply = (result = sample) => {
    const message = messages.shift();
    assert.ok(message, "a batch is outstanding");
    worker.emit("message", {
      type: "result",
      id: message.id,
      offset: 0,
      results: message.requests.map(() => ({ result })),
    });
  };
  return { cache, worker, messages, reply };
}

test("construction is lazy, prewarming is explicit/idempotent, and status measures actual jobs", async (t) => {
  let changes = 0;
  const cache = cacheFor(t, () => changes++);
  assert.equal(cache.status().workerStarts, 0);
  assert.equal(cache.status().lastJobMs, undefined);
  assert.equal(cache.get(request("x".repeat(8193))), undefined);
  assert.equal(cache.get({ ...request("x"), foreground: "url(https://example.com)" }), undefined);
  assert.equal(cache.status().workerStarts, 0);
  cache.prewarm();
  cache.prewarm();
  assert.equal(cache.status().workerStarts, 1);
  assert.equal(cache.status().pending, 0);
  const input = request(String.raw`\int_0^1 x^2\,dx`);
  const start = performance.now();
  assert.equal(cache.get(input), "waiting", "the first lookup never synchronously typesets");
  assert.equal(changes, 0);
  await waitFor(() => cache.status().pending === 0);
  const status = cache.status();
  assert.equal(status.completed, 1);
  assert.equal(status.failures, 0);
  assert.ok(Number.isFinite(status.lastJobMs) && status.lastJobMs >= 0);
  assert.ok(status.lastJobMs <= performance.now() - start + 1);
  assert.ok(cache.get(input)?.data);
  assert.equal(cache.status().lastJobMs, status.lastJobMs, "cache hits do not invent a new job latency");
  assert.equal(cache.status().pendingBytes, 0);
  t.diagnostic(`Prewarmed first-job round trip: ${status.lastJobMs.toFixed(1)} ms (includes any unfinished startup).`);
});

test("closed streaming inline/display formulas asynchronously upgrade without blocking append-only prose", async (t) => {
  const oldCaps = tui.getCapabilities();
  const oldCell = tui.getCellDimensions();
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
  tui.setCellDimensions({ widthPx: 9, heightPx: 18 });
  const writes = [];
  let changes = 0;
  const cache = cacheFor(t, () => changes++);
  const warmMath = t.mock.fn(() => cache.prewarm());
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => true,
    placeholders: () => true,
    foreground: () => "#dddddd",
    warmMath,
    math: (input) => cache.get(input),
    sequence: (value) => writes.push(value),
    warn: () => assert.fail("Unexpected host incompatibility"),
  });
  t.after(() => {
    adapter.dispose();
    tui.setCapabilities(oldCaps);
    tui.setCellDimensions(oldCell);
  });
  const markdown = (source) =>
    new tui.Markdown(source, 0, 0, plainTheme, undefined, {
      transform: (value) =>
        adapter.transform(value, { messageType: "assistant", isStreaming: true, availableWidth: 80 }),
    });
  markdown("Prose, $50 and `$x_i`").render(80);
  const graphics = tui.getCapabilities();
  // Pi shows a change in its next frame, never in the middle of one.
  await Promise.resolve();
  tui.setCapabilities({ ...graphics, images: null });
  markdown("$$\\frac{1}{2}").render(80);
  await Promise.resolve();
  tui.setCapabilities(graphics);
  assert.equal(cache.status().workerStarts, 0);
  markdown("Before $x_i").render(80);
  assert.equal(cache.status().workerStarts, 1, "Pi recognized an unfinished formula, but its source is not submitted");
  for (const open of ["$$\\frac{1}{2}", "```math\nx_i"]) {
    const before = warmMath.mock.callCount();
    markdown(open).render(80);
    assert.ok(warmMath.mock.callCount() > before, "each unfinished display form independently requests warmup");
  }
  assert.equal(cache.status().attempted, 0, "unclosed formulas must not enter the worker");
  const source = "Before $x_i$ after.\n\n$$\\frac{1}{2}$$";
  const component = markdown(source);
  assert.ok(component.render(80).every((line) => !line.includes("\u{10eeee}")));
  assert.equal(cache.status().pending, 2);
  assert.equal(writes.length, 0);
  assert.equal(changes, 0, "the render call returns before typesetting");
  let ticks = 0;
  const timer = setInterval(() => ticks++, 1);
  t.after(() => clearInterval(timer));
  await waitFor(() => cache.status().pending === 0);
  assert.ok(ticks > 0, "the UI event loop remains available while the typesetter loads and draws");
  assert.equal(cache.status().completed, 2);
  adapter.invalidate();
  component.invalidate();
  assert.ok(component.render(80).some((line) => line.includes("\u{10eeee}")));
  await Promise.resolve();
  assert.equal(writes.length, 2);
  markdown(source + "\n\nMore streamed text.").render(80);
  await Promise.resolve();
  assert.equal(cache.status().attempted, 2);
  assert.equal(writes.length, 2, "append-only redraws reuse rasters without retransmitting");
});

test("width/theme/cell-size changes reuse one warm geometry; timing is measured, not a flaky speed threshold", (t) => {
  const source = String.raw`\int_{0}^{17} e^{-x^2}\,dx+\frac{\sqrt{1+x}}{2}`;
  const before = geometryCacheStatus();
  const start = performance.now();
  const first = typesetCells(cells(source));
  const coldMs = performance.now() - start;
  const warmMs = [];
  for (let i = 0; i < 12; i++) {
    const start = performance.now();
    const result = typesetCells(
      cells(source, {
        maxColumns: 20 + i * 4,
        foreground: i % 2 ? "#123456" : "#dddddd",
        cellWidthPx: i % 2 ? 10 : 9,
        cellHeightPx: i % 2 ? 20 : 18,
      }),
    );
    warmMs.push(performance.now() - start);
    assert.ok(result.widthPx * result.heightPx <= 4_000_000);
    if (i % 2) assert.notEqual(result.data, first.data);
  }
  const after = geometryCacheStatus();
  assert.equal(after.typesets - before.typesets, 1);
  assert.equal(after.hits - before.hits, warmMs.length);
  warmMs.sort((a, b) => a - b);
  t.diagnostic(
    `Geometry miss + raster: ${coldMs.toFixed(2)} ms; 12 warm rerasterizations median: ${warmMs[6].toFixed(2)} ms.`,
  );
});

test("an evicted geometry is typeset again; what cannot be typeset is not tried again", async () => {
  const worker = await import("../../src/pictures/math-typeset.mjs?geometry-lru");
  const { limits } = worker.geometryCacheStatus(),
    wide = (i) => cells("x".repeat(600) + `+${i}`);
  let count = 0;
  while (worker.geometryCacheStatus().cached === count) {
    worker.typesetCells(wide(count++));
    worker.typesetCells(wide(0));
  }
  const { typesets, bytes } = worker.geometryCacheStatus();
  assert.ok(typesets === count && bytes <= limits.bytes, "the byte budget evicts before the entry budget");
  worker.typesetCells(wide(0));
  assert.equal(worker.geometryCacheStatus().typesets, count, "a recent one is still at hand");
  worker.typesetCells(wide(1));
  assert.equal(worker.geometryCacheStatus().typesets, count + 1);
  const bad = request(String.raw`\notconfiguredcachecommand`);
  assert.throws(() => worker.typesetSvg(bad));
  assert.throws(() => worker.typesetSvg({ ...bad, foreground: "#ffffff", emPx: 24 }));
  assert.throws(() => worker.typesetCells(cells("x".repeat(2000))), /SVG limit/u);
  assert.throws(() => worker.typesetCells(cells("x".repeat(limits.sourceChars + 1))));
  assert.equal(worker.geometryCacheStatus().typesets, count + 3, "an oversized source is rejected before the layout");
  // Short invalid expressions exercise the real parser failure path without allocating thousands of PNGs.
  for (let i = 0; i <= limits.failures; i++) assert.throws(() => worker.typesetSvg(request(`\\notconfigured%${i}`)));
  assert.equal(worker.geometryCacheStatus().failed, limits.failures);
  worker.typesetSvg(request("z"));
});

test("math admission charges active work and request bytes, deferring overflow without a tombstone", async (t) => {
  const small = controlled(t);
  const { limits } = small.cache.status();
  small.cache.get(request("x+0"));
  const capacity = limits.pendingWork / small.cache.status().pendingWork;
  for (let i = 1; i < capacity + 3; i++) small.cache.get(request(`x+${i}`));
  const full = small.cache.status();
  assert.equal(small.cache.get(request("x+0")), "waiting", "already admitted");
  assert.equal(small.cache.get(request("x+" + capacity)), "waiting", "waiting for room");
  assert.equal(full.pendingWork, limits.pendingWork);
  assert.equal(full.pending, capacity);
  assert.equal(full.attempted, capacity);
  assert.equal(full.deferred, 3);
  await Promise.resolve();
  assert.equal(small.messages.length, 1);
  assert.equal(small.messages[0].requests[0].source, "x+0", "the last one asked for");
  const first = small.messages[0].requests.length;
  small.reply();
  assert.equal(small.messages[0].requests[0].source, "x+" + (capacity - first));
  small.cache.get(request("x+" + capacity));
  assert.equal(small.cache.status().attempted, capacity + 1);

  const large = controlled(t);
  for (let i = 0; i < capacity; i++) large.cache.get(request("x%" + "a".repeat(8000) + i));
  const status = large.cache.status();
  assert.ok(status.pending > 1 && status.pending < capacity);
  assert.ok(status.pendingBytes <= limits.pendingBytes && status.pendingBytes > limits.pendingBytes - 17_000);
  assert.ok(status.pendingWork < limits.pendingWork);
  assert.equal(status.attempted, status.pending);
});

test("queued requests are immutable bounded snapshots; irrelevant/circular fields are not hashed or retained", async (t) => {
  const { cache, messages, reply } = controlled(t);
  const input = {
    ...request("x_i"),
    cells: { mode: "inline", cellWidthPx: 9, cellHeightPx: 18, maxColumns: 24, maxRows: 1 },
  };
  input.unrelated = input;
  cache.get(input);
  input.source = "mutated";
  input.cells.maxColumns = 1;
  await Promise.resolve();
  assert.equal(messages[0].requests[0].source, "x_i");
  assert.equal(messages[0].requests[0].cells.maxColumns, 24);
  assert.equal(messages[0].requests[0].unrelated, undefined);
  reply();
  assert.equal(cache.status().pendingBytes, 0);
});

test("evicted results are not typeset again by repaints, and new formulas always are, with bounded hashed bookkeeping", async (t) => {
  const { cache, reply } = controlled(t);
  const { limits } = cache.status();
  for (let i = 0; i < limits.attempts; i++) {
    cache.get(request(`x+${i}`));
    await Promise.resolve();
    reply();
    assert.deepEqual(cache.get(request(`x+${i}`)), sample);
  }
  const status = cache.status();
  assert.equal(status.completed, limits.attempts);
  assert.equal(status.cached, limits.cacheEntries);
  assert.equal(status.attempted, limits.attempts);
  assert.equal(cache.get(request("x+100")), undefined);
  assert.equal(cache.status().pending, 0, "eviction is not a retry");
  assert.equal(cache.get(request(`x+${limits.attempts}`)), "waiting");
  assert.equal(cache.status().pending, 1, "a long session goes on typesetting");
  assert.equal(cache.status().attempted, limits.attempts);
  await Promise.resolve();
  reply();
  assert.equal(cache.status().workerStarts, 1);
  const last = request(`x+${limits.attempts - 1}`);
  cache.get(last).widthPx = -1;
  assert.equal(cache.get(last).widthPx, 1, "returned images cannot corrupt cached geometry");
  assert.ok([...cache.backlog.attempted].every((key) => /^[a-f\d]{64}$/u.test(key)));
});

test("an evicted failed formula keeps its text while another answer is being typeset", async (t) => {
  const { cache, reply } = controlled(t, undefined, { cacheEntries: 1 });
  capabilities(t);
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => true,
    placeholders: () => true,
    foreground: () => "#dddddd",
    math: (request, visible) => cache.get(request, visible),
    warn: () => assert.fail("native fallback"),
  });
  t.after(() => adapter.dispose());
  const formula = new tui.Markdown("$$\\sqrt{x}$$", 0, 0, plainTheme);
  const draw = () => formula.render(60);
  draw();
  await Promise.resolve();
  reply(null);
  assert.equal(adapter.refreshWaiting(), 1);
  const settled = draw();
  assert.match(settled.join("\n"), /√/);
  assert.equal(adapter.refreshWaiting(), 0, "there is no worker result left for this answer");
  cache.get(request("a"));
  await Promise.resolve();
  reply();
  assert.equal(cache.get(request("b")), "waiting");
  formula.invalidate();
  assert.deepEqual(draw(), settled);
  assert.equal(adapter.refreshWaiting(), 0, "the other answer must not schedule this one");
});

test("status reports the effective budget used by a smaller cache", async () => {
  const cache = new MathCache(() => {}, 5000, { cacheEntries: 2, cacheBytes: 1024 });
  try {
    assert.equal(cache.status().limits.cacheEntries, 2);
    assert.equal(cache.status().limits.cacheBytes, 1024);
  } finally {
    await cache.dispose();
  }
});

test("PNG cache byte budget evicts independently of entry count", async (t) => {
  const { cache, reply } = controlled(t);
  for (let i = 0; i < 20; i++) {
    cache.get(request(`x+${i}`));
    await Promise.resolve();
    reply({ ...sample, data: "A".repeat(1_000_000) });
    assert.equal(cache.get(request(`x+${i}`)).data.length, 1_000_000);
  }
  assert.equal(cache.status().cached, 16);
  assert.equal(cache.status().cachedBytes, 16_000_000);
  assert.equal(cache.get(request("x+0")), undefined);
  assert.equal(cache.status().pending, 0);
});

for (const disposeDuringRetirement of [false, true]) {
  test(`timeout retirement waits for termination before ${disposeDuringRetirement ? "disposal (no respawn)" : "replacement (no overlap)"}`, async (t) => {
    const cache = new MathCache(() => {}, 10);
    cache.prewarm();
    const worker = cache.worker;
    const terminate = worker.terminate.bind(worker);
    let release;
    const retirement = new Promise((resolve) => {
      release = resolve;
    });
    const blockedTermination = t.mock.method(worker, "terminate", () => retirement);
    t.mock.method(worker, "postMessage", () => {});
    t.after(async () => {
      blockedTermination.mock.restore();
      cache.dispose();
      await terminate();
      release(0);
      await waitFor(() => !cache.status().retiring);
    });
    cache.get(request("x+1"));
    await Promise.resolve();
    const oldId = cache.active.id;
    cache.get(request("x+2"));
    await waitFor(() => cache.status().timeouts === 1);
    assert.equal(cache.status().retiring, true);
    assert.equal(cache.status().pending, 1);
    for (let i = 0; i < 20; i++) {
      cache.prewarm();
      cache.get(request("x+2"));
    }
    // Even late success/error/exit notifications cannot finish the next job or
    // clear the retirement barrier while terminate() is still unresolved.
    worker.emit("message", { type: "result", id: oldId, offset: 0, results: [{ result: sample }] });
    worker.emit("error", new Error("Synthetic late worker error"));
    worker.emit("exit", 1);
    await pause(20);
    assert.equal(cache.status().workerStarts, 1);
    assert.equal(cache.status().completed, 0);
    assert.equal(cache.status().failures, 1);
    assert.notEqual(worker.threadId, -1, "the old thread really is still alive");
    if (disposeDuringRetirement) cache.dispose();
    else cache.timeoutMs = 5000; // Allow the replacement's real startup.
    await terminate();
    assert.equal(cache.status().workerStarts, 1, "even exit does not bypass the unresolved termination promise");
    release(0);
    await waitFor(() => !cache.status().retiring && cache.status().pending === 0);
    assert.equal(worker.threadId, -1);
    assert.equal(cache.status().workerStarts, disposeDuringRetirement ? 1 : 2);
    assert.equal(cache.status().completed, disposeDuringRetirement ? 0 : 1);
  });
}

test("repeated real startup timeouts trip a bounded circuit breaker instead of a respawn storm", async (t) => {
  const cache = cacheFor(t, () => {}, 1);
  for (let i = 0; i < 10; i++) cache.get(request(`x+${i}`));
  await waitFor(() => cache.status().disabled && !cache.status().retiring);
  const status = cache.status();
  assert.equal(status.workerStarts, status.limits.consecutiveTimeouts);
  assert.equal(status.timeouts, status.limits.consecutiveTimeouts);
  assert.equal(status.failures, 10);
  assert.equal(status.pending, 0);
  assert.equal(status.pendingBytes, 0);
  for (let i = 0; i < 50; i++) {
    cache.prewarm();
    cache.get(request(`y+${i}`));
  }
  assert.equal(cache.status().workerStarts, status.workerStarts);
});

test("broken workers drain the backlog once and stay disabled despite repaints or throwing callbacks", async (t) => {
  const { cache, worker } = controlled(t, () => {
    throw new Error("Synthetic repaint failure");
  });
  for (let i = 0; i < 3; i++) cache.get(request(`x+${i}`));
  worker.emit("error", new Error("Synthetic missing installation"));
  await waitFor(() => !cache.status().retiring);
  assert.equal(cache.status().disabled, true);
  assert.equal(cache.status().failures, 3);
  assert.equal(cache.status().pendingBytes, 0);
  for (let i = 0; i < 100; i++) {
    cache.prewarm();
    cache.get(request(`z+${i}`));
  }
  assert.equal(cache.status().workerStarts, 1);
  assert.equal(cache.status().pending, 0);
});

test("synchronous postMessage failures are contained and do not strand pending jobs", async (t) => {
  const { cache, worker } = controlled(t);
  t.mock.method(worker, "postMessage", () => {
    throw new Error("Synthetic failed send");
  });
  assert.doesNotThrow(() => cache.get(request("x")));
  await Promise.resolve();
  assert.equal(cache.status().disabled, true);
  assert.equal(cache.status().failures, 1);
  assert.equal(cache.status().pending, 0);
  assert.equal(cache.status().pendingBytes, 0);
});

test("failed termination disables replacements when the old worker cannot be confirmed dead", async (t) => {
  const cache = new MathCache(() => {});
  cache.prewarm();
  const worker = cache.worker;
  t.mock.method(worker, "postMessage", () => {});
  const terminate = worker.terminate.bind(worker);
  const failedTermination = t.mock.method(worker, "terminate", () =>
    Promise.reject(new Error("Synthetic failed termination")),
  );
  t.after(async () => {
    failedTermination.mock.restore();
    await terminate();
  });
  cache.timeoutMs = 5;
  cache.get(request("x"));
  cache.get(request("y"));
  await waitFor(() => cache.status().disabled && !cache.status().retiring);
  await assert.rejects(cache.dispose(), /Synthetic failed termination/);
  assert.equal(cache.status().workerStarts, 1);
  assert.equal(cache.status().pending, 0);
  cache.prewarm();
  assert.equal(cache.status().workerStarts, 1);
});

test("disposing active/backlogged work is idempotent, clears budgets, and ignores late events", async (t) => {
  let changed = 0;
  const { cache, worker, messages } = controlled(t, () => changed++);
  for (let i = 0; i < 4; i++) cache.get(request(`x+${i}`));
  await Promise.resolve();
  const id = messages[0].id;
  cache.dispose();
  cache.dispose();
  worker.emit("message", { type: "result", id, offset: 0, results: [{ result: sample }] });
  worker.emit("error", new Error("Synthetic stale worker error"));
  cache.prewarm();
  assert.equal(cache.get(request("x+5")), undefined);
  await waitFor(() => !cache.status().retiring);
  assert.equal(changed, 0);
  assert.equal(cache.status().pending, 0);
  assert.equal(cache.status().pendingBytes, 0);
  assert.equal(cache.status().cachedBytes, 0);
  assert.equal(cache.status().attempted, 0);
  assert.equal(cache.status().workerStarts, 1);
  assert.equal(cache.status().disposed, true);
});

test("a static transcript exceeding the image cache settles without repaint/eviction loops", async (t) => {
  const oldCaps = tui.getCapabilities();
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
  let paints = 0;
  let resolveDone, rejectDone;
  const done = new Promise((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  const timer = setTimeout(() => rejectDone(new Error("Rendering did not settle")), 15_000);
  const cache = new MathCache(
    () => {
      if (++paints > 40) {
        rejectDone(new Error("Unbounded repaint cycle"));
        return;
      }
      paint();
      if (cache.status().pending === 0) resolveDone();
    },
    5000,
    { cacheEntries: 8 },
  );
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => true,
    foreground: () => "#ffffff",
    placeholders: () => true,
    sequence: () => {},
    math: (request) => cache.get(request),
    warn: () => rejectDone(new Error("Unexpected native fallback")),
  });
  t.after(() => {
    clearTimeout(timer);
    cache.dispose();
    adapter.dispose();
    tui.setCapabilities(oldCaps);
  });
  const components = Array.from(
    { length: 12 },
    (_, i) =>
      new tui.Markdown(`$x_{${i}}^2$`, 0, 0, plainTheme, undefined, {
        transform: (source, availableWidth) =>
          adapter.transform(source, { messageType: "assistant", isStreaming: false, availableWidth }),
      }),
  );
  function paint() {
    adapter.invalidate();
    for (const component of components) {
      component.invalidate();
      component.render(80);
    }
  }
  paint();
  await done;
  assert.equal(cache.status().completed, 12);
  assert.equal(cache.status().cached, 8);
  const settled = { ...cache.status(), paints };
  for (let i = 0; i < 5; i++) paint();
  await pause(150);
  assert.deepEqual({ ...cache.status(), paints }, settled);
});

test("timed-out jobs terminate, settle, and are not retried by repeated rendering", async (t) => {
  let wake;
  const done = new Promise((resolve) => {
    wake = resolve;
  });
  const keepAlive = setTimeout(() => wake(), 2000);
  const cache = new MathCache(wake, 1);
  t.after(() => {
    clearTimeout(keepAlive);
    cache.dispose();
  });
  const request = { source: "x^2", foreground: "#ffffff", emPx: 16 };
  cache.get(request);
  await done;
  assert.equal(cache.status().failures, 1);
  assert.equal(cache.status().pending, 0);
  for (let i = 0; i < 5; i++) assert.equal(cache.get(request), undefined);
  assert.equal(cache.status().pending, 0);
});

test("formulas evicted from the cache are typeset again after the terminal changes", async (t) => {
  const cache = new MathCache(() => {}, 5000, { cacheEntries: 2 });
  t.after(async () => {
    cache.dispose();
    await waitFor(() => !cache.status().retiring);
  });
  const sources = ["a^2", "b^2", "c^2"];
  for (const source of sources) {
    cache.get(request(source));
    await waitFor(() => cache.status().pending === 0);
    assert.ok(cache.get(request(source))?.data);
  }
  assert.equal(cache.status().cached, 2);
  assert.equal(cache.get(request("a^2")), undefined);
  assert.equal(cache.status().pending, 0, "an evicted formula is not requeued by repaints");
  cache.readmit();
  assert.equal(cache.get(request("a^2")), "waiting");
  assert.equal(cache.status().pending, 1, "a new terminal environment gives evicted formulas another attempt");
  await waitFor(() => cache.status().pending === 0);
  assert.ok(cache.get(request("a^2")));
});

test("the renderer reports a terminal change so math caches can readmit formulas", async (t) => {
  const oldCell = tui.getCellDimensions();
  t.after(() => tui.setCellDimensions(oldCell));
  let changes = 0;
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => false,
    placeholders: () => false,
    foreground: () => "#ffffff",
    math: () => undefined,
    warn: () => {},
    environmentChanged: () => changes++,
  });
  t.after(() => adapter.dispose());
  const markdown = new tui.Markdown("$x^2$", 0, 0, plainTheme);
  markdown.render(40);
  const settled = changes;
  await Promise.resolve();
  markdown.render(40);
  assert.equal(changes, settled, "an unchanged terminal is not a change");
  await Promise.resolve();
  tui.setCellDimensions({ widthPx: oldCell.widthPx + 1, heightPx: oldCell.heightPx + 2 });
  markdown.render(40);
  assert.equal(changes, settled + 1);
});
