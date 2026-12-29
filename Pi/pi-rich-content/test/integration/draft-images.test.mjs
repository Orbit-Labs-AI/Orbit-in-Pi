import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fsPromises, { mkdtemp, mkdir, writeFile, rm, realpath, rename, symlink, open, truncate } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { crc32 } from "node:zlib";
import { DraftImages } from "../../src/pictures/draft-images.ts";
import { tui } from "../support/host.mjs";
import { noisePng } from "../support/visual-fixtures.mjs";

function metadataPng(size, picture = png) {
  const chunk = Buffer.alloc(size - picture.length);
  chunk.writeUInt32BE(chunk.length - 12, 0);
  chunk.write("tEXt", 4);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return Buffer.concat([picture.subarray(0, -12), chunk, picture.subarray(-12)]);
}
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

// Synthetic raster fixtures only; no SDK, native decoder, network, or user files.
const png = noisePng(1, 1);
const onePixel = () => ({ widthPx: 1, heightPx: 1 });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
async function waitFor(predicate, message = "Expected asynchronous image state", timeout = 10_000) {
  const end = performance.now() + timeout;
  while (!predicate()) {
    if (performance.now() >= end) assert.fail(message);
    await delay(10);
  }
}
async function settled(images, hrefs) {
  await waitFor(() => hrefs.every((href) => images.get(href) && images.get(href).state !== "loading"));
}
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "pi-draft-images-"));
  const cwd = join(root, "project");
  await mkdir(cwd);
  const loaders = [];
  t.after(async () => {
    for (const images of loaders) images.dispose();
    await rm(root, { recursive: true, force: true });
  });
  const create = (options = {}) => {
    const images = new DraftImages({ cwd, dimensions: onePixel, onChange() {}, ...options });
    loaders.push(images);
    return images;
  };
  return { root, cwd, create };
}

// Wrap real handles only. Count byte reads and keep a real in-flight read's
// completion pending when a deterministic cancellation/race needs a barrier.
async function observeFiles(run, afterRead = async () => {}) {
  const original = fsPromises.open;
  const stats = { reads: [], opens: [], active: 0, maxActive: 0 };
  fsPromises.open = async (...args) => {
    const file = await original(...args);
    const path = String(args[0]);
    stats.opens.push(path);
    stats.maxActive = Math.max(stats.maxActive, ++stats.active);
    const read = file.read.bind(file);
    const close = file.close.bind(file);
    file.read = async (...readArgs) => {
      stats.reads.push(path);
      const result = await read(...readArgs);
      await afterRead(path, result);
      return result;
    };
    file.close = async () => {
      try {
        return await close();
      } finally {
        stats.active--;
      }
    };
    return file;
  };
  syncBuiltinESMExports();
  try {
    await run(stats);
  } finally {
    fsPromises.open = original;
    syncBuiltinESMExports();
    await waitFor(() => stats.active === 0, "Every real descriptor must close");
  }
}

test("a preview shows the file that is named and no other: a leading @ is part of the name, as for Pi's own tools", async (t) => {
  const { cwd, create } = await fixture(t);
  await writeFile(join(cwd, "sample.png"), png);
  await mkdir(join(cwd, "@shots"));
  await writeFile(join(cwd, "@shots", "a.png"), png);
  const images = create();
  const names = ["@sample.png", "@shots/a.png", "sample.png"];
  images.update(names);
  await settled(images, names);
  assert.deepEqual(images.get("@sample.png"), { state: "unavailable", problem: "there is no such file" });
  assert.equal(images.get("@shots/a.png").state, "ready");
  assert.equal(images.get("sample.png").state, "ready");
});

