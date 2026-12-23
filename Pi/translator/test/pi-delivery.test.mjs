import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import test from "node:test";
import { QUEUE_KEY } from "../pi/input.mjs";
import { harness } from "./fixtures/pi-input.mjs";

test("delivery is staged at message_end and published before the next row, never inside either user hook", async () => {
  const h = harness();
  const result = await h.handler({ text: "请检查", source: "interactive" }, h.ctx);
  const message = { role: "user", content: result.text, timestamp: Date.now() };
  h.handler.messageStart({ message }, h.ctx);
  assert.equal(h.entries.length, 0);
  h.timeline.push("user");
  h.handler.messageEnd({ message }, h.ctx);
  assert.equal(h.entries.length, 0, "The host has not persisted message_end yet");
  h.branch.push({ type: "message", id: "actual-user", message });
  h.handler.messageStart({ message: { role: "assistant" } }, h.ctx);
  h.timeline.push("assistant");
  assert.deepEqual(h.timeline, ["user", "card", "assistant"]);
  assert.equal(h.entries[0][1].userMessageId, "actual-user");
  h.handler.messageEnd({ message }, h.ctx);
  h.handler.flush(h.ctx);
  assert.equal(h.entries.length, 1, "A repeated end event cannot publish twice");
});

test("identical retransmitted prompts get one card per delivered occurrence, including cache hits and duplicate events", async () => {
  const h = harness();
  const first = await h.handler({ text: "请检查", source: "interactive", streamingBehavior: "steer" }, h.ctx);
  const second = await h.handler({ text: "请检查", source: "interactive", streamingBehavior: "steer" }, h.ctx);
  assert.equal(h.entries.length, 0);
  assert.equal(h.calls.length, 1, "Cache is ready before either queued prompt is delivered");
  const message = h.deliver(first);
  h.handler.messageStart({ message }, h.ctx);
  h.handler.messageEnd({ message }, h.ctx);
  h.handler.flush(h.ctx);
  assert.equal(h.entries.length, 1);
  h.deliver(second);
  assert.equal(h.entries.length, 2);
  assert.notEqual(h.entries[0][1].requestId, h.entries[1][1].requestId);
  assert.notEqual(h.entries[0][1].userMessageId, h.entries[1][1].userMessageId);
  assert.equal(h.entries[1][1].reused, true);
});

test("different originals with indistinguishable queued translations are omitted rather than guessed", async () => {
  const h = harness();
  const first = await h.handler({ text: "请检查甲", source: "interactive", streamingBehavior: "followUp" }, h.ctx);
  const second = await h.handler({ text: "请检查乙", source: "interactive", streamingBehavior: "steer" }, h.ctx);
  h.deliver(second); // Steering may overtake a follow-up; FIFO text matching is unsafe.
  h.deliver(first);
  assert.equal(h.entries.length, 0);
  assert.equal(h.notifications.length, 0);
});

// Pi re-encodes every delivered image, so only the text and the number of images
// tell two prompts apart.
test("prompts told apart only by image bytes are omitted; changed text or image count never steals a card", async () => {
  const h = harness();
  const image = (data) => [{ type: "image", mimeType: "image/png", data }];
  const first = await h.handler({ text: "请检查甲", source: "interactive", images: image("A") }, h.ctx);
  const second = await h.handler({ text: "请检查乙", source: "interactive", images: image("B") }, h.ctx);
  h.deliver({ ...first, text: `${first.text} Extra` });
  h.deliver({ ...first, images: [] });
  assert.equal(h.entries.length, 0);
  h.deliver(second);
  h.deliver(first);
  assert.equal(
    h.entries.length,
    0,
    "Different originals with the same English and image count are omitted rather than guessed",
  );
});

test("a row whose images Pi re-encoded, noted or omitted still gets its original", async () => {
  const h = harness();
  const images = [
    { type: "image", mimeType: "image/png", data: "A" },
    { type: "image", mimeType: "image/bmp", data: "B" },
  ];
  const result = await h.handler({ text: "请检查", source: "interactive", images }, h.ctx);
  const notes =
    "[Image: original 4000x3000, displayed at 2000x1500. Multiply coordinates by 2.00 to map to original image.]\n" +
    "[Image omitted: could not be converted to a supported inline image format.]";
  h.deliver(result, {
    message: {
      role: "user",
      timestamp: Date.now(),
      content: [
        { type: "text", text: `${result.text}\n\n${notes}` },
        { type: "image", mimeType: "image/jpeg", data: "resized" },
      ],
    },
  });
  assert.deepEqual(
    h.entries.map(([, data]) => data.original),
    ["请检查"],
  );
  assert.equal(h.entries[0][1].imageCount, 2);
});

