import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_COMMENT_BYTES, replyFrom, WaitingReplies } from "../../src/replies/reply.ts";

const a = { text: "First", source: { kind: "answer", title: "your answer", anchor: "A" } };
const b = { text: "First", source: { ...a.source, anchor: "B" } };

test("old letters, one passage and several passages share one comment and its byte limit", () => {
  const legacy = { ...a, comment: "  Old answer\n " };
  assert.deepEqual(replyFrom(legacy), { passages: [a], comment: "Old answer" });
  assert.deepEqual(replyFrom({ passages: [legacy, b] }), { passages: [a, b], comment: "" });
  for (const passages of [[], [a, {}], [null, b], null]) assert.equal(replyFrom({ passages }), undefined);
  assert.equal(replyFrom({ ...a, comment: "界".repeat(Math.ceil(MAX_COMMENT_BYTES / 3)) }), undefined);
  assert.equal(replyFrom({ ...a, comment: "x".repeat(MAX_COMMENT_BYTES) }).comment.length, MAX_COMMENT_BYTES);
});

test("a stale edit becomes a new reply and cannot delete the new owner of the number", () => {
  const items = [{ id: 1, passages: [a], comment: "X" }];
  const waiting = new WaitingReplies({
    list: () => items,
    atCursor: () => 1,
    add: (reply) => items.push({ ...reply, id: items.length + 1 }) > 0,
    change: (id, comment) => {
      items[id - 1] = { ...items[id - 1], comment };
    },
    remove: (id) => items.splice(id - 1, 1),
  });
  let opened;
  waiting.onOpen((item) => {
    opened = item;
  });
  waiting.open(1);
  assert.equal(opened, waiting.atCursor());
  waiting.save({ ...opened, comment: "Y" }, opened.id);
  assert.equal(waiting.atCursor().comment, "Y");
  items[0] = { id: 1, passages: [b], comment: "Z" };
  assert.equal(waiting.remove(1, opened.passages), false);
  waiting.save({ ...opened, comment: "W" }, opened.id);
  assert.deepEqual(
    items.map(({ comment }) => comment),
    ["Z", "W"],
  );
  waiting.remove(2);
  assert.deepEqual(
    items.map(({ comment }) => comment),
    ["Z"],
  );
  waiting.dispose();
});

test("several passages share the room of one, and the short ones keep all their words", () => {
  const passage = (text) => ({ text, source: { kind: "document", title: "a.md", path: "/a.md" } });
  const long = (letter) => Array.from({ length: 900 }, (_, i) => `${letter}${i}`).join(" ");
  const reply = replyFrom({ comment: "", passages: [passage("Short."), passage(long("a")), passage(long("b"))] });
  const [short, one, other] = reply.passages.map(({ text }) => text);
  assert.equal(short, "Short.");
  for (const [text, letter] of [
    [one, "a"],
    [other, "b"],
  ])
    assert.match(text, new RegExp(`^${letter}0 .*left out.* ${letter}899$`, "s"));
  assert.ok(one.length + other.length <= 6000 && one.length > 2500, String([one.length, other.length]));
  assert.deepEqual(replyFrom(reply), reply, "checked once more on its way it stays the same");
  const many = replyFrom({ comment: "", passages: Array.from({ length: 80 }, () => passage(long("c"))) });
  assert.ok(many.passages.every(({ text }) => text.length <= 160 && text.startsWith("c0 c1") && text.endsWith("c899")));
  assert.deepEqual(replyFrom(many), many);
});
