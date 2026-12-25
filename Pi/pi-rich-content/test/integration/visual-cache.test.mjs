import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { VisualCache, VISUAL_LIMITS } from "../../src/pictures/visual-cache.ts";
import { cameraGeometry } from "../../src/pictures/visual-geometry.mjs";
import { authorizedRaster, rasterFrame, visualRequest } from "../../src/pictures/visual-raster.mjs";
import { request, uri, png, jpeg, gif, webp, pixelsOfFrame, noisePng } from "../support/visual-fixtures.mjs";

export async function until(predicate, timeout = 20_000) {
  const end = Date.now() + timeout;
  while (!predicate()) {
    assert.ok(Date.now() < end, "Visual operation exceeded the test deadline.");
    await delay(5);
  }
}
class FakeWorker extends EventEmitter {
  messages = [];
  terminated = 0;
  stdout = { resume() {} };
  stderr = { resume() {} };
  unref() {}
  postMessage(message) {
    this.messages.push(structuredClone(message));
  }
  terminate() {
    this.terminated++;
    this.emit("exit", 0);
    return Promise.resolve(0);
  }
  result(frame, id = this.messages.findLast((m) => m.type === "render").id) {
    this.emit("message", { type: "result", id, offset: 0, results: [{ result: frame }] });
  }
  closed() {
    this.emit("message", { type: "shutdown" });
  }
}
function fakeCache(t, options = {}) {
  const workers = [];
  const cache = new VisualCache({
    onChange() {},
    shutdownMs: 5,
    createWorker: () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
    ...options,
  });
  t.after(() => cache.dispose());
  return { cache, workers };
}
const imageRequest = (options = {}) => request(uri(png()), { kind: "image", ...options });
const frame = (input) => rasterFrame(input);
async function settle(cache, input) {
  cache.get(input);
  await until(() => !cache.status().pending);
  return cache.get(input);
}

test("factory/status are memory-only; synchronous hashed lookup snapshots and deduplicates", async (t) => {
  let changes = 0;
  const { cache, workers } = fakeCache(t, { onChange: () => changes++ });
  assert.equal(workers.length, 0);
  assert.equal(cache.status().worker, false);
  const input = imageRequest();
  const original = structuredClone(input);
  const first = cache.get(input);
  assert.equal(first.state, "loading");
  assert.match(first.key, /^[\da-f]{64}$/);
  assert.equal(cache.get({ ...input, zoom: 1, centerX: 0.5, centerY: 0.5, theme: "light" }).key, first.key);
  input.source = "mutated";
  assert.equal(cache.status().pending, 1);
  assert.equal(workers.length, 1);
  workers[0].result(frame(original));
  const ready = cache.get(original);
  assert.equal(ready.state, "ready");
  assert.equal(ready.key, first.key);
  assert.equal(changes, 1);
  ready.frame.view.naturalWidth = 9999;
  ready.frame.thumbnail.pixels.fill(0);
  ready.frame.data = "";
  assert.equal(cache.get(original).frame.view.naturalWidth, 100, "Returned snapshots cannot corrupt cache accounting.");
  assert.equal(cache.status().completed, 1);
  assert.ok(!JSON.stringify(cache.status()).includes("base64"));
});

test("interactive wheel bursts admit only the latest camera after the active frame", (t) => {
  const { cache, workers } = fakeCache(t);
  const first = imageRequest();
  cache.getLatest(first);
  for (let i = 2; i < 50; i++) assert.equal(cache.getLatest({ ...first, zoom: i }).state, "loading");
  assert.equal(cache.status().pending, 1);
  assert.equal(cache.status().negative, 0);
  workers[0].result(frame(first));
  const last = { ...first, zoom: 49 };
  const loading = cache.getLatest(last);
  assert.equal(workers[0].messages.filter((message) => message.type === "render").length, 2);
  workers[0].result(frame(last));
  assert.equal(cache.getLatest(last).key, loading.key);
  assert.equal(cache.getLatest(last).state, "ready");
});

test("zoomed transparent crops are valid camera views, not source/decoder failures", () => {
  const source = uri(png(100, 100, '<rect width="10" height="10" fill="red"/>'));
  const rendered = rasterFrame(
    imageRequest({ source, widthPx: 400, heightPx: 400, zoom: 4, centerX: 0.75, centerY: 0.75 }),
  );
  assert.equal(rendered.view.zoom, 4);
  assert.ok(rendered.thumbnail.pixels.every((value) => value === 0));
});

