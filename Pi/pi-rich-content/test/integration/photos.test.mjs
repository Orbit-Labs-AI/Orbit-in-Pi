import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PhotonImage } from "@silvia-odwyer/photon-node";
import { setEnv, tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { PngCache } from "../../src/attachments/png-cache.ts";
import { toViewer } from "../../src/pane/protocol.ts";
import { showsSame } from "../../src/viewer/display.ts";
import { fileItem } from "../../src/viewer/media.ts";
import { Stages } from "../../src/viewer/stages.ts";
import { capabilities, dark, Terminal } from "../support/viewer.mjs";
import { gif, noisePng, pixelsOfFrame, png, webp } from "../support/visual-fixtures.mjs";

const photo = (bytes, mimeType = "image/png") => ({
  kind: "picture",
  title: "Photo",
  key: "photo",
  mimeType,
  data: bytes.toString("base64"),
});
const area = { columns: 80, rows: 25 };
const size = (png) => [png.readUInt32BE(16), png.readUInt32BE(20)];
function panorama(width = 6000, height = 1000) {
  return png(
    width,
    height,
    `<rect width="${width / 2}" height="${height}" fill="red"/><rect x="${width / 2 + 1}" width="${width / 2 - 1}" height="${height}" fill="blue"/>`,
  );
}

function jpeg(width = 1600, height = 800) {
  const image = PhotonImage.new_from_byteslice(panorama(width, height));
  try {
    return Buffer.from(image.get_bytes_jpeg(95));
  } finally {
    image.free();
  }
}

function viewer(t, item, local = false, tmux = false) {
  capabilities(t);
  setEnv(t, { SSH_CONNECTION: local ? undefined : "test", SSH_TTY: undefined, SSH_CLIENT: undefined });
  const terminal = new Terminal();
  const screen = {
    terminal,
    addInputListener(listener) {
      screen.listen = listener;
      return () => {
        screen.listen = undefined;
      };
    },
  };
  const stages = new Stages(
    {
      pane: tmux ? {} : undefined,
      surface: { screen, fullscreen: !tmux, protocol: "kitty" },
      ctx: { cwd: tempDir(t) },
    },
    assert.fail,
  );
  const changed = t.mock.fn();
  const quotes = [];
  const stage = stages.make(item, {
    changed,
    theme: () => dark,
    chat: { quote: (reply) => quotes.push(reply) },
    leave: () => {},
  });
  t.after(() => stage.dispose());
  const draw = () => stage.render(area).join("");
  const frame = async () => {
    await until(() => draw().includes("\x1b_Ga=p"), "a photo placement");
    return draw();
  };
  const png = () =>
    Buffer.from(
      [...terminal.writes.join("").matchAll(/\x1b_G(?:a=t,|m=)[^;]*;([^\x1b]*)/g)].map((match) => match[1]).join(""),
      "base64",
    );
  return { stage, changed, screen, writes: terminal.writes, draw, frame, png, quotes };
}

test("a local photo crosses the viewer socket by identity, never by its bytes", async (t) => {
  const name = join(tempDir(t), "direct.jpg");
  writeFileSync(name, jpeg());
  const item = await fileItem(name);
  assert.equal(item.kind, "picture");
  assert.equal(item.data === undefined, true, "no base64 in the gallery");
  const message = { type: "show", item, count: 1, index: 0 };
  assert.ok(toViewer(message));
  assert.ok(JSON.stringify(message).length < 1024);
  assert.equal(toViewer({ ...message, item: { ...item, file: undefined } }), undefined);
  assert.equal(showsSame(item, await fileItem(name)), true);
  writeFileSync(name, jpeg(40, 30));
  assert.equal(showsSame(item, await fileItem(name)), false, "same name, other pixels");
  const f = viewer(t, item);
  await until(() => f.draw().includes("cannot be decoded"), "a replaced file is not the selected file");
  assert.equal(f.writes.length, 0);
});

test("the preview fits the view and the 1:1 crop has the original transparent one-pixel line", async (t) => {
  const f = viewer(t, photo(panorama()));
  assert.match(f.draw(), /Opening/);
  await f.frame();
  assert.match(f.stage.status(), /6000×1000/);
  assert.ok(size(f.png())[0] <= 1280, "only the view travels to the terminal");
  f.writes.length = 0;
  f.stage.key("1");
  f.draw();
  await until(
    () => f.png().length && f.draw().includes("w=640,h=400"),
    "the original pixels replace the scaled preview",
  );
  const bytes = f.png();
  assert.deepEqual(size(bytes), [640, 400]);
  const pixels = pixelsOfFrame({ widthPx: 640, heightPx: 400, data: bytes.toString("base64") });
  const at = (200 * 640 + 319) * 4;
  assert.deepEqual([...pixels.subarray(at, at + 12)], [255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 255, 255]);
  assert.match(f.stage.status(), /100%/);
  f.writes.length = 0;
  f.stage.key("0");
  await f.frame();
  assert.equal(f.png().length, 0, "Fit reuses the original preview");
  assert.match(f.stage.status(), /11%/);
});

test("while zooming the fitted photo stays visible; only the last crop replaces it", async (t) => {
  const f = viewer(t, photo(panorama()));
  const shown = await f.frame();
  const preview = shown.match(/,i=(\d+)/)[1];
  f.writes.length = 0;
  f.stage.key("1");
  f.draw();
  assert.ok(f.stage.key("\x1b[C"));
  f.draw();
  assert.ok(f.stage.key("\x1b[D"));
  f.draw();
  assert.ok(f.stage.key("\x1b[C"));
  f.draw();
  await until(() => f.png().length > 0 && f.draw().includes("w=640,h=400"), "the last crop arrives");
  const bytes = f.png();
  assert.deepEqual(size(bytes), [640, 400]);
  const pixels = pixelsOfFrame({ widthPx: 640, heightPx: 400, data: bytes.toString("base64") });
  const at = (200 * 640 + 256) * 4;
  assert.deepEqual([...pixels.subarray(at, at + 4)], [0, 0, 0, 0]);
  f.writes.length = 0;
  assert.ok(f.stage.key("\x1b[C"));
  assert.match(f.draw(), new RegExp(",i=" + preview + ","));
  assert.equal(f.png().length, 0, "moving reuses the resident preview");
});

test("inline uploads yield between blocks and stop when replaced", async (t) => {
  const data = noisePng(420, 260);
  const f = viewer(t, photo(data));
  const started = Promise.withResolvers();
  const original = Terminal.prototype.write;
  t.mock.method(Terminal.prototype, "write", function (value) {
    original.call(this, value);
    if (value.includes("a=t,")) started.resolve(value);
  });
  f.draw();
  const first = await started.promise;
  assert.ok(first.length < 70000 && first.includes("m=1;"), "not one big synchronous write");
  assert.ok(f.png().length < data.length);
  assert.match(f.draw(), /Opening/);
  f.stage.dispose();
  const count = f.writes.length;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.writes.length, count);
});