test("in-cwd raster is loaded asynchronously and get returns a detached base64 result", async (t) => {
  const { cwd, create } = await fixture(t);
  await writeFile(join(cwd, "a.png"), png);
  let calls = 0;
  let changes = 0;
  const dimensions = { widthPx: 1, heightPx: 1 };
  const images = create({
    dimensions(data, mime) {
      calls++;
      assert.equal(mime, "image/png");
      assert.deepEqual(Buffer.from(data, "base64"), png);
      return dimensions;
    },
    onChange() {
      changes++;
    },
  });
  images.update(["a.png"]);
  assert.deepEqual(images.get("a.png"), { state: "loading" });
  assert.equal(calls, 0);
  await settled(images, ["a.png"]);
  assert.deepEqual(images.get("a.png"), {
    state: "ready",
    data: png.toString("base64"),
    mime: "image/png",
    dimensions,
  });
  const result = images.get("a.png");
  result.state = "blocked";
  result.dimensions.widthPx = 999;
  dimensions.heightPx = 999;
  assert.deepEqual(images.get("a.png").dimensions, onePixel());
  assert.equal(images.get("a.png").state, "ready");
  for (let i = 0; i < 20; i++) images.update(["a.png"]);
  await delay(30);
  assert.equal(calls, 1);
  assert.equal(changes, 1);
  assert.equal(images.get("missing.png"), undefined);
});

test("ordinary paths are literal (including percent signs and quotes); only file URLs are decoded", async (t) => {
  const { cwd, create } = await fixture(t);
  const names = ["space image.png", "literal%20image.png", "literal%ZZ.png", '"quoted".png'];
  for (const name of names) await writeFile(join(cwd, name), png);
  const hrefs = [pathToFileURL(join(cwd, names[0])).href, ...names.slice(1)];
  const images = create();
  images.update(hrefs);
  await settled(images, hrefs);
  for (const href of hrefs) assert.equal(images.get(href).state, "ready", href);
  images.update(["literal image.png"]);
  await settled(images, ["literal image.png"]);
  assert.equal(images.get("literal image.png").state, "unavailable");
});

test("outside files and escaping symlinks are blocked without source reads; one exact-target dialog can deny then approve", async (t) => {
  const { cwd, root, create } = await fixture(t);
  await writeFile(join(root, "outside one.png"), png);
  await writeFile(join(root, "outside two.png"), png);
  await symlink(join(root, "outside two.png"), join(cwd, "link.png"));
  const images = create();
  const hrefs = ["../outside one.png", "link.png"];
  await observeFiles(async (stats) => {
    images.update(hrefs);
    await settled(images, hrefs);
    assert.deepEqual(
      hrefs.map((href) => images.get(href)),
      [{ state: "blocked" }, { state: "blocked" }],
    );
    assert.equal(stats.reads.length, 0);
    const targets = await Promise.all(["outside one.png", "outside two.png"].map((name) => realpath(join(root, name))));
    let dialogs = 0;
    await images.approve(async (names) => {
      dialogs++;
      assert.deepEqual(names, targets);
      return false;
    });
    images.update([...hrefs]);
    await delay(20);
    assert.equal(stats.reads.length, 0);
    assert.equal(dialogs, 1);
    assert.equal(images.get(hrefs[0]).state, "blocked");
    await images.approve(async (names) => {
      dialogs++;
      assert.deepEqual(names, targets);
      names.length = 0;
      return true;
    });
    await settled(images, hrefs);
    assert.equal(dialogs, 2);
    for (const href of hrefs) assert.equal(images.get(href).state, "ready");
    assert.equal(stats.maxActive, 1);
  });
});

test("approval pins file identity, rejecting replacement and in-place mutation before any source read", async (t) => {
  const { root, create } = await fixture(t);
  for (const action of ["replace", "modify"]) {
    const name = `${action}.png`;
    const path = join(root, name);
    await writeFile(path, png);
    const images = create();
    images.update([`../${name}`]);
    await settled(images, [`../${name}`]);
    assert.equal(images.get(`../${name}`).state, "blocked");
    await observeFiles(async (stats) => {
      await images.approve(async (names) => {
        assert.deepEqual(names, [await realpath(path)]);
        if (action === "replace") await rename(path, `${path}.old`);
        const changed = Buffer.from(png);
        changed[changed.length - 1] ^= 1;
        await writeFile(path, changed);
        return true;
      });
      await settled(images, [`../${name}`]);
      assert.equal(images.get(`../${name}`).state, "unavailable");
      assert.equal(stats.reads.length, 0);
    });
  }
});

