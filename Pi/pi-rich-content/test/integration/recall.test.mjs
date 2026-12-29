import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { sentPrompts } from "../../src/attachments/sent.ts";
import { WorkingCopies } from "../../src/attachments/working-copies.ts";
import { imagesOf } from "../../src/messages/content.ts";
import { sessionMedia } from "../../src/viewer/media.ts";
import { attach, promptEditor } from "../support/attachments.mjs";
import { sdk, tui } from "../support/host.mjs";
import { noisePng } from "../support/visual-fixtures.mjs";

const UP = "\x1b[A",
  DOWN = "\x1b[B",
  HOME = "\x01";

test("a new load keeps the draft and sent pictures without running the previous load's methods", async (t) => {
  const first = sentPrompts();
  t.after(() => first.clear());
  const image = { type: "image", data: "YWJj", mimeType: "image/png" };
  const item = { id: 1, kind: "image", path: "first.png", base64: image.data };
  const sent = { body: "[Image #1]", text: "picture", items: [item] };
  first.add(sent);
  first.remember(sent.text, [image]);
  first.add({ ...sent, text: "another", items: [{ ...item, path: "other.png" }] });
  first.expected = sent;
  first.draft = { session: "one", entries: [{ item }] };
  const next = (await import("../../src/attachments/sent.ts?reload")).sentPrompts();
  assert.notEqual(next.find, first.find);
  assert.equal(next.find(sent.text), sent);
  assert.equal(next.picture(image), item, "two files have the same bytes");
  assert.equal(next.expected, sent);
  assert.equal(next.draft.entries[0].item, item);
  next.clear();
  assert.equal(first.find(sent.text), undefined);
});

/** Pi's editor, which outlives its sessions, and the extension as each session loads it. */
function fixture(t, { wide = false } = {}) {
  const dir = tempDir(t);
  const pictures = { "a.png": noisePng(wide ? 1800 : 4, 4), "b.png": noisePng(5, 5), "c.png": noisePng(6, 6) };
  writeFiles(dir, { ...pictures, "report.pdf": "%PDF-1.7", "other.pdf": "%PDF-1.7" });
  const editor = promptEditor();
  const notes = [],
    options = { sendBytes: true, idle: true };
  let attachments, session, ctx, scope;
  const start = (sessionManager = sdk.SessionManager.inMemory(dir)) => {
    session = sessionManager;
    ({ attachments, ctx, scope } = attach(dir, editor, {
      context: { sessionManager: session, isIdle: () => options.idle },
      ui: { notify: (message) => notes.push(message) },
      settings: { "attachments.compress": wide ? "small" : "off", "attachments.sendImages": options.sendBytes },
    }));
    assert.equal(attachments.stats().problem, undefined);
  };
  start();
  t.after(async () => {
    attachments.dispose();
    sentPrompts().clear();
  });
  return {
    dir,
    editor,
    notes,
    options,
    get session() {
      return session;
    },
    get settings() {
      return scope.settings;
    },
    go: (id) => attachments.goingBack(id),
    clear: () => attachments.clear(),
    chips: () => attachments.items().map((item) => item.detail),
    items: () => attachments.items(),
    guard: (path) => new WorkingCopies(ctx, dir).guard({ toolName: "edit", input: { path } }),
    /** Pi replaces the session and keeps its editor. */
    replace(next, reload = false) {
      attachments.sessionEnds(reload);
      attachments.dispose();
      start(next);
    },
    key(...keys) {
      for (const key of keys) editor.handleInput(key);
    },
    type(text) {
      for (const key of text) editor.handleInput(key);
    },
    paste(name) {
      editor.handleInput(`\x1b[200~${join(dir, name)}\x1b[201~`);
    },
    /** Enter while Pi compacts: the prompt is in the history, and goes through the extension only later. */
    queue() {
      const text = editor.getExpandedText().trim();
      editor.addToHistory(text);
      editor.setText("");
      return text;
    },
    /** Enter: the history gets the editor's text, then the prompt goes through the extension into the session. */
    async send() {
      const text = editor.getExpandedText().trim();
      editor.addToHistory(text);
      editor.setText("");
      const result = await attachments.input({ type: "input", text, source: "interactive", images: [] }, ctx);
      const sent = result?.action === "transform" ? result : { text, images: [] };
      const message = {
        role: "user",
        content: [{ type: "text", text: sent.text }, ...(sent.images ?? [])],
        timestamp: 0,
      };
      attachments.messageStart(message);
      const id = session.appendMessage(message);
      return {
        id,
        text: sent.text,
        images: imagesOf(message.content),
        pictures: imagesOf(message.content).map((block) =>
          Object.keys(pictures).find((name) => pictures[name].toString("base64") === block.data),
        ),
      };
    },
  };
}

