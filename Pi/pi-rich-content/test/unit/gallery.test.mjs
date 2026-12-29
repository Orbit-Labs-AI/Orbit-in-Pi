import assert from "node:assert/strict";
import { test } from "node:test";
import { withReplies } from "../../src/kit/prompt.ts";
import { REPLIED, saved } from "../../src/replies/replied.ts";
import { markdownMedia, pictureItem, sessionMedia } from "../../src/viewer/media.ts";

const image = (data, mimeType = "image/png") => ({ type: "image", data, mimeType });
const say = (text) => ({ type: "text", text });
let count = 0;
const entry = (message) => ({ type: "message", id: `e${++count}`, message });
const result = (toolName, content, details) =>
  entry({ role: "toolResult", toolCallId: "c", toolName, content, details });

test("every picture of a session is found, named after its file where the text says so", () => {
  const items = sessionMedia([
    entry({
      role: "user",
      content: [say("Compare [Image #2] and [Image #5]"), image("u1"), image("u2", "image/jpeg")],
    }),
    result("read", [say("Read image file shots/plan.png [image/png]\nResized from 3024x1964"), image("r1")]),
    result("codemode", [
      say("Script completed"),
      say("[Image saved to /tmp/x/pi-codemode-5f1d52d11f2da1cf.png (image/png, 603.5KB)]"),
      image("c1"),
      say("[Image saved to /tmp/x/figure 3.png (image/png, 1.2MB)]"),
      image("c2"),
    ]),
    { type: "custom_message", id: "m", customType: "notes", display: true, content: [image("m1")] },
    { type: "model_change", id: "x", provider: "p", modelId: "m" },
    entry({ role: "assistant", content: [say("Plain answer")] }),
  ]);
  assert.deepEqual(
    items.map((item) => [item.title, item.data, item.path]),
    [
      ["[Image #2]", "u1", undefined],
      ["[Image #5]", "u2", undefined],
      ["plan.png", "r1", "shots/plan.png"],
      ["Picture from codemode", "c1", "/tmp/x/pi-codemode-5f1d52d11f2da1cf.png"],
      ["figure 3.png", "c2", "/tmp/x/figure 3.png"],
      ["notes", "m1", undefined],
    ],
  );
  assert.equal(new Set(items.map((item) => item.key)).size, items.length);
});

test("legacy numbers, repeated pixels and mentions do not collapse different attachments", () => {
  const user = (...content) => entry({ role: "user", content });
  const gallery = sessionMedia([
    user(say("[Image #1]"), image("same")),
    user(say("[Image #1] [Image #2]"), image("same"), image("third")),
    user(say("What did [Image #90] show?")),
    user(say("Compare [Image #1] with [Image #4]"), image("last")),
  ]);
  assert.deepEqual(
    gallery.map(({ key, data }) => [key, data]),
    [
      ["[Image #1]", "same"],
      ["[Image #2]", "same"],
      ["[Image #3]", "third"],
      ["[Image #4]", "last"],
    ],
  );
});

test("a picture beside a reply keeps its number, whatever the passage names", () => {
  const prompt = "[Reply #1] And [Image #2]?";
  const replies = new Map([
    [
      1,
      { passages: [{ text: "As [Image #7] shows.", source: { kind: "answer", title: "your answer" } }], comment: "" },
    ],
  ]);
  const note = { type: "custom", id: "n", parentId: null, customType: REPLIED, data: saved({ replies }) };
  const message = entry({ role: "user", content: [say(withReplies(prompt, replies)), image("u")] });
  assert.equal(sessionMedia([note, { ...message, parentId: "n" }])[0].title, "[Image #2]");
});

test("diagrams and picture references of answers stand between the pictures, in order", () => {
  const answer = "See ![Plot](plot.png)\n\n```mermaid\nflowchart LR\nA-->B\n```";
  const items = sessionMedia([
    result("read", [image("a")]),
    entry({ role: "assistant", content: [say(answer)] }),
    result("read", [image("b")]),
  ]);
  assert.deepEqual(
    items.map((item) => item.kind),
    ["picture", "link", "diagram", "picture"],
  );
  assert.equal(items[1].href, "plot.png");
  assert.equal(items[2].source, "flowchart LR\nA-->B");
  assert.deepEqual(markdownMedia("d", "no visuals here"), []);
});

test("an artifact stands once, where it was shown last, and keeps the pictures of every time", () => {
  const details = { title: "Board", path: "/a/board.html", bytes: 1, problems: [] };
  const items = sessionMedia([
    result("artifact", [say("…"), image("v1")], details),
    result("read", [image("p")]),
    result("artifact", [say("…"), image("v2")], { ...details, title: "Board 2" }),
    result("artifact", [say("Pass either html or path")], undefined),
  ]);
  assert.deepEqual(
    items.map((item) => [item.kind, item.title]),
    [
      ["picture", "Picture from read"],
      ["page", "Board 2"],
    ],
  );
  assert.deepEqual(items[1].pictures, ["v1", "v2"]);
  assert.equal(pictureItem(items, "v1"), items[1], "a click on an earlier picture opens the artifact");
  assert.equal(pictureItem(items, "p"), items[0]);
  assert.equal(pictureItem(items, "unknown"), undefined);
});