test("retargeting an original symlink or replacing its canonical target with a symlink rejects approval", async (t) => {
  const { cwd, root, create } = await fixture(t);
  for (const name of ["one.png", "two.png"]) await writeFile(join(root, name), png);
  await symlink(join(root, "one.png"), join(cwd, "link.png"));
  const images = create();
  images.update(["link.png"]);
  await settled(images, ["link.png"]);
  await observeFiles(async (stats) => {
    await images.approve(async (names) => {
      assert.deepEqual(names, [await realpath(join(root, "one.png"))]);
      await rm(join(cwd, "link.png"));
      await symlink(join(root, "two.png"), join(cwd, "link.png"));
      return true;
    });
    await settled(images, ["link.png"]);
    assert.equal(images.get("link.png").state, "unavailable");
    assert.equal(stats.reads.length, 0);
    images.update(["../one.png"]);
    await settled(images, ["../one.png"]);
    await images.approve(async () => {
      await rename(join(root, "one.png"), join(root, "one.saved"));
      await symlink(join(root, "two.png"), join(root, "one.png"));
      return true;
    });
    await settled(images, ["../one.png"]);
    assert.equal(images.get("../one.png").state, "unavailable");
    assert.equal(stats.reads.length, 0);
  });
});

test("a new sibling external file never inherits permission from a parent, root, or temporary directory", async (t) => {
  const { root, create } = await fixture(t);
  await writeFile(join(root, "one.png"), png);
  await writeFile(join(root, "two.png"), png);
  const images = create();
  images.update(["../one.png"]);
  await settled(images, ["../one.png"]);
  await images.approve(async () => true);
  await settled(images, ["../one.png"]);
  await observeFiles(async (stats) => {
    images.update(["../one.png", "../two.png"]);
    await settled(images, ["../one.png", "../two.png"]);
    assert.equal(images.get("../one.png").state, "ready");
    assert.equal(images.get("../two.png").state, "blocked");
    assert.equal(stats.reads.length, 0);
    images.update([]);
    assert.equal(images.get("../one.png"), undefined);
    images.update(["../one.png"]);
    await settled(images, ["../one.png"]);
    assert.equal(images.get("../one.png").state, "blocked", "Removal revokes consent and the cached image");
    assert.equal(stats.reads.length, 0);
  });
});

test("input snapshots, draft changes and late dialog completion cannot authorize stale entries", async (t) => {
  const { root, cwd, create } = await fixture(t);
  await writeFile(join(root, "outside.png"), png);
  await writeFile(join(cwd, "local.png"), png);
  const images = create();
  const hrefs = ["../outside.png"];
  images.update(hrefs);
  hrefs[0] = "local.png";
  await settled(images, ["../outside.png"]);
  assert.equal(images.get("local.png"), undefined);
  const decision = deferred();
  let shown = 0;
  const approval = images.approve(async () => {
    shown++;
    return decision.promise;
  });
  await waitFor(() => shown === 1);
  await images.approve(async () => {
    shown++;
    return true;
  });
  assert.equal(shown, 1, "Only one outstanding dialog is allowed");
  images.update(["../outside.png", "local.png"]);
  await approval; // Does not wait for the abandoned dialog.
  await settled(images, ["../outside.png", "local.png"]);
  decision.resolve(true);
  await delay(30);
  assert.equal(images.get("../outside.png").state, "blocked");
  assert.equal(images.get("local.png").state, "ready");
  await images.approve(async () => true);
  await settled(images, ["../outside.png"]);
  assert.equal(images.get("../outside.png").state, "ready");
});

test("same-list repaints do not cancel consent; changes beyond the four tracked files do cancel it", async (t) => {
  const { root, create } = await fixture(t);
  for (let i = 0; i < 4; i++) await writeFile(join(root, `${i}.png`), png);
  const tracked = Array.from({ length: 4 }, (_, i) => `../${i}.png`);
  const images = create();
  images.update([...tracked, "fifth.png"]);
  await settled(images, tracked);
  assert.equal(images.get("fifth.png"), undefined);
  let decision = deferred();
  let shown = 0;
  const confirm = async (names) => {
    shown++;
    assert.equal(names.length, 4);
    return decision.promise;
  };
  const old = images.approve(confirm);
  await waitFor(() => shown === 1);
  images.update([...tracked, "different-fifth.png"]);
  await old;
  decision.resolve(true);
  await delay(20);
  for (const href of tracked) assert.equal(images.get(href).state, "blocked");
  decision = deferred();
  const current = images.approve(confirm);
  await waitFor(() => shown === 2);
  images.update([...tracked, "different-fifth.png"]);
  decision.resolve(true);
  await current;
  await settled(images, tracked);
  for (const href of tracked) assert.equal(images.get(href).state, "ready");
});

