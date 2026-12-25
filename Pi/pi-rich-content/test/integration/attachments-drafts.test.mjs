import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { sentPrompts } from "../../src/attachments/sent.ts";
import { splitReferences } from "../../src/messages/chips.ts";
import { attach, promptEditor } from "../support/attachments.mjs";
import { sdk, tui } from "../support/host.mjs";
import { noisePng } from "../support/visual-fixtures.mjs";

const image = noisePng(12, 8);
function fixture(t, { context, open } = {}) {
  const dir = writeFiles(tempDir(t), { "a.pdf": "%PDF-A", "b.pdf": "%PDF-B", "photo.png": image });
  sdk.initTheme("dark", false);
  const editor = promptEditor();
  const before = tui.getCapabilities();
  tui.setCapabilities({ ...before, images: null, hyperlinks: true });
  const { ctx, attachments, scope } = attach(dir, editor, { context, open });
  t.after(() => {
    attachments.dispose();
    sentPrompts().clear();
    tui.setCapabilities(before);
  });
  const paste = (name) => editor.handleInput(`\x1b[200~${join(dir, name)}\x1b[201~`);
  const send = (text = editor.getText().trim()) => attachments.input({ source: "interactive", text }, ctx);
  return { dir, editor, attachments, paste, send, scope };
}

test("undo after abandoning A and pasting B restores A in the bar and in the outgoing reference", async (t) => {
  const { dir, editor, attachments, paste, send } = fixture(t);
  paste("a.pdf");
  const draft = editor.getText();
  editor.setText("");
  paste("b.pdf");
  editor.handleInput("\x1f");
  editor.handleInput("\x1f");
  assert.equal(editor.getText(), draft);
  const shown = attachments.widget.render(120).map(tui.stripTerminalSequences).join("\n");
  assert.match(shown, /a\.pdf/);
  assert.doesNotMatch(shown, /b\.pdf/);
  const sent = await send();
  assert.deepEqual(
    splitReferences(sent.text).references.map((item) => item.path),
    [join(dir, "a.pdf")],
  );
});

for (const order of ["picture first", "document first"]) {
  test(`dequeue preserves a photo, plain text and a PDF in both delivery orders: ${order}`, async (t) => {
    let busy = true;
    const { dir, editor, attachments, paste, send } = fixture(t, { context: { isIdle: () => !busy } });
    const queue = async (name, prompt) => {
      if (name) paste(name);
      const text = editor.getText() + prompt;
      editor.addToHistory(text);
      editor.setText("");
      return (await send(text)) ?? { text };
    };
    const picture = await queue("photo.png", "photo prompt");
    const between = await queue(undefined, "plain prompt");
    const document = await queue("a.pdf", "PDF prompt");
    assert.equal(attachments.stats().images, 1);
    assert.equal(attachments.stats().files, 1);
    const pending = order === "picture first" ? [picture, between, document] : [document, between, picture];
    editor.setText(pending.map((item) => item.text).join("\n\n"));
    busy = false;
    const retried = await send();
    assert.equal(retried.images?.length, 1);
    assert.equal(retried.images[0].data, image.toString("base64"));
    const { body, references } = splitReferences(retried.text);
    assert.deepEqual(
      references.map((ref) => ref.path),
      [join(dir, "a.pdf")],
    );
    assert.equal(retried.text.split(join(dir, "a.pdf")).length, 2);
    assert.match(body, /plain prompt/);
    assert.doesNotMatch(body, /Attached files stay|\.pdf\]/);
    attachments.messageStart({ role: "user", content: [{ type: "text", text: retried.text }, ...retried.images] });
    assert.equal(attachments.stats().images + attachments.stats().files, 0);
  });
  test(`only the delivered batch is retired when Pi starts queued messages: ${order}`, async (t) => {
    const { editor, attachments, paste, send } = fixture(t, { context: { isIdle: () => false } });
    const batches = [];
    for (const name of ["photo.png", "a.pdf"]) {
      paste(name);
      const sent = await send();
      editor.setText("");
      batches.push({ role: "user", content: [{ type: "text", text: sent.text }, ...(sent.images ?? [])] });
    }
    if (order === "document first") batches.reverse();
    attachments.messageStart(batches[0]);
    const { images, files } = attachments.stats();
    assert.deepEqual([images, files], order === "document first" ? [1, 0] : [0, 1]);
    attachments.messageStart(batches[1]);
    assert.equal(attachments.stats().images + attachments.stats().files, 0);
  });
}