test("one long, thin photo fits without losing its natural dimensions", async (t) => {
  const f = viewer(t, photo(panorama(50000, 3)));
  await f.frame();
  assert.match(f.stage.status(), /50000×3/);
  assert.ok(size(f.png())[0] <= 1280);
  assert.equal(size(f.png())[1], 1);
});

test("the local viewer uses the acknowledged private file for photos", async (t) => {
  const f = viewer(t, photo(jpeg(), "image/jpeg"), true);
  f.draw();
  const query = await until(() => f.writes.find((s) => s.includes("a=q,")), "photo probe");
  const id = query.match(/,i=(\d+)/)[1];
  const receipt = () => f.screen.listen("\x1b_Gi=" + id + ";OK\x1b\\");
  receipt();
  await f.frame();
  const frame = f.writes.find((s) => s.includes("a=t,"));
  assert.match(frame, /,t=f;/);
  const name = Buffer.from(frame.match(/,t=f;([^\x1b]+)/)[1], "base64").toString();
  assert.equal(statSync(name).mode & 0o077, 0);
  assert.ok(size(readFileSync(name))[0] <= 1280);
  receipt();
  f.stage.dispose();
  assert.equal(existsSync(name), false);
});

test("a turned JPEG uses Exif coordinates for its preview, GIF and WebP still open without Chrome", async (t) => {
  const jpg = jpeg(120, 60);
  const tag = Buffer.from("ffe1002245786966000049492a0008000000010012010300010000000600000000000000", "hex");
  const turned = Buffer.concat([jpg.subarray(0, 2), tag, jpg.subarray(2)]);
  for (const [bytes, mime, expected] of [
    [turned, "jpeg", [60, 120]],
    [gif, "gif", [1, 1]],
    [webp, "webp", [1, 1]],
  ]) {
    const f = viewer(t, photo(bytes, "image/" + mime));
    await f.frame();
    assert.deepEqual(size(f.png()), expected);
    assert.match(f.stage.status(), new RegExp(expected.join("×")));
    if (mime === "jpeg") {
      f.stage.select();
      f.draw();
      const press = (type, x, y) => f.stage.mouse({ type, x, y, screenX: x, screenY: y, button: "left" });
      press("press", 8, 10);
      press("release", 8, 10);
      assert.match(f.stage.selectionBar(80).text, /Done/, "the margin leaves the selection empty");
      press("press", 28, 0);
      press("release", 72, 24);
      f.stage.key("\r");
      const [region] = f.quotes[0].passages;
      assert.match(region.source.place, /upright picture, 60 by 120 pixels/);
      assert.match(region.text, /x=0, y=0, width=60, height=120/);
    }
    f.stage.dispose();
  }
});