test("invalid geometry/source is rejected without a worker; defaults clamp consistently", (t) => {
  const { cache, workers } = fakeCache(t);
  for (const bad of [
    null,
    {},
    imageRequest({ source: "/tmp/private.png" }),
    imageRequest({ source: "https://example.invalid/x" }),
    request("a".repeat(64_001)),
    request(""),
    request("flowchart LR\nA-->B", { widthPx: 4097 }),
    request("flowchart LR\nA-->B", { widthPx: 2048, heightPx: 2048 }),
    request("flowchart LR", { zoom: NaN }),
    imageRequest({ source: "data:image/svg+xml;base64,PHN2Zy8+" }),
    imageRequest({ columns: 241 }),
    imageRequest({ rows: 101 }),
  ]) {
    const result = cache.get(bad);
    assert.equal(result.state, "error");
    assert.match(result.key, /^[\da-f]{64}$/);
    assert.match(result.message, /source is empty, too large or of an unknown kind/);
  }
  assert.equal(workers.length, 0);
  assert.equal(
    cache.get(imageRequest({ zoom: 9000, centerX: 2 })).key,
    cache.get(imageRequest({ zoom: 4096, centerX: 1 })).key,
  );
});

test("a full queue means waiting, not failure, by jobs and by UTF-16 request bytes, including active work", (t) => {
  const { cache, workers } = fakeCache(t);
  for (let i = 0; i < 8; i++) assert.equal(cache.get(imageRequest({ centerX: i / 8 })).state, "loading");
  assert.equal(workers[0].messages.filter((m) => m.type === "render").length, 1);
  assert.equal(cache.status().pending, 8);
  assert.equal(cache.get(imageRequest({ centerX: 1 })).state, "loading");
  assert.equal(cache.status().pending, 8, "it is not taken yet");
  const queued = imageRequest({ centerX: 0 });
  workers[0].result(frame(queued));
  assert.equal(workers[0].messages.filter((m) => m.type === "render").length, 2);
  assert.equal(cache.status().pending, 7);
  cache.get(imageRequest({ centerX: 1 }));
  assert.equal(cache.status().pending, 8, "and taken when there is a place");
  cache.clear();
  const huge = "data:image/png;base64," + "A".repeat(4 * Math.ceil((8 * 1024 * 1024) / 3));
  assert.equal(cache.get(imageRequest({ source: huge })).state, "loading");
  assert.equal(cache.get(imageRequest({ source: huge, zoom: 2 })).state, "loading");
  assert.equal(cache.status().pending, 1);
  assert.ok(cache.status().pendingBytes <= VISUAL_LIMITS.pendingBytes);
});

test("bounded finite negative cache expires, and malformed worker frames are rejected", async (t) => {
  let now = 100;
  const { cache, workers } = fakeCache(t, { now: () => now, negativeMs: 30 });
  const input = imageRequest();
  cache.get(input);
  workers[0].result({ ...frame(input), widthPx: 999 });
  assert.equal(cache.get(input).state, "error");
  assert.equal(cache.status().failures, 1);
  assert.equal(workers[0].messages.length, 1);
  now += 31;
  assert.equal(cache.get(input).state, "loading");
  const invalid = frame(input);
  invalid.view.naturalWidth = 200;
  workers[0].result(invalid);
  assert.equal(cache.get(input).state, "error");
  for (let i = 0; i < 150; i++) {
    cache.get(imageRequest({ centerX: i / 200 }));
    if (cache.status().active) workers[0].result();
  }
  assert.ok(cache.status().negative <= 128);
});

test("completed image LRU is bounded by entry count and conservative encoded/RGBA bytes", (t) => {
  const { cache, workers } = fakeCache(t);
  const original = imageRequest();
  const rendered = frame(original);
  for (let i = 0; i < 70; i++) {
    const input = { ...original, centerX: i / 100 };
    cache.get(input);
    workers[0].result({
      ...rendered,
      view: cameraGeometry(100, 60, input.widthPx, input.heightPx, 1, input.centerX, 0.5),
    });
  }
  assert.equal(cache.status().cached, 64);
  assert.ok(cache.status().cachedBytes <= VISUAL_LIMITS.cacheBytes);
  assert.equal(cache.get({ ...original, centerX: 0 }).state, "loading", "an evicted drawing is made again");
});

