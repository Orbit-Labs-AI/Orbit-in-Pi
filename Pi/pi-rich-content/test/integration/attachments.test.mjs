import assert from "node:assert/strict";
import { writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { Resvg } from "@resvg/resvg-js";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { ImageCompressor, PRESETS } from "../../src/attachments/compression.ts";
import { PngCache } from "../../src/attachments/png-cache.ts";
import { sentPrompts } from "../../src/attachments/sent.ts";
import { attach, promptEditor } from "../support/attachments.mjs";
import { sdk, tui } from "../support/host.mjs";
import { noisePng } from "../support/visual-fixtures.mjs";
// A valid 1×1 PNG and a minimal GIF89a.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const GIF = Buffer.from("47494638396101000100800000ffffff0000002c00000000010001000002024401003b", "hex");
function plainAttachments(t, dir, options = {}) {
  sdk.initTheme("dark", false);
  const editor = promptEditor();
  const result = attach(dir, editor, options);
  t.after(() => {
    result.attachments.dispose();
    sentPrompts().clear();
  });
  return { ...result, editor };
}
const vision = { model: { input: ["text", "image"] } };

test("a compression that never finishes delays sending only up to the wait limit", { timeout: 5000 }, async (t) => {
  const dir = tempDir(t, "rich-paste-stuck-");
  const image = join(dir, "stuck.png");
  await writeFile(image, PNG);
  t.mock.method(ImageCompressor.prototype, "compress", () => new Promise(() => {}));
  const { attachments, editor } = plainAttachments(t, dir, {
    compressionWaitMs: 50,
  });
  editor.handleInput(`\x1b[200~${image}\x1b[201~`);
  const sent = await attachments.input({ type: "input", text: "[Image #1] 看看", source: "interactive" }, vision);
  assert.deepEqual(
    sent.images,
    [{ type: "image", data: PNG.toString("base64"), mimeType: "image/png" }],
    "the pasted bytes are sent",
  );
});

test("shutdown cancels a pending attachment send and prevents late compression from redrawing", async (t) => {
  const dir = tempDir(t);
  const path = join(dir, "wide.png");
  await writeFile(path, noisePng(1800, 4));
  const { attachments, editor, scope } = plainAttachments(t, dir, { settings: { "attachments.compress": "small" } });
  const compress = ImageCompressor.prototype.compress;
  let pending;
  t.mock.method(ImageCompressor.prototype, "compress", function (item) {
    return (pending = compress.call(this, item));
  });
  editor.handleInput(`\x1b[200~${path}\x1b[201~`);
  const text = editor.getText().trim();
  const sending = attachments.input({ type: "input", source: "interactive", text }, vision);
  const draw = t.mock.fn();
  scope.surface.screen = { requestRender: draw };
  scope.end();
  await attachments.dispose();
  await pending;
  assert.equal(draw.mock.callCount(), 0);
  assert.deepEqual(await sending, { action: "handled" });
  assert.equal(sentPrompts().find(text), undefined);
});

test("sent captions follow the image even when a later handler rewrites the prompt", async (t) => {
  const dir = tempDir(t, "rich-paste-caption-");
  const image = join(dir, "diagram.png");
  await writeFile(image, PNG);
  const { attachments, editor } = plainAttachments(t, dir);
  editor.handleInput(`\x1b[200~${image}\x1b[201~`);
  const sent = await attachments.input({ type: "input", text: "[Image #1] 请看图", source: "interactive" }, vision);
  const rewritten = "Please look at [Image #1]";
  attachments.messageStart({
    role: "user",
    content: [{ type: "text", text: rewritten }, ...sent.images],
    timestamp: Date.now(),
  });
  const component = new sdk.UserMessageComponent(rewritten, sdk.getMarkdownTheme(), 1, []);
  assert.match(component.render(230).map(strip).join("\n"), /diagram\.png/);
  const narrow = component.render(24).map(strip);
  const footer = narrow.slice(narrow.findIndex((row) => row.includes("1 attachment"))).filter((row) => row.trim());
  assert.ok(footer.length > 1, "in a narrow chat the last line needs several rows");
  for (const row of footer) assert.match(row, /^ \S/, "all of them begin where the message does");
});

test("a submission another extension blocks keeps the draft attachments for the next send", async (t) => {
  const dir = tempDir(t, "rich-paste-blocked-");
  const image = join(dir, "kept.png");
  await writeFile(image, PNG);
  const { attachments, editor } = plainAttachments(t, dir);
  editor.handleInput(`\x1b[200~${image}\x1b[201~`);
  const first = await attachments.input({ type: "input", text: "[Image #1] 第一次", source: "interactive" }, vision);
  assert.equal(first.images.length, 1);
  editor.handleInput(`\x1b[200~${image}\x1b[201~`);
  assert.match(editor.getText(), /\[Image #2\]/, "numbering continues while the blocked draft is still in the editor");
  const again = await attachments.input({ type: "input", text: "[Image #1] 第一次", source: "interactive" }, vision);
  assert.equal(again.images.length, 1, "the same draft attaches its image again");
});

test("attachments.transcript off shows a sent message as written, without chips or captions", async (t) => {
  const dir = tempDir(t, "rich-paste-transcript-");
  const image = join(dir, "diagram.png");
  const pdf = join(dir, "brief.pdf");
  await writeFile(image, PNG);
  await writeFile(pdf, "%PDF-1.7\n");
  const { attachments, editor, scope } = plainAttachments(t, dir);
  editor.handleInput(`\x1b[200~${image} ${pdf}\x1b[201~`);
  const sent = await attachments.input(
    { type: "input", text: "[Image #1] [PDF #2] 请看", source: "interactive" },
    vision,
  );
  attachments.messageStart({
    role: "user",
    content: [{ type: "text", text: sent.text }, ...sent.images],
    timestamp: Date.now(),
  });
  const shown = () =>
    new sdk.UserMessageComponent(sent.text, sdk.getMarkdownTheme(), 1, []).render(230).map(strip).join("\n");
  const rich = shown();
  assert.match(rich, /\[Image #1\] diagram\.png/);
  assert.match(rich, /\[PDF #2\] brief\.pdf/);
  assert.ok(!rich.includes(pdf), "the reference path stays behind its chip");
  assert.match(rich, /brief\.pdf · [^]*?rich-paste-transcript-/, "with the folder it is in");
  // A message whose only image chip is #3 (earlier chips were deleted) captions it #3, as its text says.
  const third = "[Image #3] the same picture again";
  attachments.messageStart({
    role: "user",
    content: [{ type: "text", text: third }, ...sent.images],
    timestamp: Date.now(),
  });
  const again = new sdk.UserMessageComponent(third, sdk.getMarkdownTheme(), 1, []).render(230).map(strip).join("\n");
  assert.match(again, /\[Image #3\] diagram\.png/);
  scope.settings.set("attachments.transcript", false);
  const plain = shown();
  assert.ok(plain.includes(`[PDF #2: ${pdf}]`), "the reference line the model received is shown");
  assert.doesNotMatch(plain, /diagram\.png|brief\.pdf ·/, "no captions");
});

test("each compression preset fits its bounds with Pi's own image pipeline, and off sends the pasted bytes", async (t) => {
  const dir = tempDir(t, "rich-paste-presets-");
  const image = join(dir, "wide.png");
  const stripes = Array.from(
    { length: 40 },
    (_, i) =>
      `<rect x="${i * 65}" width="33" height="1300" fill="#${((i * 397) % 4096).toString(16).padStart(3, "0")}"/>`,
  ).join("");
  const png = new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="2600" height="1300"><rect width="2600" height="1300" fill="#fff"/>${stripes}</svg>`,
  )
    .render()
    .asPng();
  await writeFile(image, png);
  for (const [preset, expected] of [
    ["high", [2576, 1288]],
    ["balanced", [2000, 1000]],
    ["small", [1568, 784]],
    ["off", [2600, 1300]],
  ]) {
    const { attachments, editor } = plainAttachments(t, dir, {
      settings: { "attachments.compress": preset },
    });
    editor.handleInput(`\x1b[200~${image}\x1b[201~`);
    const sent = await attachments.input({ type: "input", text: "[Image #1]", source: "interactive" }, vision);
    const [block] = sent.images;
    const size = tui.getImageDimensions(block.data, block.mimeType);
    assert.deepEqual([size.widthPx, size.heightPx], expected, preset);
    if (preset === "off") assert.equal(block.data, png.toString("base64"), "off sends the pasted bytes");
    else
      assert.ok(
        Buffer.from(block.data, "base64").length <= PRESETS[preset].maxBytes,
        `${preset} stays under its byte limit`,
      );
    attachments.dispose();
  }
});

test("a sent draft takes its attachments with it, and text from an extension never attaches a draft file", async (t) => {
  const dir = tempDir(t, "rich-sent-");
  const image = join(dir, "secret.png");
  await writeFile(image, PNG);
  const { attachments, editor } = plainAttachments(t, dir);
  editor.handleInput(`\x1b[200~${image}\x1b[201~`);
  const model = { model: { input: ["text", "image"] }, ui: { notify() {} } };
  assert.equal(
    await attachments.input({ type: "input", text: "[Image #1] hi", source: "extension" }, model),
    undefined,
    "an extension message is left alone",
  );
  const sent = await attachments.input({ type: "input", text: "[Image #1] hi", source: "interactive" }, model);
  assert.equal(sent.images.length, 1);
  attachments.messageStart({ role: "user", content: [{ type: "text", text: "[Image #1] hi" }] });
  assert.equal(
    await attachments.input({ type: "input", text: "compare with [Image #1] above", source: "interactive" }, model),
    undefined,
    "the sent image is not uploaded again",
  );
});

test("a path pasted into another editor (an extension dialog) stays text; the prompt editor still makes a chip", async (t) => {
  const dir = tempDir(t, "rich-dialog-");
  const pdf = join(dir, "report.pdf");
  await writeFile(pdf, "%PDF-1.4\n");
  const { attachments, editor: prompt } = plainAttachments(t, dir);
  const dialog = new tui.Editor(
    { terminal: { rows: 40 }, requestRender() {} },
    { borderColor: (text) => text, selectList: {} },
  );
  dialog.handleInput(`\x1b[200~${pdf}\x1b[201~`);
  assert.equal(dialog.getText(), pdf, "the dialog keeps the pasted path");
  assert.equal(attachments.stats().files, 0, "and nothing joins the prompt draft");
  prompt.handleInput(`\x1b[200~${pdf}\x1b[201~`);
  assert.match(prompt.getText(), /^\[PDF #1\]/);
});

test("a chip deleted before sending takes its file with it, and a queued send leaves the next draft alone", async (t) => {
  const dir = tempDir(t, "rich-queue-");
  const first = join(dir, "first.png");
  const second = join(dir, "second.gif");
  await writeFile(first, PNG);
  await writeFile(second, GIF);
  const { attachments, editor, ctx: model } = plainAttachments(t, dir);
  editor.handleInput(`\x1b[200~${first}\x1b[201~`);
  editor.setText("hello");
  editor.addToHistory("hello");
  assert.equal(
    await attachments.input({ type: "input", text: "hello", source: "interactive" }, model),
    undefined,
    "the chip was deleted",
  );
  assert.equal(
    await attachments.input({ type: "input", text: "now [Image #1]", source: "interactive" }, model),
    undefined,
    "its file is gone",
  );

  editor.setText("");
  editor.handleInput(`\x1b[200~${first}\x1b[201~`);
  const queued = await attachments.input({ type: "input", text: "[Image #1] one", source: "interactive" }, model);
  assert.equal(queued.images.length, 1);
  editor.setText("");
  editor.handleInput(`\x1b[200~${second}\x1b[201~`);
  attachments.messageStart({ role: "user", content: [{ type: "text", text: "[Image #1] one" }] });
  const next = await attachments.input({ type: "input", text: editor.getText() + "two", source: "interactive" }, model);
  assert.equal(
    next?.images?.[0]?.mimeType,
    "image/gif",
    "the draft written while the first send waited keeps its image",
  );
});

test("past the PNG cache bound an evicted image is never converted again, so repaints cannot loop", async () => {
  const conversions = new Map();
  const convertToPng = async (data) => {
    conversions.set(data, (conversions.get(data) ?? 0) + 1);
    return { data: `png:${data}` };
  };
  const cache = new PngCache(convertToPng);
  // More distinct images than the cache holds, each asked for again whenever a conversion finishes (as a repaint does).
  const images = Array.from({ length: 300 }, (_, index) => `gif-${String(index).padStart(4, "0")}`);
  for (let round = 0; round < 3; round++) {
    for (const data of images) cache.get(data, "image/gif", () => {});
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(conversions.size, 300);
  assert.ok(
    [...conversions.values()].every((count) => count === 1),
    "each image is converted once, evicted ones stay text",
  );
  // /rich repaint forgets the converted images, so one that showed as text converts again.
  cache.clear();
  cache.get(images[0], "image/gif", () => {});
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(conversions.get(images[0]), 2);
});

test("prompts queued during compaction each send their own image", async (t) => {
  const dir = tempDir(t, "rich-compaction-queue-");
  const first = join(dir, "a.png");
  const second = join(dir, "b.gif");
  await writeFile(first, PNG);
  await writeFile(second, GIF);
  let compacting = true;
  const { attachments, editor, ctx: model } = plainAttachments(t, dir, { context: { isIdle: () => !compacting } });
  // Pi queues both prompts while it compacts and runs the input handlers only when it sends the queue.
  editor.handleInput(`\x1b[200~${first}\x1b[201~`);
  const one = `${editor.getText().trim()} first`;
  editor.setText("");
  editor.handleInput(`\x1b[200~${second}\x1b[201~`);
  const two = `${editor.getText().trim()} second`;
  editor.setText("");
  assert.notEqual(one.split(" ")[1], two.split(" ")[1], "the second draft gets its own chip number");
  compacting = false;
  const sentOne = await attachments.input({ type: "input", text: one, source: "interactive" }, model);
  const sentTwo = await attachments.input({ type: "input", text: two, source: "interactive" }, model);
  assert.equal(sentOne?.images?.[0]?.mimeType, "image/png", "the first prompt sends its own image");
  assert.equal(sentTwo?.images?.[0]?.mimeType, "image/gif", "and the second still has its own");

  // A prompt without chips queued first, then one with an image: the image waits for its own prompt.
  compacting = true;
  editor.setText("");
  editor.handleInput(`\x1b[200~${second}\x1b[201~`);
  const three = `${editor.getText().trim()} third`;
  editor.setText("");
  compacting = false;
  assert.equal(
    await attachments.input({ type: "input", text: "a question without images", source: "interactive" }, model),
    undefined,
  );
  const sentThree = await attachments.input({ type: "input", text: three, source: "interactive" }, model);
  assert.equal(sentThree?.images?.[0]?.mimeType, "image/gif", "the chip-less prompt before it did not drop it");
});

test("a queued prompt sent again from the editor keeps one reference line per file", async (t) => {
  const dir = tempDir(t, "rich-paste-resend-");
  const pdf = join(dir, "spec.pdf");
  await writeFile(pdf, "%PDF-1.7\n");
  const { attachments, editor } = plainAttachments(t, dir);
  editor.handleInput(`\x1b[200~${pdf}\x1b[201~`);
  const first = await attachments.input(
    { type: "input", text: `${editor.getText().trim()} read this`, source: "interactive" },
    vision,
  );
  assert.equal(first.text.split(`[PDF #1: ${pdf}]`).length - 1, 1);
  // Pi puts the queued prompt back into the editor (an aborted turn); the user sends it again as it is.
  const again = await attachments.input({ type: "input", text: first.text, source: "interactive" }, vision);
  assert.equal((again?.text ?? first.text).split(`[PDF #1: ${pdf}]`).length - 1, 1, "not appended twice");
});

test("unrelated messages and blocked sends cannot consume another pending image", async (t) => {
  const dir = tempDir(t, "rich-queued-");
  const image = join(dir, "queued.png");
  await writeFile(image, PNG);
  const { attachments, editor } = plainAttachments(t, dir);
  editor.handleInput(`\x1b[200~${image}\x1b[201~`);
  const event = { type: "input", text: "[Image #1] look", source: "interactive" };
  const sent = await attachments.input(event, vision);
  attachments.messageStart({ role: "user", content: "queued earlier" });
  assert.deepEqual((await attachments.input(event, vision))?.images, sent.images);
  attachments.messageStart({ role: "user", content: [{ type: "text", text: "rewritten [Image #1]" }, ...sent.images] });
  assert.equal(attachments.stats().images, 0);
});

test("equal-sized pictures with a shared header do not share converted pixels", async () => {
  const cache = new PngCache(async (data) => ({ data: "png:" + data }));
  const inputs = ["abcd", "efgh"].map((tail) => "A".repeat(64) + tail);
  const read = (data) => cache.get(data, "image/jpeg", () => {});
  inputs.forEach(read);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    inputs.map(read),
    inputs.map((data) => "png:" + data),
  );
});
test("a screenshot deleted after pasting survives undo and sending; compression ends even without resizing", async (t) => {
  const dir = tempDir(t),
    file = join(dir, "screenshot.png");
  await writeFile(file, PNG);
  const { attachments, editor } = plainAttachments(t, dir, { settings: { "attachments.compress": "small" } });
  editor.handleInput(`\x1b[200~${file}\x1b[201~`);
  await rm(file);
  editor.handleInput("\x7f");
  editor.handleInput("\x7f");
  assert.equal(editor.getText(), "");
  editor.handleInput("\x1f");
  assert.match(editor.getText(), /\[Image #1\]/);
  const sent = await attachments.input({ source: "interactive", text: editor.getText() }, vision);
  assert.equal(sent.images[0].data, PNG.toString("base64"));
  assert.doesNotMatch(attachments.widget.render(100).map(strip).join(""), /compressing/);
});
test("files of several types share the numbering and send their paths once, not their contents", async (t) => {
  const dir = tempDir(t);
  const { attachments, editor, scope } = plainAttachments(t, dir);
  const names = ["a.pdf", "b.docx", "c.xlsx", "d.pptx", "e.zip"];
  const files = names.map((n) => join(dir, n));
  for (const file of files) await writeFile(file, "contents");
  files.push(dir);
  editor.handleInput(`\x1b[200~${files.join("\n")}\x1b[201~`);
  const text = editor.getText().trim();
  assert.equal(text, "[PDF #1] [Word #2] [Sheet #3] [Slides #4] [Archive #5] [Folder #6]");
  const sent = await attachments.input({ source: "interactive", text }, vision);
  assert.equal(sent.images, undefined);
  assert.doesNotMatch(sent.text, /contents/);
  assert.match(sent.text, /Attached files stay as they are/);
  assert.deepEqual(
    sent.text.split("\n").slice(2, -1),
    text.match(/\[[^\]]+\]/g).map((label, i) => label.slice(0, -1) + ": " + files[i] + "]"),
  );
  scope.settings.set("attachments.files", false);
  editor.setText("");
  editor.handleInput(`\x1b[200~${files[0]}\x1b[201~`);
  assert.equal(editor.getText(), files[0]);
});
test("a text-only model or sendImages off gets the path instead of bytes", async (t) => {
  const dir = tempDir(t),
    file = join(dir, "image.png");
  await writeFile(file, PNG);
  const notices = [];
  const { attachments, editor, scope } = plainAttachments(t, dir, { ui: { notify: (text) => notices.push(text) } });
  editor.handleInput(`\x1b[200~${file}\x1b[201~`);
  for (const [ctx, send] of [
    [{ model: { input: ["text"] } }, true],
    [vision, false],
  ]) {
    scope.settings.set("attachments.sendImages", send);
    const out = await attachments.input({ source: "interactive", text: editor.getText().trim() }, ctx);
    assert.equal(out.images, undefined);
    assert.ok(out.text.startsWith(`[Image #1]\n\n[Image #1: ${file}]\n[Attached files stay`));
  }
  assert.equal(notices.length, 1);
  assert.match(notices[0], /does not accept images/);
});
