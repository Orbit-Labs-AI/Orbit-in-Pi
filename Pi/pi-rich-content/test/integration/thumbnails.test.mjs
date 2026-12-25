import assert from "node:assert/strict";
import dns from "node:dns";
import dnsPromises from "node:dns/promises";
import { once } from "node:events";
import fsPromises, { mkdtemp, mkdir, open, readFile, rm, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL, fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { Resvg } from "@resvg/resvg-js";
import { ThumbnailCache } from "../../src/pictures/thumbnail-cache.ts";
import { renderThumbnail } from "../../src/pictures/thumbnails.ts";
import { tui } from "../support/host.mjs";

const cwd = fileURLToPath(new URL("../../", import.meta.url));
const demo = await readFile(new URL("../../assets/demo.png", import.meta.url));
const uri = (bytes, mime = "png") => `data:image/${mime};base64,${bytes.toString("base64")}`;
const dimensions = (base64, mime) => tui.getImageDimensions(base64, mime) ?? undefined;
const colors = {
  foreground: (r, g, b) => `\x1b[38;2;${r};${g};${b}m`,
  background: (r, g, b) => `\x1b[48;2;${r};${g};${b}m`,
};
const strip = (value) => value.replace(/\x1b\[[\d;]*m/g, "");
const reset = "\x1b[39m\x1b[49m";

function png(width, height, content = `<rect width="100%" height="100%" fill="#e04020"/>`) {
  return new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${content}</svg>`, {
    font: { loadSystemFonts: false },
    logLevel: "off",
  })
    .render()
    .asPng();
}

// Synthetic one-pixel grayscale baseline JPEG: zero DCT coefficients, with
// minimal DC/AC Huffman tables. No external encoder or downloaded fixture.
function jpeg() {
  const segment = (marker, body) =>
    Buffer.concat([Buffer.from([255, marker, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
  const huffman = (id) => Buffer.from([id, 1, ...Array(15).fill(0), 0]);
  return Buffer.concat([
    Buffer.from([255, 216]),
    segment(0xdb, Buffer.from([0, ...Array(64).fill(1)])),
    segment(0xc0, Buffer.from([8, 0, 1, 0, 1, 1, 1, 0x11, 0])),
    segment(0xc4, Buffer.concat([huffman(0), huffman(0x10)])),
    segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.from([0x3f, 255, 217]),
  ]);
}

const gif = Buffer.concat([
  Buffer.from("GIF89a"),
  Buffer.from([1, 0, 1, 0, 0x80, 0, 0]),
  Buffer.from([255, 0, 0, 0, 0, 0]),
  Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0, 0x3b]),
]);
const webp = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");

function cacheFor(t, options = {}) {
  const cache = new ThumbnailCache({ cwd, dimensions, onChange: () => {}, ...options });
  t.after(() => cache.dispose());
  return cache;
}

async function until(predicate, timeout = 8000) {
  const end = Date.now() + timeout;
  while (!predicate()) {
    assert.ok(Date.now() < end, "Thumbnail work did not settle before the test deadline");
    await delay(5);
  }
}
const idle = (cache) => until(() => cache.status().pending === 0);
async function thumbnail(cache, href, columns = 64, aspect = 1) {
  cache.get(href, columns, aspect);
  await idle(cache);
  return cache.get(href, columns, aspect);
}
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "pi-thumbnail-test-"));
  const cwd = join(root, "project");
  await mkdir(cwd);
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, cwd };
}

function checkShape(result, columns, rows) {
  assert.ok(result, "Expected actual worker pixels");
  assert.equal(result.widthPx, columns);
  assert.equal(result.heightPx, rows);
  assert.equal(result.columns, columns);
  assert.equal(result.rows, Math.ceil(rows / 2));
  assert.ok(result.pixels instanceof Uint8Array);
  assert.equal(result.pixels.length, columns * rows * 4);
  assert.ok(result.pixels.some((value, i) => i % 4 === 3 && value > 0));
}

test("lazy synchronous cache returns actual local demo pixels, deduplicates, and notifies once", async (t) => {
  let changes = 0;
  let headers = 0;
  const cache = cacheFor(t, {
    onChange: () => changes++,
    dimensions: (...args) => {
      headers++;
      return dimensions(...args);
    },
  });
  assert.equal(cache.worker, undefined);
  assert.equal(cache.get("assets/demo.png", 100), undefined);
  assert.equal(cache.get("assets/demo.png", 64), undefined);
  assert.equal(headers, 0, "Header work must not run inside get()");
  assert.equal(cache.status().pending, 1);
  await idle(cache);
  const result = cache.get("assets/demo.png", 64);
  checkShape(result, 64, 20);
  assert.strictEqual(cache.get("assets/demo.png", 100), result);
  assert.equal(headers, 1);
  assert.equal(changes, 1);
  assert.deepEqual(cache.status(), { pending: 0, cached: 1, completed: 1, failures: 0 });
  const lines = renderThumbnail(result, colors);
  assert.equal(lines.length, 10);
  assert.ok(lines.every((line) => strip(line).length === 64 && line.endsWith(reset)));
  assert.ok(
    lines.every((line) => !/\x1b(?:_|\])/.test(line)),
    "No image protocol sequences",
  );
});

test("embedded PNG, JPEG, and GIF decode in the worker; unsupported WebP remains a reference", async (t) => {
  const cache = cacheFor(t);
  checkShape(await thumbnail(cache, uri(png(3, 3))), 3, 3);
  const gray = await thumbnail(cache, uri(jpeg(), "jpeg"));
  checkShape(gray, 1, 1);
  assert.deepEqual([...gray.pixels], [128, 128, 128, 255]);
  const red = await thumbnail(cache, uri(gif, "gif"));
  checkShape(red, 1, 1);
  assert.deepEqual([...red.pixels], [255, 0, 0, 255]);
  // The installed resvg version has no WebP raster decoder. Do not replace a
  // useful reference with its silently omitted, entirely transparent output.
  assert.equal(await thumbnail(cache, uri(webp, "webp")), undefined);
  assert.equal(cache.status().failures, 1);
});

test("downsampling respects viewport, 64x40 cap, physical cell aspect, odd heights, and tiny rasters", async (t) => {
  const cache = cacheFor(t);
  for (const [width, height, columns, aspect, expectedWidth, expectedHeight] of [
    [320, 160, 200, 1, 64, 32],
    [100, 1000, 64, 1, 4, 40],
    [1000, 10, 64, 1, 64, 1],
    [200, 200, 64, 2, 20, 40],
    [200, 200, 64, 0.5, 64, 32],
    [200, 200, 13, 1, 13, 13],
    [3, 3, 64, 1, 3, 3],
    [2, 3, 64, 2, 1, 3],
    [2, 3, 64, 0.5, 2, 2],
    [8192, 1, 64, 1, 64, 1],
    [2000, 2000, 64, 1, 40, 40],
  ]) {
    const result = await thumbnail(cache, uri(png(width, height)), columns, aspect);
    checkShape(result, expectedWidth, expectedHeight);
    assert.ok(result.widthPx <= width && result.heightPx <= height, "Never upscale either axis");
  }
  assert.equal(cache.status().failures, 0);
});

test("worker RGBA retains transparency, unpremultiplies partial alpha, and leaves the odd row unpadded", async (t) => {
  const source = png(
    3,
    3,
    '<rect width="1" height="1" fill="rgba(200,100,50,0.5)"/><rect y="1" width="1" height="1" fill="blue"/><rect x="1" y="2" width="1" height="1" fill="lime"/>',
  );
  const cache = cacheFor(t);
  const result = await thumbnail(cache, uri(source));
  checkShape(result, 3, 3);
  const [r, g, b, a] = result.pixels;
  assert.ok(Math.abs(r - 200) <= 2 && Math.abs(g - 100) <= 2 && Math.abs(b - 50) <= 2);
  assert.ok(a >= 126 && a <= 128);
  assert.deepEqual([...result.pixels.subarray(4, 8)], [0, 0, 0, 0]);
  assert.deepEqual([...result.pixels.subarray(28, 32)], [0, 255, 0, 255]);
  const lines = renderThumbnail(result, colors, [30, 40, 50]);
  assert.equal(strip(lines[1]), " ▀ ");
  assert.ok(lines[1].startsWith("\x1b[49m "));
  assert.ok(lines[1].endsWith(reset));
});

test("ANSI rows use inherited backgrounds for zero alpha and alpha blend only when a canvas is known", () => {
  const result = {
    columns: 4,
    rows: 2,
    widthPx: 4,
    heightPx: 3,
    pixels: Uint8Array.from([
      255, 0, 0, 255, 0, 0, 0, 0, 200, 100, 60, 128, 12, 34, 56, 0, 0, 0, 255, 255, 0, 255, 0, 255, 0, 0, 0, 0, 0, 0, 0,
      0, 12, 34, 56, 0, 200, 100, 60, 128, 0, 0, 0, 0, 0, 0, 0, 0,
    ]),
  };
  const lines = renderThumbnail(result, colors, [100, 20, 20]);
  assert.deepEqual(lines.map(strip), ["▀▄▀ ", " ▀  "]);
  assert.ok(lines[0].includes("\x1b[38;2;0;255;0m\x1b[49m▄"));
  assert.ok(lines[0].includes("\x1b[38;2;150;60;40m▀"));
  assert.ok(lines.every((line) => line.endsWith(reset) && !line.includes("\x1b[0m")));
  assert.ok(!lines.join("").includes("\x1b[48;2;0;0;0m"));
  assert.ok(renderThumbnail(result, colors)[0].includes("\x1b[38;2;200;100;60m"));
  const transparent = { columns: 2, rows: 1, widthPx: 2, heightPx: 1, pixels: new Uint8Array(8) };
  assert.deepEqual(renderThumbnail(transparent, colors, [100, 20, 20]), [`\x1b[49m  ${reset}`]);
});

test("RGB runs reuse ANSI colors and malformed thumbnail buffers fail closed", () => {
  let foreground = 0;
  let background = 0;
  const result = {
    columns: 8,
    rows: 1,
    widthPx: 8,
    heightPx: 2,
    pixels: Uint8Array.from(Array(16).fill([200, 100, 50, 255]).flat()),
  };
  const lines = renderThumbnail(result, {
    foreground: (...args) => {
      foreground++;
      return colors.foreground(...args);
    },
    background: (...args) => {
      background++;
      return colors.background(...args);
    },
  });
  assert.equal(strip(lines[0]), "▀".repeat(8));
  assert.equal(foreground, 1);
  assert.equal(background, 1);
  for (const bad of [
    { ...result, pixels: new Uint8Array(1) },
    { ...result, columns: 65 },
    { ...result, heightPx: Infinity },
  ]) {
    assert.deepEqual(renderThumbnail(bad, colors), []);
  }
});

test("local containment, file URLs, encoded names, missing/unsupported inputs, and fixed-path caching", async (t) => {
  const { root, cwd } = await fixture(t);
  await writeFile(join(cwd, "image one.png"), demo);
  await writeFile(join(root, "outside.png"), demo);
  await symlink(join(root, "outside.png"), join(cwd, "escape.png"));
  await writeFile(join(cwd, "not.png"), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const cache = cacheFor(t, { cwd });
  const first = await thumbnail(cache, "image%20one.png");
  checkShape(first, 64, 20);
  checkShape(await thumbnail(cache, pathToFileURL(join(cwd, "image one.png")).href), 64, 20);
  await writeFile(join(cwd, "image one.png"), png(1, 1));
  assert.strictEqual(cache.get("image%20one.png", 64), first);
  for (const href of ["../outside.png", "%2e%2e/outside.png", "escape.png", "missing.png", "not.png", "bad%ZZ.png"]) {
    assert.equal(await thumbnail(cache, href), undefined);
  }
  const status = cache.status();
  for (let i = 0; i < 10; i++) cache.get("missing.png", 64);
  await delay(20);
  assert.deepEqual(cache.status(), status);
  assert.equal(status.failures, 6);
});

test("remote and executable schemes cannot reach DNS, transports, or the worker", async (t) => {
  let calls = 0;
  const blocked = () => {
    calls++;
    throw new Error("Network forbidden by test");
  };
  const restores = [];
  for (const [object, methods] of [
    [https, ["get", "request"]],
    [http, ["get", "request"]],
    [dns, ["lookup", "resolve", "resolve4", "resolve6"]],
    [dnsPromises, ["lookup", "resolve", "resolve4", "resolve6"]],
    [net, ["connect", "createConnection"]],
    [globalThis, ["fetch"]],
  ]) {
    for (const name of methods) {
      const original = object[name];
      object[name] = blocked;
      restores.push(() => {
        object[name] = original;
      });
    }
  }
  syncBuiltinESMExports();
  t.after(() => {
    restores.forEach((restore) => restore());
    syncBuiltinESMExports();
  });
  const cache = cacheFor(t);
  for (const href of [
    "https://example.test/private.png",
    "http://127.0.0.1/p.png",
    "//example.test/p.png",
    "\\\\example.test\\p.png",
    "ftp://example.test/p.png",
    "javascript:alert(1)",
    "data:image/svg+xml;base64,PHN2Zz4=",
    "data:text/html;base64,PGh0bWw+",
  ])
    assert.equal(cache.get(href, 64), undefined);
  assert.equal(cache.status().pending, 0);
  assert.equal(cache.worker, undefined);
  assert.equal(await thumbnail(cache, "file://example.test/p.png"), undefined);
  assert.equal(cache.worker, undefined);
  checkShape(await thumbnail(cache, uri(demo)), 64, 20);
  assert.equal(calls, 0);
});

test("byte and dimension limits reject before native decoding and failures never retry", async (t) => {
  const { cwd } = await fixture(t);
  const file = await open(join(cwd, "large.png"), "w");
  await file.truncate(8 * 1024 * 1024 + 1);
  await file.close();
  let calls = 0;
  const cache = cacheFor(t, {
    cwd,
    dimensions: (...args) => {
      calls++;
      return dimensions(...args);
    },
  });
  assert.equal(await thumbnail(cache, "large.png"), undefined);
  const tooLarge = Buffer.alloc(8 * 1024 * 1024 + 1);
  demo.copy(tooLarge, 0, 0, 24);
  assert.equal(await thumbnail(cache, uri(tooLarge)), undefined);
  assert.equal(calls, 0);
  for (const [width, height] of [
    [8193, 1],
    [1, 8193],
    [2001, 2000],
    [0, 1],
  ]) {
    const bytes = Buffer.from(demo);
    bytes.writeUInt32BE(width, 16);
    bytes.writeUInt32BE(height, 20);
    assert.equal(await thumbnail(cache, uri(bytes)), undefined);
  }
  assert.equal(cache.worker, undefined);
  const status = cache.status();
  cache.get("large.png", 64);
  assert.deepEqual(cache.status(), status);
  assert.equal(status.failures, 6);
});

test("worker revalidates real dimensions even when the host helper gives an incorrect small size", async (t) => {
  const cache = cacheFor(t, { dimensions: () => ({ widthPx: 1, heightPx: 1 }) });
  const oversized = Buffer.from(demo);
  oversized.writeUInt32BE(8193, 16);
  assert.equal(await thumbnail(cache, uri(oversized)), undefined);
  assert.ok(cache.worker, "Validation also runs within the worker");
  assert.equal(await thumbnail(cache, uri(demo)), undefined, "Mismatched dimensions are not trusted");
  const oversizedGif = Buffer.from(gif);
  oversizedGif.writeUInt16LE(8193, 24);
  assert.equal(
    await thumbnail(cache, uri(oversizedGif, "gif")),
    undefined,
    "GIF frame dimensions are independently checked",
  );
  assert.equal(cache.status().failures, 3);
});

test("malformed bytes/data and unavailable or throwing dimension helpers safely stay references", async (t) => {
  const cache = cacheFor(t);
  for (const href of [
    "data:image/png;base64,AAAA=",
    "data:image/png;base64,AA=A",
    "data:image/png;base64,!!!!",
    uri(demo.subarray(0, 24)),
    uri(png(2, 2, "")),
    uri(gif, "png"),
  ]) {
    assert.equal(await thumbnail(cache, href), undefined);
  }
  for (const dimensions of [
    () => undefined,
    () => {
      throw new Error("Unavailable header helper");
    },
    () => ({ widthPx: NaN, heightPx: 1 }),
    () => ({ widthPx: 1.5, heightPx: 1 }),
  ]) {
    const unavailable = cacheFor(t, { dimensions });
    assert.equal(await thumbnail(unavailable, uri(demo)), undefined);
    assert.equal(unavailable.worker, undefined);
    assert.equal(unavailable.status().failures, 1);
  }
  for (const [columns, aspect] of [
    [0, 1],
    [NaN, 1],
    [Infinity, 1],
    [3, 0],
    [3, -1],
    [3, NaN],
  ]) {
    assert.equal(cache.get(uri(demo), columns, aspect), undefined);
  }
  assert.equal(cache.status().pending, 0);
  assert.equal(cache.status().failures, 6);
});

test("pending work is capped at eight, with a separate request-byte cap and hashed keys", async (t) => {
  const cache = cacheFor(t);
  const source = uri(demo);
  for (let columns = 1; columns <= 20; columns++) cache.get(source, columns);
  assert.equal(cache.status().pending, 8);
  assert.ok([...cache.backlog.attempted].every((key) => /^[a-f0-9]{64}$/.test(key)));
  await idle(cache);
  assert.equal(cache.status().completed, 8);
  assert.equal(cache.get(source, 9), undefined, "Queue overflow may be retried when there is capacity");
  await idle(cache);
  assert.ok(cache.get(source, 9));
  const large = uri(Buffer.alloc(8 * 1024 * 1024));
  const byteLimited = cacheFor(t, { dimensions: () => undefined });
  for (let columns = 1; columns <= 8; columns++) byteLimited.get(large, columns);
  assert.equal(byteLimited.status().pending, 1);
  assert.ok(byteLimited.diagnostics().pendingBytes <= 24 * 1024 * 1024);
  await idle(byteLimited);
  assert.equal(byteLimited.diagnostics().pendingBytes, 0);
  assert.equal(byteLimited.status().failures, 1);
});

test("entry/byte cache eviction retains tombstones and cannot start repaint decoding loops", async (t) => {
  for (const [source, attempts, expectedCached] of [
    [uri(gif, "gif"), 100, 96],
    [uri(png(64, 40)), 60, 51],
  ]) {
    let headers = 0;
    const cache = cacheFor(t, {
      dimensions: (...args) => {
        headers++;
        return dimensions(...args);
      },
    });
    for (let i = 0; i < attempts; i++) {
      const result = await thumbnail(cache, source, 64, 1 + i / 100000);
      assert.ok(result);
    }
    assert.equal(cache.status().cached, expectedCached);
    assert.ok(cache.bytes <= 512 * 1024);
    const status = cache.status();
    for (let i = 0; i < 20; i++) assert.equal(cache.get(source, 64, 1), undefined);
    await delay(20);
    assert.deepEqual(cache.status(), status);
    assert.equal(headers, attempts);
  }
});

test("failed requests are not repeated, with bounded bookkeeping that never refuses new ones", async (t) => {
  let calls = 0;
  const cache = cacheFor(t, {
    dimensions: () => {
      calls++;
      return undefined;
    },
  });
  const source = uri(gif, "gif");
  for (let batch = 0; batch < 512; batch++) {
    for (let index = 0; index < 8; index++) cache.get(source, 64, 1 + (batch * 8 + index) / 10000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(cache.status().pending, 0);
  }
  assert.equal(calls, 4096);
  assert.equal(cache.diagnostics().attempted, 4096);
  cache.get(source, 64, 1 + 4095 / 10000);
  assert.equal(cache.status().pending, 0);
  cache.get(source, 64, 2);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 4097);
  assert.equal(cache.diagnostics().attempted, 4096);
});

test("the job deadline terminates a stuck job, advances the queue, and never retries it", async (t) => {
  let posts = 0;
  let firstWorker;
  let exited = false;
  const original = Worker.prototype.postMessage;
  t.mock.method(Worker.prototype, "postMessage", function (...args) {
    if (++posts === 1) {
      firstWorker = this;
      this.once("exit", () => {
        exited = true;
      });
      return; // Simulate a decoder that never replies; no expensive hostile asset.
    }
    return original.apply(this, args);
  });
  const cache = cacheFor(t, { timeoutMs: 500 });
  const source = uri(demo);
  cache.get(source, 5);
  cache.get(source, 10);
  await idle(cache);
  assert.ok(firstWorker);
  assert.ok(exited, "Old worker must exit before the next job starts");
  assert.equal(cache.status().failures, 1);
  assert.equal(cache.status().completed, 1);
  assert.equal(cache.get(source, 5), undefined);
  assert.ok(cache.get(source, 10));
  assert.equal(posts, 2);
});

test("worker errors fail the backlog once instead of repeatedly spawning a broken installation", async (t) => {
  let posts = 0;
  t.mock.method(Worker.prototype, "postMessage", function () {
    posts++;
    queueMicrotask(() => this.emit("error", new Error("Synthetic worker failure")));
  });
  const cache = cacheFor(t);
  for (let i = 1; i <= 8; i++) cache.get(uri(demo), i);
  await idle(cache);
  assert.equal(cache.status().failures, 8);
  assert.equal(posts, 1);
  cache.get(uri(demo), 20);
  assert.equal(cache.status().pending, 0);
});

test("dispose cancels queued/pre-load/header work idempotently and suppresses late callbacks", async (t) => {
  let changes = 0;
  let headers = 0;
  const cache = cacheFor(t, {
    onChange: () => changes++,
    dimensions: (...args) => {
      headers++;
      return dimensions(...args);
    },
  });
  cache.get("assets/demo.png", 64);
  cache.get(uri(demo), 32);
  const signal = cache.active.controller.signal;
  cache.dispose();
  cache.dispose();
  await delay(30);
  assert.equal(signal.aborted, true);
  assert.equal(cache.status().pending, 0);
  assert.equal(cache.status().cached, 0);
  assert.equal(headers, 0);
  assert.equal(changes, 0);
  assert.equal(cache.get(uri(demo), 64), undefined);
  assert.equal(cache.worker, undefined);
  const duringHeader = cacheFor(t, {
    onChange: () => changes++,
    dimensions: (...args) => {
      duringHeader.dispose();
      return dimensions(...args);
    },
  });
  duringHeader.get(uri(demo), 64);
  await delay(20);
  assert.equal(duringHeader.worker, undefined);
  assert.equal(changes, 0);
});

test("dispose aborts an in-flight local read and closes its actual descriptor without starting the backlog", async (t) => {
  const { cwd } = await fixture(t);
  await writeFile(join(cwd, "image.png"), demo);
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let reading = false;
  let closed = false;
  let headers = 0;
  let changes = 0;
  const original = fsPromises.open;
  fsPromises.open = async (...args) => {
    const file = await original(...args);
    const read = file.read.bind(file);
    const close = file.close.bind(file);
    file.read = async (...args) => {
      reading = true;
      await gate;
      return read(...args);
    };
    file.close = async () => {
      await close();
      closed = true;
    };
    return file;
  };
  syncBuiltinESMExports();
  t.after(() => {
    release();
    fsPromises.open = original;
    syncBuiltinESMExports();
  });
  const cache = cacheFor(t, {
    cwd,
    dimensions: (...args) => {
      headers++;
      return dimensions(...args);
    },
    onChange: () => changes++,
  });
  cache.get("image.png", 64);
  cache.get(uri(demo), 32);
  await until(() => reading);
  const signal = cache.active.controller.signal;
  cache.dispose();
  assert.equal(signal.aborted, true);
  release();
  await until(() => closed);
  assert.equal(headers, 0);
  assert.equal(changes, 0);
  assert.equal(cache.status().pending, 0);
  assert.equal(cache.worker, undefined);
});

test("dispose terminates an actual active worker and drops its later result", async (t) => {
  let changes = 0;
  let exited;
  const cache = cacheFor(t, { onChange: () => changes++ });
  const original = Worker.prototype.postMessage;
  t.mock.method(Worker.prototype, "postMessage", function (...args) {
    exited = once(this, "exit");
    const value = original.apply(this, args);
    cache.dispose();
    return value;
  });
  cache.get(uri(demo), 64);
  await until(() => !!exited);
  await exited;
  cache.dispose();
  assert.equal(cache.status().pending, 0);
  assert.equal(cache.status().completed, 0);
  assert.equal(cache.status().cached, 0);
  assert.equal(changes, 0);
});