test("cancelled-before-display and rejected confirmation never grant or show stale consent", async (t) => {
  const { root, create } = await fixture(t);
  await writeFile(join(root, "outside.png"), png);
  const images = create();
  images.update(["../outside.png"]);
  await settled(images, ["../outside.png"]);
  await images.approve(async () => {
    throw new Error("Synthetic dialog failure");
  });
  assert.equal(images.get("../outside.png").state, "blocked");
  let shown = 0;
  const approval = images.approve(async () => {
    shown++;
    return true;
  });
  images.update([]);
  await approval;
  assert.equal(shown, 0, "Stale dialog must not open");
  assert.equal(images.get("../outside.png"), undefined);
});

test("draft change cancels a real pending read; no second descriptor opens until cleanup and no stale callback fires", async (t) => {
  const { cwd, create } = await fixture(t);
  for (const name of ["old.png", "new.png"]) await writeFile(join(cwd, name), png);
  const gate = deferred();
  let reading = false;
  let changes = 0;
  const images = create({
    onChange() {
      changes++;
    },
  });
  await observeFiles(
    async (stats) => {
      try {
        images.update(["old.png"]);
        await waitFor(() => reading);
        images.update(["new.png"]);
        await delay(30);
        assert.equal(stats.opens.length, 1);
        assert.equal(changes, 0);
        assert.equal(images.get("old.png"), undefined);
        gate.resolve();
        await settled(images, ["new.png"]);
        assert.equal(images.get("new.png").state, "ready");
        assert.equal(changes, 1);
        assert.equal(stats.maxActive, 1);
      } finally {
        gate.resolve();
        images.dispose();
      }
    },
    async (path) => {
      if (path.endsWith("/old.png")) {
        reading = true;
        await gate.promise;
      }
    },
  );
});

test("the read deadline fails closed and waits for the timed-out reader to retire", async (t) => {
  const { cwd, create } = await fixture(t);
  for (const name of ["slow.png", "next.png"]) await writeFile(join(cwd, name), png);
  const gate = deferred();
  let reading = false;
  const images = create({ deadlineMs: 500 });
  await observeFiles(
    async (stats) => {
      try {
        images.update(["slow.png", "next.png"]);
        await waitFor(() => reading);
        await waitFor(() => images.get("slow.png").state === "unavailable");
        images.update(["slow.png", "next.png"]);
        assert.equal(stats.opens.length, 1);
        assert.equal(images.get("next.png").state, "loading");
        gate.resolve();
        await settled(images, ["next.png"]);
        assert.equal(images.get("next.png").state, "ready");
        assert.equal(images.get("slow.png").state, "unavailable");
        assert.equal(stats.maxActive, 1);
      } finally {
        gate.resolve();
        images.dispose();
      }
    },
    async (path) => {
      if (path.endsWith("/slow.png")) {
        reading = true;
        await gate.promise;
      }
    },
  );
});

test("post-read mutation is rejected and a dimension callback cannot publish into a changed draft", async (t) => {
  const { cwd, create } = await fixture(t);
  const path = join(cwd, "sample.png");
  await writeFile(path, png);
  const images = create();
  let changed = false;
  await observeFiles(
    async () => {
      images.update(["sample.png"]);
      await settled(images, ["sample.png"]);
      assert.equal(images.get("sample.png").state, "unavailable");
    },
    async () => {
      if (!changed) {
        changed = true;
        await writeFile(path, Buffer.concat([png, Buffer.from([0])]));
      }
    },
  );
  await writeFile(path, png);
  let notifications = 0;
  const reentrant = create({
    dimensions() {
      reentrant.update([]);
      return onePixel();
    },
    onChange() {
      notifications++;
    },
  });
  reentrant.update(["sample.png"]);
  await waitFor(() => reentrant.get("sample.png") === undefined);
  assert.equal(notifications, 0);
});