test("a tmux pane positions and pans the stored photo through virtual cells", async (t) => {
  const f = viewer(t, photo(noisePng(140, 72)), false, true);
  await until(() => f.draw().includes("\u{10eeee}"), "picture cells");
  const placement = () => f.writes.filter((s) => s.includes("a=p,"));
  assert.match(placement()[0], /U=1/);
  f.draw();
  assert.equal(placement().length, 1);
  f.stage.key("+");
  f.draw();
  assert.notEqual(placement()[0], placement()[1]);
  assert.equal(f.writes.filter((s) => s.includes("a=t,")).length, 1);
});

test("small PNGs stay byte-for-byte, a truncated or corrupt PNG is not handed to the terminal", async (t) => {
  const png = noisePng(80, 50);
  const f = viewer(t, photo(png));
  assert.match(f.draw(), /a=p,/, "a small screenshot is placed in the very first render");
  assert.ok(f.png().equals(png));
  const corrupt = Buffer.from(png);
  corrupt[45] ^= 1;
  for (const bytes of [png.subarray(0, 45), corrupt]) {
    const bad = viewer(t, photo(bytes));
    await until(() => bad.draw().includes("cannot be decoded"), "a damaged picture is reported");
    assert.equal(bad.writes.length, 0);
  }
});

test("a hidden or replaced photo cannot send late pixels, showing it again resumes the request", async (t) => {
  const item = photo(jpeg(), "image/jpeg");
  const old = viewer(t, item);
  old.draw();
  old.stage.dispose();
  const hidden = viewer(t, item);
  hidden.draw();
  hidden.stage.attach(undefined);
  const other = viewer(t, item);
  await other.frame();
  for (const f of [old, hidden]) {
    assert.equal(f.writes.length, 0);
    assert.equal(f.changed.mock.callCount(), 0);
  }
  hidden.stage.attach(hidden.screen);
  await hidden.frame();
  assert.match(hidden.stage.status(), /1600×800/);
});

test("a wide screenshot that fits the thumbnail budget keeps the original PNG", (t) => {
  const cache = new PngCache(assert.fail);
  t.after(() => cache.clear());
  const data = png(960, 540).toString("base64");
  assert.equal(cache.get(data, "image/png", assert.fail), data);
});

test("draft and sent previews never convert a whole large photo to a terminal PNG", async (t) => {
  const cache = new PngCache();
  t.after(() => cache.clear());
  for (const mime of ["image/jpeg", "image/png"]) {
    const data = (mime === "image/jpeg" ? jpeg() : panorama()).toString("base64");
    const shown = await until(() => cache.get(data, mime, () => {}), "the thumbnail");
    const [width, height] = size(Buffer.from(shown, "base64"));
    assert.ok(width > 768 && width <= 1024, "a wide picture uses the extra width");
    assert.ok(width * height <= 768 * 768, "the pixel budget stays the same");
  }
});