test("lines that only resemble Pi's image notes never stand in for a missing image or other text", async () => {
  const h = harness();
  const result = await h.handler(
    { text: "请检查", source: "interactive", images: [{ type: "image", mimeType: "image/png", data: "A" }] },
    h.ctx,
  );
  const row = (text, images = []) => ({
    message: { role: "user", timestamp: Date.now(), content: [{ type: "text", text }, ...images] },
  });
  h.deliver(
    result,
    row(
      `${result.text}\n\n[Image: original 10x10, displayed at 5x5. Multiply coordinates by 2.00 to map to original image.]`,
    ),
  );
  h.deliver(
    result,
    row(`${result.text}\n\nAnd more.\n[Image omitted: could not be converted to a supported inline image format.]`),
  );
  h.deliver(
    result,
    row(`${result.text}\n\n[Image omitted: could not be converted to a supported inline image format.]`, result.images),
  );
  assert.equal(h.entries.length, 0);
  h.deliver(result);
  assert.equal(h.entries.length, 1);
});

for (const order of ["before", "after"])
  test(`extension bypass ${order} a matching translation cannot inherit its original`, async () => {
    const h = harness();
    const bypass = () => h.handler({ text: "Please check.", source: "extension" }, h.ctx);
    if (order === "before") await bypass();
    const result = await h.handler({ text: "请检查", source: "interactive", streamingBehavior: "steer" }, h.ctx);
    if (order === "after") await bypass();
    h.deliver(result);
    h.deliver(result);
    assert.equal(h.entries.length, 0);
  });

test("input disabled cannot attach an earlier original to a bypassed Chinese echo", async () => {
  const h = harness();
  h.ctx.modelRegistry.streamSimple = () => ({
    result: async () => ({ stopReason: "stop", content: [{ type: "text", text: "请检查" }] }),
  });
  const result = await h.handler({ text: "请检查一下", source: "interactive" }, h.ctx);
  writeFileSync(process.env.TRANSLATOR_CONFIG, JSON.stringify({ enabled: false }));
  try {
    assert.deepEqual(await h.handler({ text: "请检查", source: "interactive" }, h.ctx), { action: "continue" });
    h.deliver(result);
    assert.equal(h.entries.length, 0);
  } finally {
    rmSync(process.env.TRANSLATOR_CONFIG);
  }
});

for (const boundary of ["invalidate", "dispose", "session", "branch", "settled", "cleared queue"]) {
  test(`${boundary} discards completed but undelivered input displays`, async () => {
    const h = harness();
    const result = await h.handler({ text: "请检查", source: "interactive", streamingBehavior: "steer" }, h.ctx);
    if (["invalidate", "dispose"].includes(boundary)) h.handler[boundary]();
    if (boundary === "session") h.ctx.sessionManager = { ...h.ctx.sessionManager };
    if (boundary === "branch") {
      h.deliver(result, { flush: false });
      h.branch.length = 0;
      h.handler.flush(h.ctx);
    } else {
      if (boundary === "settled") {
        h.queued = false;
        h.handler.settled({}, h.ctx);
      }
      if (boundary === "cleared queue") {
        h.queued = false;
        await h.handler({ text: "Please check.", source: "interactive" }, h.ctx);
      }
      h.deliver(result);
    }
    assert.equal(h.entries.length, 0);
    assert.equal(h.notifications.length, 0);
  });
}

test("a delayed flush never publishes an original out of transcript sequence", async () => {
  const h = harness();
  const result = await h.handler({ text: "请检查", source: "interactive" }, h.ctx);
  h.deliver(result, { flush: false });
  h.branch.push({ type: "message", id: "later", message: { role: "assistant", content: [] } });
  h.handler.flush(h.ctx);
  assert.equal(h.entries.length, 0);
});