test("files up to 32 MB are read, sixteen-MiB of pictures are kept, and a refusal says why", async (t) => {
  const { cwd, create } = await fixture(t);
  await writeFile(join(cwd, "profile.png"), metadataPng(12 * 1024 * 1024, noisePng(40, 40)));
  const noise = noisePng(1400, 1000);
  for (const name of ["one.png", "two.png", "three.png", "four.png"]) await writeFile(join(cwd, name), noise);
  await writeFile(join(cwd, "huge.png"), "");
  await truncate(join(cwd, "huge.png"), 32 * 1024 * 1024 + 1);
  const images = create({ dimensions: (data, mime) => tui.getImageDimensions(data, mime) ?? undefined });
  await observeFiles(async (stats) => {
    images.update(["profile.png", "huge.png"]);
    await settled(images, ["profile.png", "huge.png"]);
    assert.ok(images.get("profile.png").data.length < 10_000, "only the picture itself is kept");
    assert.deepEqual(images.get("huge.png"), { state: "unavailable", problem: "its file is larger than 32 MB" });
    assert.ok(!stats.reads.some((path) => path.endsWith("huge.png")), "a file over the limit is not read");
    images.update(["one.png", "two.png", "three.png", "four.png"]);
    await settled(images, ["one.png", "two.png", "three.png", "four.png"]);
    assert.deepEqual(
      ["one.png", "two.png", "three.png"].map((name) => images.get(name).state),
      ["ready", "ready", "ready"],
    );
    assert.match(images.get("four.png").problem, /too many large pictures/);
    images.update(["four.png"]);
    images.update(["one.png", "four.png"]);
    await settled(images, ["one.png"]);
    assert.equal(images.get("one.png").state, "ready", "a removed picture makes room");
  });
});

test("dimensions must be integral, positive, at most 8192 per side and four million pixels", async (t) => {
  const { cwd, create } = await fixture(t);
  await writeFile(join(cwd, "sample.png"), png);
  const cases = [
    undefined,
    { widthPx: 0, heightPx: 1 },
    { widthPx: -1, heightPx: 1 },
    { widthPx: 1.5, heightPx: 1 },
    { widthPx: NaN, heightPx: 1 },
    { widthPx: 1, heightPx: Infinity },
    { widthPx: 8193, heightPx: 1 },
    { widthPx: 1, heightPx: 8193 },
    { widthPx: 2001, heightPx: 2000 },
    new Error("Synthetic header failure"),
  ];
  for (const dimensions of cases) {
    const images = create({
      dimensions() {
        if (dimensions instanceof Error) throw dimensions;
        return dimensions;
      },
    });
    images.update(["sample.png"]);
    await settled(images, ["sample.png"]);
    assert.equal(images.get("sample.png").state, "unavailable");
    images.dispose();
  }
  for (const dimensions of [
    { widthPx: 2000, heightPx: 2000 },
    { widthPx: 8192, heightPx: 1 },
  ]) {
    const sized = Buffer.from(png);
    sized.writeUInt32BE(dimensions.widthPx, 16);
    sized.writeUInt32BE(dimensions.heightPx, 20);
    sized.writeUInt32BE(crc32(sized.subarray(12, 29)), 29);
    await writeFile(join(cwd, "sample.png"), sized);
    const images = create({ dimensions: () => dimensions });
    images.update(["sample.png"]);
    await settled(images, ["sample.png"]);
    assert.equal(images.get("sample.png").state, "ready");
  }
});

test("only bounded PNG/JPEG/GIF/WebP structures reach the dimension helper, independent of filename extensions", async (t) => {
  const { cwd, create } = await fixture(t);
  const rasters = [
    png,
    jpeg(),
    Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64"),
    Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64"),
  ];
  const expected = ["image/png", "image/jpeg", "image/gif", "image/webp"];
  const hrefs = rasters.map((_, i) => `${i}.bin`);
  for (const [i, raster] of rasters.entries()) await writeFile(join(cwd, hrefs[i]), raster);
  const seen = [];
  const images = create({
    dimensions(_data, mime) {
      seen.push(mime);
      return onePixel();
    },
  });
  images.update(hrefs);
  await settled(images, hrefs);
  assert.deepEqual(seen, expected);
  for (const [i, href] of hrefs.entries()) {
    assert.equal(images.get(href).state, "ready");
    assert.equal(images.get(href).mime, expected[i]);
  }
  for (const name of ["svg.png", "html.png"])
    await writeFile(join(cwd, name), `<${name.startsWith("svg") ? "svg" : "html"}>synthetic</end>`);
  images.update(["svg.png", "html.png"]);
  await settled(images, ["svg.png", "html.png"]);
  assert.deepEqual(seen, expected);
  for (const href of ["svg.png", "html.png"]) assert.equal(images.get(href).state, "unavailable");
});