test("completed byte budget evicts before the entry-count limit", (t) => {
  const { cache, workers } = fakeCache(t);
  const input = imageRequest({ source: uri(noisePng()), widthPx: 512, heightPx: 256 });
  const rendered = frame(input);
  const bytes = rendered.data.length * 2 + rendered.thumbnail.pixels.byteLength;
  assert.ok(bytes > 1_000_000);
  for (let i = 0; i < 20; i++) {
    cache.get({ ...input, centerX: i / 20 });
    workers[0].result(rendered);
  }
  assert.equal(cache.status().cached, Math.floor(VISUAL_LIMITS.cacheBytes / bytes));
  assert.ok(cache.status().cached < VISUAL_LIMITS.cacheEntries);
  assert.ok(cache.status().cachedBytes <= VISUAL_LIMITS.cacheBytes);
});

test("clear cancels queued work and stale results; retirement prevents overlapping workers", async (t) => {
  const { cache, workers } = fakeCache(t, { shutdownMs: 100 });
  const input = imageRequest();
  cache.get(input);
  cache.get({ ...input, zoom: 2 });
  const oldId = workers[0].messages[0].id;
  cache.clear();
  assert.equal(cache.status().pending, 0);
  assert.equal(cache.get(input).state, "loading");
  assert.equal(workers.length, 1);
  workers[0].result(frame(input), oldId);
  assert.equal(cache.status().cached, 0);
  await delay(1);
  workers[0].closed();
  await until(() => workers.length === 2);
  assert.equal(workers[0].terminated, 1);
  workers[1].result(frame(input));
  assert.equal(cache.get(input).state, "ready");
  await cache.dispose();
  assert.equal(cache.get(input).state, "error");
  assert.equal(cache.status().cached, 0);
});

test("parent watchdog kills only independently identified owned browser PID before thread termination", async (t) => {
  const calls = [];
  let live = true;
  const { cache, workers } = fakeCache(t, {
    renderMs: 25,
    identifyBrowser: async (pid) => {
      calls.push(["inspect", pid]);
      return live ? "owned-start" : undefined;
    },
    killBrowser: (pid) => {
      calls.push(["kill", pid]);
      live = false;
    },
    removeProfile: async () => {
      calls.push(["cleanup"]);
    },
  });
  cache.get(imageRequest());
  workers[0].emit("message", {
    type: "browser-started",
    pid: 12345,
    profile: join(tmpdir(), "pi-rich-visual-Synthetic"),
  });
  await until(() => workers[0].terminated === 1);
  assert.deepEqual(
    calls.filter((c) => c[0] === "kill"),
    [["kill", 12345]],
  );
  assert.equal(cache.status().timeouts, 1);
  assert.ok(calls.findIndex((c) => c[0] === "cleanup") > calls.findIndex((c) => c[0] === "kill"));
  assert.equal(workers[0].messages.find((m) => m.type === "browser-owned").ok, true);
});

test("PID reuse never signals another process, and clean browser shutdown needs no watchdog kill", async (t) => {
  for (const reused of [false, true]) {
    let identity = "original";
    let kills = 0;
    const { cache, workers } = fakeCache(t, {
      identifyBrowser: async () => identity,
      killBrowser: () => {
        kills++;
      },
      removeProfile: async () => {},
    });
    cache.get(imageRequest());
    workers[0].emit("message", {
      type: "browser-started",
      pid: 12345,
      profile: join(tmpdir(), "pi-rich-visual-Synthetic"),
    });
    await delay(1);
    if (reused) identity = "different-start";
    else workers[0].emit("message", { type: "browser-stopped", pid: 12345 });
    const disposed = cache.dispose();
    workers[0].closed();
    await disposed;
    assert.equal(kills, 0);
    assert.equal(workers[0].terminated, 1);
  }
});

test("unavailable PID identity fails closed, reports cleanup failure and drains queued jobs", async (t) => {
  let available = true,
    signals = 0;
  const { cache, workers } = fakeCache(t, {
    renderMs: 25,
    identifyBrowser: async () => {
      if (!available) throw new Error("Unavailable");
      return "owned";
    },
    killBrowser: () => signals++,
    removeProfile: async () => {},
  });
  cache.get(imageRequest());
  cache.get(imageRequest({ zoom: 2 }));
  workers[0].emit("message", {
    type: "browser-started",
    pid: 12345,
    profile: join(tmpdir(), "pi-rich-visual-Synthetic"),
  });
  await delay(1);
  available = false;
  await until(() => cache.status().cleanupFailures === 1);
  assert.equal(signals, 0);
  assert.equal(workers[0].terminated, 0);
  assert.equal(cache.status().disabled, true);
  assert.equal(cache.status().unclosedBrowser, true);
  assert.equal(cache.status().pending, 0);
  await assert.rejects(cache.dispose(), { message: "Visual browser cleanup could not be verified." });
  workers[0].emit("message", { type: "browser-stopped", pid: 12345 });
  workers[0].closed();
});