test("attachment numbers continue after delivery, reload, clearing drafts and resume, but not in a new session", async (t) => {
  const f = fixture(t);
  f.paste("a.png");
  assert.equal((await f.send()).text, "[Image #1]");
  f.clear();
  f.type("Just refer to [Image #99] in prose.");
  await f.send();
  f.paste("report.pdf");
  f.paste("b.png");
  assert.equal(f.editor.getText().trim(), "[PDF #2] [Image #3]");
  f.replace(f.session, true);
  const second = await f.send();
  assert.match(second.text, /^\[PDF #2\] \[Image #3\]\n\n\[PDF #2: /);
  assert.deepEqual(second.pictures, ["b.png"]);
  f.replace(f.session);
  sentPrompts().clear();
  f.paste("a.png");
  assert.equal((await f.send()).text, "[Image #4]");
  f.replace();
  f.paste("a.png");
  assert.equal(f.editor.getText().trim(), "[Image #1]");
});

test("a prompt taken back with ↑ sends its file and picture again, and a chip never brings another prompt's", async (t) => {
  const f = fixture(t);
  f.paste("report.pdf");
  f.paste("a.png");
  f.type("compare");
  const first = await f.send();
  f.paste("b.png");
  f.type("and this");
  await f.send();
  f.key(UP);
  assert.equal(f.editor.getText(), "[Image #4] and this");
  f.key(UP);
  assert.equal(f.editor.getText(), "[PDF #4] [Image #5] compare");
  f.type("Now ");
  const again = await f.send();
  assert.equal(again.text, `Now ${first.text.replaceAll("PDF #1", "PDF #4").replace("Image #2", "Image #5")}`);
  assert.deepEqual(again.pictures, ["a.png"]);
  // An unsent draft keeps its own chips while the history is browsed.
  f.paste("c.png");
  f.type("draft");
  f.key(HOME, UP, UP);
  assert.equal(f.editor.getText(), "[Image #7] and this", "the number that the draft uses is not given twice");
  f.key(DOWN, DOWN);
  assert.equal(f.editor.getText(), "[Image #6] draft");
  assert.deepEqual((await f.send()).pictures, ["c.png"]);
  // The same words with another picture: the history holds the latest.
  f.paste("a.png");
  f.type("and this");
  await f.send();
  f.key(UP);
  assert.deepEqual((await f.send()).pictures, ["a.png"]);
  f.key(UP, UP, UP, "\x7f");
  f.editor.setText("");
  assert.deepEqual(f.notes, []);
});

test("/tree and /fork bring the pictures of exactly the message gone back to, and /new keeps those of the history", async (t) => {
  const f = fixture(t);
  f.paste("a.png");
  f.type("what is this?");
  const first = await f.send();
  f.paste("b.png");
  f.type("what is this?");
  const second = await f.send();
  f.go(first.id);
  f.editor.setText(first.text);
  assert.deepEqual(f.chips(), [`a.png · 4×4 · ${noisePng(4, 4).length} B`]);
  assert.deepEqual((await f.send()).pictures, ["a.png"], "not the later picture with the same words");
  f.go(second.id);
  f.replace();
  f.editor.setText(second.text);
  assert.deepEqual((await f.send()).pictures, ["b.png"], "in the forked session");
  f.paste("report.pdf");
  f.paste("c.png");
  f.type("summary");
  await f.send();
  f.replace();
  f.key(UP);
  const last = await f.send();
  assert.deepEqual(last.pictures, ["c.png"]);
  assert.ok(
    last.text.startsWith(`[PDF #1] [Image #2] summary\n\n[PDF #1: ${join(f.dir, "report.pdf")}]\n[Attached files stay`),
  );
  // A resumed session: Pi fills the history from its messages, reference lines included.
  sentPrompts().clear();
  f.editor.setText("");
  f.editor.addToHistory(last.text);
  f.key(UP);
  assert.equal(f.editor.getText(), "[PDF #3] [Image #4] summary");
  const resumed = await f.send();
  assert.deepEqual(
    [resumed.text, resumed.pictures],
    [last.text.replaceAll("PDF #1", "PDF #3").replace("Image #2", "Image #4"), ["c.png"]],
  );
  assert.deepEqual(f.notes, []);
});

test("reload keeps a deleted draft chip available for undo without taking the next file", async (t) => {
  const f = fixture(t);
  f.paste("a.png");
  f.key("\x7f", "\x7f");
  assert.equal(f.editor.getText(), "");
  f.replace(f.session, true);
  f.paste("b.png");
  f.key("\x1f", "\x1f");
  assert.deepEqual((await f.send()).pictures, ["a.png"]);
});

test("history distinguishes an identical draft from the last prompt by its picture", async (t) => {
  const f = fixture(t);
  f.paste("a.png");
  f.type("compare");
  await f.send();
  f.paste("b.png");
  f.type("compare");
  f.key(HOME, UP);
  assert.equal(f.items()[0].path, join(f.dir, "a.png"));
  f.key(DOWN);
  assert.equal(f.items()[0].path, join(f.dir, "b.png"));
  f.key(HOME, UP);
  assert.deepEqual((await f.send()).pictures, ["a.png"]);
});

test("leaving history restores the draft that /tree brought back", async (t) => {
  const f = fixture(t);
  f.paste("a.png");
  f.type("draft");
  const first = await f.send();
  f.paste("b.png");
  f.type("other");
  await f.send();
  f.go(first.id);
  f.editor.setText(first.text);
  f.key(HOME, UP, DOWN);
  assert.equal(f.editor.getText(), "[Image #3] draft");
  assert.deepEqual((await f.send()).pictures, ["a.png"]);
});

test("identical pixels do not swap file paths in sent labels or when going back with /tree", async (t) => {
  const f = fixture(t);
  writeFiles(f.dir, { "twin.png": noisePng(4, 4) });
  f.paste("a.png");
  f.paste("twin.png");
  f.type("compare");
  await f.send();
  assert.deepEqual(
    f.items().map((item) => item.path),
    [join(f.dir, "a.png"), join(f.dir, "twin.png")],
  );
  f.paste("a.png");
  f.type("look");
  const first = await f.send();
  f.paste("twin.png");
  f.type("look");
  await f.send();
  f.go(first.id);
  f.editor.setText(first.text);
  f.settings.set("attachments.sendImages", false);
  assert.ok((await f.send()).text.includes("[Image #5: " + join(f.dir, "a.png") + "]"));
});

test("a new paragraph beginning in brackets is not a file reference to an earlier prompt", async (t) => {
  const f = fixture(t);
  f.paste("a.png");
  f.type("compare");
  await f.send();
  f.paste("b.png");
  f.type("compare");
  f.editor.setText(f.editor.getText() + "\n\n[second paragraph]");
  await f.send();
  f.key(UP, UP);
  assert.equal(f.editor.getText(), "[Image #3] compare");
  assert.deepEqual((await f.send()).pictures, ["a.png"]);
});

test("what cannot be brought back is named before the prompt goes out", async (t) => {
  const f = fixture(t);
  f.editor.addToHistory("[Image #1] and [PDF #2] from another time");
  f.key(UP);
  assert.deepEqual(f.notes, ["[Image #1], [PDF #2] are no longer at hand and will not be sent. Paste them again."]);
  f.editor.setText("");
  f.paste("a.png");
  f.type("look");
  const { text } = await f.send();
  f.replace(f.session);
  sentPrompts().clear();
  // A new process has the picture from the message alone, without its file: a model that takes only paths cannot get it.
  f.editor.addToHistory(text);
  f.key(UP);
  f.settings.set("attachments.sendImages", false);
  f.notes.length = 0;
  assert.equal((await f.send()).text, "[Image #2] look");
  assert.deepEqual(f.notes, ["[Image #2] cannot be sent as a path: this picture has no file here."]);
});

test("a chip without its attachment never takes the one of another draft", async (t) => {
  const f = fixture(t);
  f.editor.addToHistory("[Image #1] from another time");
  f.paste("c.png");
  f.type("draft");
  f.key(HOME, UP);
  assert.equal(f.editor.getText(), "[Image #2] from another time");
  assert.deepEqual(f.notes, ["[Image #2] is no longer at hand and will not be sent. Paste it again."]);
  assert.deepEqual((await f.send()).pictures, []);
});

test("a prompt that waits for the end of a compaction can be taken back with its picture", async (t) => {
  const f = fixture(t);
  f.paste("b.png");
  f.type("look");
  await f.send();
  f.options.idle = false;
  f.paste("a.png");
  f.type("look");
  assert.equal(f.queue(), "[Image #2] look");
  f.key(UP);
  f.type("Again: ");
  assert.deepEqual((await f.send()).pictures, ["a.png"]);
  assert.deepEqual(f.notes, []);
});

test("the history of a resumed session brings the pictures of a branch that was left, too", async (t) => {
  const f = fixture(t);
  f.paste("b.png");
  f.type("look");
  const { id, text } = await f.send();
  sentPrompts().clear();
  f.session.resetLeaf();
  assert.notEqual(f.session.getLeafId(), id);
  f.editor.addToHistory(text);
  f.key(UP);
  assert.deepEqual((await f.send()).pictures, ["b.png"]);
});

test("a picture taken back while it is still scaled down goes out scaled down", async (t) => {
  const f = fixture(t, { wide: true });
  f.options.idle = false;
  f.paste("a.png");
  f.type("look");
  f.queue();
  f.key(UP);
  const {
    images: [image],
  } = await f.send();
  assert.equal(tui.getImageDimensions(image.data, image.mimeType).widthPx, 1568);
});

test("an older session without a working-copy note restores both attachments and opens its artifact", async (t) => {
  const f = fixture(t);
  const doc = join(f.dir, "report.pdf");
  const page = join(f.dir, "board.html");
  const png = noisePng(4, 4).toString("base64");
  // Before documents opened in the viewer, Pi stored only the PDF line, followed by a picture block.
  const text = `Compare [PDF #1] [Image #2]\n\n[PDF #1: ${doc}]`;
  const entries = [
    { type: "session", version: 3, id: "prior", cwd: f.dir },
    {
      type: "message",
      id: "first",
      parentId: null,
      message: {
        role: "user",
        timestamp: 0,
        content: [
          { type: "text", text },
          { type: "image", mimeType: "image/png", data: png },
        ],
      },
    },
    {
      type: "message",
      id: "result",
      parentId: "first",
      message: {
        role: "toolResult",
        toolCallId: "show",
        toolName: "artifact",
        timestamp: 1,
        isError: false,
        content: [{ type: "text", text: "The user sees the page beside the chat." }],
        details: { title: "Board", path: page, bytes: 12, problems: [] },
      },
    },
  ];
  writeFiles(f.dir, {
    "board.html": "<h1>Old</h1>",
    "earlier.jsonl": entries.map((row) => JSON.stringify(row)).join("\n") + "\n",
  });
  f.replace(sdk.SessionManager.open(join(f.dir, "earlier.jsonl")));
  sentPrompts().clear();
  const media = sessionMedia(f.session.getBranch());
  assert.deepEqual(
    media.filter((item) => item.kind === "page").map((item) => item.path),
    [doc, page],
  );
  assert.equal(media.find((item) => item.kind === "picture").data, png);
  f.editor.addToHistory(text);
  f.key(UP);
  assert.equal(f.editor.getText(), "Compare [PDF #3] [Image #4]");
  const sent = await f.send();
  assert.deepEqual(sent.pictures, ["a.png"]);
  assert.ok(
    sent.text.startsWith(
      text.replaceAll("PDF #1", "PDF #3").replace("Image #2", "Image #4") + "\n[Attached files stay",
    ),
  );
  assert.ok(f.guard("report.pdf")?.block);
});

test("tree and fork restore a mixed message with a missing chip number, including its document guard", async (t) => {
  const f = fixture(t);
  f.paste("report.pdf");
  f.paste("other.pdf");
  f.key("\x7f", "\x7f");
  f.paste("a.png");
  f.type("compare");
  const first = await f.send();
  assert.match(first.text, /^\[PDF #1\] \[Image #3\] compare/);
  const verify = (doc, picture) => {
    const latest = f.items();
    const pdf = `[PDF #${doc}]`;
    assert.deepEqual(latest.map((item) => item.label).sort(), [`[Image #${picture}]`, pdf]);
    assert.equal(latest.find((item) => item.label === pdf).path, join(f.dir, "report.pdf"));
    assert.equal(latest.find((item) => item.label !== pdf).data, noisePng(4, 4).toString("base64"));
    assert.ok(f.guard("report.pdf")?.block);
    assert.equal(f.guard("other.pdf"), undefined);
  };
  verify(1, 3);
  f.replace(f.session);
  sentPrompts().clear();
  verify(1, 3);
  for (const [fork, doc, picture] of [
    [false, 4, 5],
    [true, 1, 2],
  ]) {
    f.go(first.id);
    if (fork) f.replace();
    f.editor.setText(first.text);
    assert.equal(f.editor.getText(), `[PDF #${doc}] [Image #${picture}] compare`);
    const next = await f.send();
    assert.deepEqual(next.pictures, ["a.png"]);
    assert.ok(next.text.includes(`[PDF #${doc}: ${join(f.dir, "report.pdf")}]`));
    verify(doc, picture);
  }
});