test("native draft previews reject oversized embedded frames, animation and header disagreement before rendering", async (t) => {
  const { cwd, create } = await fixture(t);
  const oversizedGif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
  oversizedGif.writeUInt16LE(8193, 24);
  const mismatch = Buffer.from(png);
  mismatch.writeUInt32BE(2, 16);
  const webp = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");
  webp.writeUInt16LE(8193, 26);
  const hrefs = ["oversized.gif", "mismatch.png", "oversized.webp", "truncated.png"];
  for (const [i, data] of [oversizedGif, mismatch, webp, png.subarray(0, 30)].entries())
    await writeFile(join(cwd, hrefs[i]), data);
  const images = create();
  images.update(hrefs);
  await settled(images, hrefs);
  for (const href of hrefs) assert.equal(images.get(href).state, "unavailable", href);
});

test("pending exact-file confirmation receives cancellation on removal and disposal", async (t) => {
  const { root, create } = await fixture(t);
  await writeFile(join(root, "outside.png"), png);
  for (const dispose of [false, true]) {
    const images = create();
    images.update(["../outside.png"]);
    await settled(images, ["../outside.png"]);
    let signal;
    const approval = images.approve(async (_names, value) => {
      signal = value;
      return new Promise((resolve) => value.addEventListener("abort", () => resolve(false), { once: true }));
    });
    await waitFor(() => signal);
    if (dispose) images.dispose();
    else images.update([]);
    await approval;
    assert.equal(signal.aborted, true);
  }
});

test("first four unique references only; failures do not retry on repaint or unrelated edits", async (t) => {
  const { cwd, create } = await fixture(t);
  for (const name of ["a.png", "b.png", "c.png", "d.png", "e.png"]) await writeFile(join(cwd, name), png);
  const images = create();
  await observeFiles(async (stats) => {
    images.update(["a.png", "a.png", "b.png", "c.png", "d.png", "e.png"]);
    await settled(images, ["a.png", "b.png", "c.png", "d.png"]);
    assert.equal(images.get("e.png"), undefined);
    assert.equal(stats.opens.length, 4);
    images.update(["missing.png"]);
    await settled(images, ["missing.png"]);
    await writeFile(join(cwd, "missing.png"), png);
    images.update(["missing.png", "a.png"]);
    await settled(images, ["missing.png", "a.png"]);
    assert.equal(images.get("missing.png").state, "unavailable");
    images.update([]);
    images.update(["missing.png"]);
    await settled(images, ["missing.png"]);
    assert.equal(images.get("missing.png").state, "ready");
  });
});

test("directories, FIFOs, empty and missing files fail without byte reads", { timeout: 5000 }, async (t) => {
  const { cwd, create } = await fixture(t);
  await mkdir(join(cwd, "directory.png"));
  await writeFile(join(cwd, "empty.png"), Buffer.alloc(0));
  execFileSync("mkfifo", [join(cwd, "pipe.png")]);
  const hrefs = ["directory.png", "empty.png", "pipe.png", "missing.png"];
  await observeFiles(async (stats) => {
    const images = create();
    images.update(hrefs);
    await settled(images, hrefs);
    for (const href of hrefs) assert.equal(images.get(href).state, "unavailable");
    assert.equal(stats.reads.length, 0);
    assert.equal(stats.opens.length, 0);
  });
});