test("three unresponsive workers disable restarts and discard all pending bytes", async (t) => {
  const { cache, workers } = fakeCache(t, { renderMs: 10 });
  for (let i = 0; i < 4; i++) cache.get(imageRequest({ zoom: i + 1 }));
  await until(() => cache.status().disabled);
  assert.equal(cache.status().timeouts, 3);
  assert.equal(cache.status().pending, 0);
  assert.equal(cache.status().pendingBytes, 0);
  assert.equal(workers.length, 3);
});

test("actual worker PNG/JPEG/GIF paths render without launching Chrome, using original source camera", async (t) => {
  const cache = new VisualCache({ onChange() {} });
  t.after(() => cache.dispose());
  for (const [bytes, mime] of [
    [png(300, 50), "png"],
    [jpeg(), "jpeg"],
    [gif, "gif"],
  ]) {
    const input = imageRequest({ source: uri(bytes, mime), zoom: 2, centerX: 0.8 });
    const ready = await settle(cache, input);
    assert.equal(ready.state, "ready");
    const source = authorizedRaster(input.source);
    assert.deepEqual(
      ready.frame.view,
      cameraGeometry(source.widthPx, source.heightPx, input.widthPx, input.heightPx, 2, 0.8, 0.5),
    );
    assert.equal(cache.status().browser, false);
    assert.ok(ready.frame.data.length <= 2_666_668);
  }
});

test("canonical raster handoff rejects URLs, noncanonical base64, oversized frames, APNG and animated WebP", () => {
  const oversize = Buffer.from(png());
  oversize.writeUInt32BE(8193, 16);
  const apng = Buffer.from(png());
  apng.write("acTL", 12, "ascii");
  const animated = Buffer.alloc(30);
  animated.write("RIFF", 0);
  animated.writeUInt32LE(22, 4);
  animated.write("WEBPVP8X", 8);
  animated.writeUInt32LE(10, 16);
  animated[20] = 2;
  for (const source of [
    "/tmp/image.png",
    "https://example.invalid/image.png",
    uri(oversize),
    uri(apng),
    uri(animated, "webp"),
    "data:image/png;base64,AB==",
    uri(Buffer.alloc(8 * 1024 * 1024 + 1)),
    "data:image/png;base64,A===",
  ]) {
    assert.throws(() => authorizedRaster(source));
  }
  assert.equal(authorizedRaster(uri(webp, "webp")).widthPx, 1);
  const twoFrames = Buffer.concat([gif.subarray(0, -1), gif.subarray(19)]);
  assert.deepEqual(authorizedRaster(uri(twoFrames, "gif")).bytes, gif, "Only the first GIF frame is retained.");
  assert.throws(() => visualRequest(imageRequest({ heightPx: Infinity })));
});

test("raster zoom rerenders full-resolution pixels; thumbnail grid scales both axes uniformly", () => {
  const stripes = Array.from(
    { length: 1024 },
    (_, i) => `<rect x="${i}" width="1" height="64" fill="${i % 2 ? "blue" : "red"}"/>`,
  ).join("");
  const input = imageRequest({
    source: uri(png(1024, 64, stripes)),
    widthPx: 256,
    heightPx: 64,
    columns: 128,
    rows: 50,
    zoom: 4,
  });
  const result = rasterFrame(input);
  assert.equal(result.view.scale, 1);
  assert.equal(result.view.naturalWidth, 1024);
  assert.equal(result.thumbnail.widthPx, 51);
  assert.equal(result.thumbnail.heightPx, 40);
  const pixels = pixelsOfFrame(result);
  for (let x = 20; x < 40; x++) {
    assert.deepEqual(
      [...pixels.subarray((32 * 256 + x) * 4, (32 * 256 + x) * 4 + 4)],
      x % 2 ? [0, 0, 255, 255] : [255, 0, 0, 255],
      "Zoom retains single-source-pixel detail.",
    );
  }
  assert.notEqual(result.data, rasterFrame({ ...input, zoom: 1 }).data);
});