test("skill and template lines Pi expands, and runs another Pi started, go out as typed; other slash and '!' lines translate", async () => {
  const h = harness();
  h.pi.getCommands = () => [
    { source: "skill", name: "skill:review" },
    { source: "prompt", name: "模板" },
    { source: "extension", name: "translator" },
  ];
  for (const text of ["/skill:review 请检查", "/模板 中文参数"]) {
    assert.deepEqual(await h.handler({ text, source: "interactive" }, h.ctx), { action: "continue" }, text);
  }
  h.handler.nested = () => true;
  assert.deepEqual(await h.handler({ text: "请检查", source: "interactive" }, h.ctx), { action: "continue" });
  assert.equal(h.calls.length, 0);
  // Pi sends these to the model: a path, a typo, an unknown skill, a '!' line sent with Alt+Enter.
  h.handler.nested = undefined;
  for (const text of ["/tmp 下面有什么文件？", "/skill:fxier 请修复", "/translator 中文", "!请检查第三个问题"]) {
    const before = h.calls.length;
    await h.handler({ text, source: "interactive", streamingBehavior: "followUp" }, h.ctx);
    assert.equal(h.calls.length, before + 1, `${text} is translated`);
  }
});

test("Esc or Alt+Up puts a translated queued prompt back in the editor as its original, and the queue line clears", async () => {
  const h = harness();
  const widgets = [];
  let editor = "";
  Object.assign(h.ctx.ui, {
    setWidget: (...args) => widgets.push(args),
    getEditorText: () => editor,
    setEditorText: (text) => {
      editor = text;
    },
  });
  await h.handler({ text: "请检查", source: "interactive", streamingBehavior: "steer" }, h.ctx);
  h.queued = false; // Pi emptied its queue into the editor, as the English it held.
  editor = "Please check.\n\n请再看一下";
  h.handler.afterKey(h.ctx);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(editor, "请检查\n\n请再看一下");
  assert.deepEqual(widgets.at(-1).slice(0, 2), [QUEUE_KEY, undefined]);
});

test("a prompt translated for Pi's queue shows its original above the editor until it is delivered", async () => {
  const h = harness();
  const widgets = [];
  h.ctx.ui.setWidget = (...args) => widgets.push(args);
  const result = await h.handler({ text: "请检查\n第二行", source: "interactive", streamingBehavior: "steer" }, h.ctx);
  assert.equal(widgets.length, 1);
  assert.equal(widgets[0][0], QUEUE_KEY);
  assert.deepEqual(widgets[0][1], ["Translator · Input · original · display only: 请检查"]);
  assert.deepEqual(widgets[0][2], { placement: "aboveEditor" });
  h.deliver(result);
  assert.deepEqual(widgets.at(-1).slice(0, 2), [QUEUE_KEY, undefined], "Delivered: its card follows the row instead");
  // An idle prompt never waits in a queue.
  const idle = harness();
  idle.ctx.ui.setWidget = (...args) => widgets.push(args);
  const before = widgets.length;
  await idle.handler({ text: "请检查", source: "interactive" }, idle.ctx);
  assert.equal(widgets.length, before);
});

test("a run that stops while a queued prompt is translated gives the prompt back to the TUI editor", async () => {
  const h = harness();
  const controller = new AbortController(),
    started = Promise.withResolvers();
  let editor = "draft typed meanwhile";
  Object.assign(h.ctx.ui, {
    getEditorText: () => editor,
    setEditorText: (text) => {
      editor = text;
    },
  });
  h.ctx.signal = controller.signal;
  h.ctx.modelRegistry.streamSimple = (_model, _context, options) => {
    started.resolve();
    return {
      result: () =>
        new Promise((_, reject) => options.signal.addEventListener("abort", () => reject(options.signal.reason))),
    };
  };
  const pending = h.handler({ text: "请检查", source: "interactive", streamingBehavior: "followUp" }, h.ctx);
  await started.promise;
  controller.abort();
  assert.deepEqual(await pending, { action: "handled" });
  assert.equal(editor, "draft typed meanwhile\n\n请检查");
  assert.match(h.notifications.at(-1)[0], /the run stopped while it was being translated; it is back in the editor/);
  // Ctrl+Alt+C cancels without giving anything back: the person chose to drop it.
  const own = harness();
  let edited = false;
  Object.assign(own.ctx.ui, {
    getEditorText: () => "",
    setEditorText: () => {
      edited = true;
    },
  });
  own.ctx.signal = new AbortController().signal;
  const ownStarted = Promise.withResolvers();
  own.ctx.modelRegistry.streamSimple = (_model, _context, options) => {
    ownStarted.resolve();
    return {
      result: () =>
        new Promise((_, reject) => options.signal.addEventListener("abort", () => reject(options.signal.reason))),
    };
  };
  const cancelled = own.handler({ text: "请检查", source: "interactive" }, own.ctx);
  await ownStarted.promise;
  own.handler.cancel();
  assert.deepEqual(await cancelled, { action: "handled" });
  assert.equal(edited, false);
});