test("unsupported platforms, URL schemes, UNC paths and unsafe names reject before any filesystem access", async (t) => {
  const { create } = await fixture(t);
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const original = { realpath: fsPromises.realpath, lstat: fsPromises.lstat, open: fsPromises.open };
  let filesystemCalls = 0;
  const unexpected = async () => {
    filesystemCalls++;
    throw new Error("Unexpected filesystem access");
  };
  Object.assign(fsPromises, { realpath: unexpected, lstat: unexpected, open: unexpected });
  syncBuiltinESMExports();
  try {
    assert.equal(open, unexpected);
    assert.equal(realpath, unexpected);
    for (const value of ["win32", "freebsd"]) {
      Object.defineProperty(process, "platform", { ...platform, value });
      const images = create();
      const hrefs = [
        "local.png",
        "file:///tmp/synthetic.png",
        "//server.invalid/share.png",
        String.raw`\\server.invalid\share.png`,
      ];
      images.update(hrefs);
      await settled(images, hrefs);
      for (const href of hrefs) assert.equal(images.get(href).state, "unavailable");
    }
    Object.defineProperty(process, "platform", platform);
    for (const href of [
      "https://example.invalid/a.png",
      "http://example.invalid/a.png",
      "data:image/png;base64,AAAA",
      "//server.invalid/share.png",
      String.raw`\\server.invalid\share.png`,
      String.raw`/\server.invalid/share.png`,
      "file://server.invalid/share.png",
      "file:////server.invalid/share.png",
      "file:///C:/a.png",
      "C:\\a.png",
      "file:///tmp/%ZZ.png",
      "file:///tmp/%00.png",
      "file:///%2f%2fserver.invalid/a.png",
      "file:///tmp/a.png?query=1",
      "file:///tmp/a.png#fragment",
      "file:/tmp/a.png",
      "",
      "a\0.png",
      "a\n.png",
      "a\x1b.png",
      "a\u202e.png",
    ]) {
      const images = create();
      images.update([href]);
      await settled(images, [href]);
      assert.equal(images.get(href).state, "unavailable", href);
    }
    for (const cwd of ["//server.invalid/share", String.raw`\\server.invalid\share`]) {
      const images = create({ cwd });
      images.update(["local.png"]);
      await settled(images, ["local.png"]);
      assert.equal(images.get("local.png").state, "unavailable");
    }
    const images = create();
    images.update(["a".repeat(8193)]);
    assert.equal(images.get("a".repeat(8193)), undefined);
    assert.equal(filesystemCalls, 0);
  } finally {
    Object.defineProperty(process, "platform", platform);
    Object.assign(fsPromises, original);
    syncBuiltinESMExports();
  }
});

test("disposal clears bytes/consent, cancels dialogs and active reads, and is permanently silent", async (t) => {
  const { cwd, root, create } = await fixture(t);
  await writeFile(join(cwd, "local.png"), png);
  await writeFile(join(root, "outside.png"), png);
  let changes = 0;
  const images = create({
    onChange() {
      changes++;
    },
  });
  images.update(["local.png", "../outside.png"]);
  await settled(images, ["local.png", "../outside.png"]);
  const decision = deferred();
  let shown = false;
  const approval = images.approve(async () => {
    shown = true;
    return decision.promise;
  });
  await waitFor(() => shown);
  const before = changes;
  images.dispose();
  images.dispose();
  await approval;
  decision.resolve(true);
  images.update(["local.png"]);
  let disposedDialogs = 0;
  await images.approve(async () => {
    disposedDialogs++;
    return true;
  });
  await delay(20);
  assert.equal(disposedDialogs, 0, "Disposed loader must not ask for permission");
  assert.equal(images.get("local.png"), undefined);
  assert.equal(images.get("../outside.png"), undefined);
  assert.equal(changes, before);

  const gate = deferred();
  let reading = false;
  let staleChanges = 0;
  const pending = create({
    onChange() {
      staleChanges++;
    },
  });
  await observeFiles(
    async (stats) => {
      try {
        pending.update(["local.png"]);
        await waitFor(() => reading);
        pending.dispose();
        gate.resolve();
        await waitFor(() => stats.active === 0);
        assert.equal(pending.get("local.png"), undefined);
        assert.equal(staleChanges, 0, "No callback after disposal");
      } finally {
        gate.resolve();
        pending.dispose();
      }
    },
    async () => {
      reading = true;
      await gate.promise;
    },
  );
});

test("a throwing repaint callback cannot leak the reader or stop later entries", async (t) => {
  const { cwd, create } = await fixture(t);
  for (const name of ["one.png", "two.png"]) await writeFile(join(cwd, name), png);
  await observeFiles(async (stats) => {
    const images = create({
      onChange() {
        throw new Error("Synthetic repaint failure");
      },
    });
    images.update(["one.png", "two.png"]);
    await settled(images, ["one.png", "two.png"]);
    for (const href of ["one.png", "two.png"]) assert.equal(images.get(href).state, "ready");
    assert.equal(stats.maxActive, 1);
  });
});