test("a repeated path belongs to the clicked caption's group, not the last group drawn", (t) => {
  const selected = [];
  const { dir, attachments } = fixture(t, {
    open: (items, start) => selected.push([start.label, items.map((item) => item.label)]),
  });

  const render = (first, second) => {
    const text = `See [PDF #1] [PDF #2]\n\n[PDF #1: ${join(dir, first)}]\n[PDF #2: ${join(dir, second)}]`;
    return new sdk.UserMessageComponent(text).render(220);
  };
  const first = render("a.pdf", "b.pdf"),
    second = render("b.pdf", "a.pdf");
  for (const rows of [first, second]) {
    const row = rows.find((row) => tui.stripTerminalSequences(row).includes("a.pdf"));
    const column = tui.stripTerminalSequences(row).indexOf("[PDF");
    assert.ok(attachments.openLink(tui.getOsc8LinkAtColumn(row, column), false));
  }
  assert.deepEqual(selected, [
    ["[PDF #1]", ["[PDF #1]", "[PDF #2]"]],
    ["[PDF #2]", ["[PDF #1]", "[PDF #2]"]],
  ]);
});

test("a resumed chat gives duplicate old chips distinct captions and click targets without rewriting history", (t) => {
  const first = noisePng(8, 8).toString("base64");
  const second = noisePng(9, 9).toString("base64");
  const entries = [first, second].map((data, index) => ({
    type: "message",
    id: String(index),
    message: {
      role: "user",
      content: [
        { type: "text", text: "[Image #1]" },
        { type: "image", data, mimeType: "image/png" },
      ],
    },
  }));
  const clicked = [];
  const { attachments, paste, editor } = fixture(t, {
    context: { sessionManager: { getEntry: (id) => entries[Number(id)], getBranch: () => entries } },
    open: (_items, item) => clicked.push([item.key, item.data]),
  });
  for (const i of [1, 0]) {
    const message = new sdk.UserMessageComponent("[Image #1]", undefined, 1, [], String(i));
    const label = "[Image #" + (i + 1) + "]";
    const rows = message.render(140).filter((row) => tui.stripTerminalSequences(row).includes(label));
    assert.equal(rows.length, 2);
    const at = tui.stripTerminalSequences(rows[0]).indexOf(label);
    assert.ok(attachments.openLink(tui.getOsc8LinkAtColumn(rows[0], at), false));
    assert.equal(entries[i].message.content[0].text, "[Image #1]");
  }
  assert.deepEqual(clicked, [
    ["[Image #2]", second],
    ["[Image #1]", first],
  ]);
  assert.equal(attachments.items()[0].key, "[Image #2]");
  paste("photo.png");
  assert.equal(editor.getText().trim(), "[Image #3]");
});

test("unchanged draft rows do not stat every file again on every frame", (t) => {
  const { dir, editor, attachments, paste } = fixture(t);
  const names = Array.from({ length: 16 }, (_, i) => `item${i}.pdf`);
  for (const name of names) fs.writeFileSync(join(dir, name), "%PDF");
  paste(names[0]);
  for (const name of names.slice(1)) paste(name);
  const draw = () => {
    attachments.widget.render(160);
    editor.render(160);
  };
  const reads = [];
  for (const method of ["statSync", "realpathSync"]) {
    const native = fs[method];
    t.mock.method(fs, method, function (path, ...args) {
      if (String(path).startsWith(dir + "/")) reads.push(path);
      return native.call(this, path, ...args);
    });
  }
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  draw();
  assert.ok(reads.length <= 16 * 10, `first frame: ${reads.length} path queries`);
  reads.length = 0;
  for (let i = 0; i < 10; i++) draw();
  assert.equal(reads.length, 0, "unchanged rows do not touch the file system");
});

test("rebuilding a thousand plain SDK prompts never walks the whole session for each message", (t) => {
  const entries = Array.from({ length: 1000 }, (_, i) => ({
    id: String(i),
    type: "message",
    message: { role: "user", content: "plain " + i },
  }));
  let walks = 0;
  fixture(t, {
    context: {
      sessionManager: {
        getEntry: (id) => entries[Number(id)],
        getBranch: () => {
          walks++;
          return entries.slice();
        },
      },
    },
  });
  for (const item of entries) new sdk.UserMessageComponent(item.message.content, undefined, 1, [], item.id);
  assert.ok(walks <= 1, `${walks} full branch reads`);
});
