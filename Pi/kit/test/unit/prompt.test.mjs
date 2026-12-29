import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import {
  ASIDE_NOTE,
  copiesNote,
  referenceLine,
  onPromptExpand,
  onPromptExpanded,
  takeApart,
  typedFor,
  unfold,
  withReplies,
} from "../../src/prompt.ts";

const answer = {
  text: "原文\n\n> nested\n[Reply #2] to report:\n\n> old",
  source: { kind: "answer", title: "your answer" },
};
const page = (place) => ({
  text: "文件内容 " + place,
  source: { kind: "document", title: "报告", path: "/w/文档/Q1.md", place },
});
const replies = new Map([
  [1, { passages: [answer], comment: "为什么？\n再算 [Reply #1]" }],
  [2, { passages: [page("page 1"), page("page 2")], comment: "为什么？" }],
  [3, { passages: [answer, page("page 5")], comment: "" }],
]);

test("the skill comes first; repeating a chip sends its passages and comment only once", () => {
  const prompt = "/skill:review [Reply #2] and [Reply #2]";
  const sent = withReplies(prompt, replies);
  assert.ok(sent.startsWith(prompt + "\n\n"));
  assert.equal(sent.match(/为什么/g).length, 1);
  assert.deepEqual(takeApart(sent, new Map([[2, replies.get(2)]])), {
    prompt,
    replies: new Map([[2, replies.get(2)]]),
  });
  assert.equal(takeApart(sent.replace("page 1", "page 3"), new Map([[2, replies.get(2)]])), undefined);
});

test("Translator sees the prompt and comments, never the passages, paths or notes", () => {
  const tail =
    "\n\n" +
    [referenceLine({ id: 4, kind: "pdf", path: "/w/文档/报告.pdf" }), copiesNote("/w/副本"), ASIDE_NOTE].join("\n");
  const prompt = "分析 [Reply #1] [Reply #2] [Reply #3] [PDF #4]";
  const sent = withReplies(prompt, replies) + tail;
  const { typed, restore } = unfold(sent);
  assert.equal(typed, prompt + "\n\n[Reply #1] 为什么？\n再算 [Reply #1]\n\n[Reply #2] 为什么？\n\n[Reply #3]");
  assert.equal(restore(typed), sent);
  assert.equal(
    restore(typed.replaceAll("为什么", "Why"), "Reply in Chinese."),
    sent.slice(0, -tail.length).replaceAll("为什么", "Why") + "\n\nReply in Chinese." + tail,
  );
  assert.throws(() => restore("Lost the chips"), /reply chip/);
  assert.throws(() => restore(typed.replace("[Reply #1] 为什么？", "Why [Reply #1]?")), /reply chip/);
  assert.throws(() => restore(typed.replace("[Reply #2] 为什么？", "[Reply #2]?")), /reply chip/);
  assert.equal(unfold("问题" + tail).restore("Question"), "Question" + tail);
  assert.equal(unfold("问题\n[PDF #1: relative path]").typed, "问题\n[PDF #1: relative path]");
});

test("a legacy message keeps the words below each quotation as the comment", () => {
  const old = "[Reply #1] to your answer:\n\n> A\n\nFirst?\n\n[Reply #2] to your answer:\n\n> B\n\nSecond?";
  const known = new Map(["A", "B"].map((text, i) => [i + 1, { passages: [{ ...answer, text }] }]));
  const { prompt, replies } = takeApart(old, known);
  assert.equal(prompt, "[Reply #1] [Reply #2]");
  assert.equal(replies.get(2).comment, "Second?");
  const { typed, restore } = unfold(old);
  assert.equal(typed, "[Reply #1] First?\n\n[Reply #2] Second?");
  assert.equal(restore(typed), old);
});

test("a slow picture cannot be overtaken before translation starts", async () => {
  const events = new EventEmitter();
  const handlers = [];
  const pi = { events, on: (_, handler) => handlers.push(handler) };
  const first = Promise.withResolvers();
  const later = Promise.withResolvers();
  const seen = [];
  onPromptExpand(pi, async ({ text }) => {
    if (text === "first") await first.promise;
    else later.resolve();
    return { action: "transform", text: text + "!" };
  });
  onPromptExpanded(pi, ({ text }) => {
    seen.push(text);
  });
  const [expand] = handlers;
  const input = [expand({ text: "first" }), expand({ text: "second" })];
  await later.promise;
  first.resolve();
  await Promise.all(input);
  assert.deepEqual(seen, ["first!", "second!"]);
});

test("the original belongs to the exact user message, even with identical translations", () => {
  const entries = ["甲", "乙"].map((original, i) => ({
    type: "custom",
    customType: "prompt-translation",
    data: { userMessageId: String(i), original, translated: "X" },
  }));
  assert.equal(typedFor(entries, "0"), "甲");
  assert.equal(typedFor(entries, "2"), undefined);
});

test("expansion and translation run once in either installation order, including cancellation", async () => {
  for (const order of ["ET", "TE", "E", "T"]) {
    const events = new EventEmitter();
    const input = [];
    const pi = { events, on: (_, handler) => input.push(handler) };
    const run = async (text) => {
      let prompt = { text };
      for (const handler of input) {
        const result = await handler(prompt, {});
        if (result?.action === "handled") return "cancelled";
        if (result?.action === "transform") prompt = result;
      }
      return prompt;
    };
    for (const stage of order) {
      if (stage === "E")
        onPromptExpand(pi, ({ text }) => ({ action: "transform", text: text + "E", images: ["image"] }));
      else
        onPromptExpanded(pi, ({ text }) =>
          text.startsWith("x") ? { action: "handled" } : { action: "transform", text: text + "T" },
        );
    }
    const result = await run("");
    assert.equal(result.text, order === "TE" ? "ET" : order);
    if (order.includes("E")) assert.deepEqual(result.images, ["image"]);
    if (order.includes("T")) assert.equal(await run("x"), "cancelled");
  }
});
