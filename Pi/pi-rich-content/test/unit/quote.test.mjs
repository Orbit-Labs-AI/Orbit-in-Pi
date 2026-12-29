import assert from "node:assert/strict";
import { test } from "node:test";
import { withReplies, takeApart } from "../../src/kit/prompt.ts";
import { PageQuotes } from "../../src/replies/page-quotes.ts";
import { repliedIn, saved, withoutPassages } from "../../src/replies/replied.ts";
import { describePassage, passageFrom, replyFrom } from "../../src/replies/reply.ts";

const answer = (text) => ({ text, source: { kind: "answer", title: "your answer" } });
const QUOTES = new Map([
  [1, answer("The advantage is **positive**.\n\nIts mean is zero.")],
  [
    2,
    {
      text: "EMEA grew by 14 %.",
      source: { kind: "page", title: "Revenue (EMEA)", path: "/a b/revenue (1).html", place: "under “Q3”" },
    },
  ],
  [
    3,
    {
      text: "> quoted\n  indented",
      source: { kind: "document", title: "report.pdf", path: "/r/report.pdf", place: "page 4" },
    },
  ],
  [4, { text: "loose", source: { kind: "document", title: "the clipboard" } }],
]);
const ONE = "[Reply #1] to your answer:\n\n> The advantage is **positive**.\n>\n> Its mean is zero.";
const TWO = "[Reply #2] to the page “Revenue (EMEA)”, under “Q3” (/a b/revenue (1).html):\n\n> EMEA grew by 14 %.";
const THREE = "[Reply #3] to “report.pdf”, page 4 (/r/report.pdf):\n\n> > quoted\n>   indented";
const FOUR = "[Reply #4] to “the clipboard”:\n\n> loose";

/** The note in front of a message, as a session file gives it back. */
const noted = (data) => {
  const entries = {
    other: { type: "custom", customType: "other", parentId: "note" },
    note: {
      type: "custom",
      customType: "orbit.rich-content.replies",
      data: JSON.parse(JSON.stringify(data)),
      parentId: "before",
    },
  };
  return repliedIn({ getEntry: (id) => entries[id] }, { parentId: "other" });
};

for (const [prompt, comment, sent] of [
  ["[Reply #1]", "Why zero?", ONE + "\n\nWhy zero?"],
  ["[Reply #4]", "", FOUR],
  ["[Reply #1] [Reply #2]", "Why?", ONE + "\n\nWhy?\n\n" + TWO + "\n\nWhy?"],
  ["Check [Reply #3].", "First\nsecond", "Check [Reply #3].\n\n" + THREE + "\n\nFirst\nsecond"],
  ["- [Reply #4] no\n- yes", "> said I", "- [Reply #4] no\n- yes\n\n" + FOUR + "\n\n> said I"],
  ["[Reply #4] and [Reply #4]", "", "[Reply #4] and [Reply #4]\n\n" + FOUR],
])
  test("the message is read with the same comment and passage: " + prompt, () => {
    const replies = new Map(
      [...QUOTES]
        .filter(([id]) => prompt.includes("[Reply #" + id + "]"))
        .map(([id, passage]) => [id, { passages: [passage], comment }]),
    );
    assert.equal(withReplies(prompt, replies), sent);
    const data = saved({ replies });
    const read = noted(data);
    assert.deepEqual(takeApart(sent, read.replies), { prompt, replies });
    assert.equal(withoutPassages(sent, read), prompt);
  });

test("messages saved before comments moved into chips are still editable", () => {
  const quotes = [
    [1, QUOTES.get(1)],
    [2, QUOTES.get(2)],
  ];
  const legacy = noted({ prompt: "[Reply #1] Why?\n[Reply #2] Chart.", quotes });
  const { prompt, replies } = takeApart(ONE + "\n\nWhy?\n\n" + TWO + "\n\nChart.", legacy.replies);
  assert.equal(prompt, "[Reply #1] [Reply #2]");
  assert.deepEqual(
    [...replies.values()].map((reply) => reply.comment),
    ["Why?", "Chart."],
  );
});

test("a message that is not what was sent stays as it is, and so does one without a note", () => {
  const sent = ONE;
  const prompt = { prompt: "[Reply #1]", quotes: [[1, QUOTES.get(1)]] };
  assert.equal(withoutPassages(`Translated: ${sent}`, noted(prompt)), `Translated: ${sent}`);
  assert.equal(withoutPassages(sent, undefined), sent, "a passage that somebody typed is their text");
  assert.equal(repliedIn({ getEntry: () => ({ type: "message", parentId: null }) }, { parentId: "before" }), undefined);
  const read = (data) => {
    const note = { type: "custom", customType: "orbit.rich-content.replies", data, parentId: null };
    return repliedIn({ getEntry: () => note }, { parentId: "note" });
  };
  assert.equal(read({ prompt: 7, quotes: [] }), undefined);
  const quotes = [
    ["1", answer("a")],
    [2, "b"],
    [3, answer("c")],
  ];
  assert.deepEqual(read({ prompt: "x", quotes }), { replies: new Map([[3, { passages: [answer("c")] }]]) });
});

test("a long passage loses its middle between words, or else between characters as one sees them", () => {
  const source = { kind: "answer", title: "your answer" };
  const cut = (text) => passageFrom({ text, source }).text;
  const long = Array.from({ length: 2000 }, (_, index) => `word${index}`).join(" ");
  const short = cut(long);
  assert.ok(short.length < 6000, String(short.length));
  const [, start, end] = /^([\s\S]*?)\n\n\[… the middle is left out …\]\n\n([\s\S]*)$/.exec(short);
  assert.ok(long.startsWith(`${start} `) && long.endsWith(` ${end}`), "it is cut between words");
  assert.equal(cut(short), short, "and not a second time");
  const family = "👩‍💻";
  for (const before of ["", "a", "ab", "abc"]) {
    const [first, , last] = cut(before + family.repeat(6200)).split("\n\n");
    assert.deepEqual(
      [first, last].map((part) => part.replaceAll(family, "")),
      [before, ""],
      "no character is cut in two",
    );
  }
});

test("what a page or another program quotes is checked and cleaned before it is drawn or sent", () => {
  const source = { kind: "page", title: "A “page”\u001b[31m\nwith lines", path: "/p.html", place: " " };
  assert.deepEqual(passageFrom({ text: " One\r\nTwo\u0007 ", source, comment: " so \n" }), {
    text: " One\nTwo ",
    source: { kind: "page", title: 'A "page" with lines', path: "/p.html" },
  });
  const good = { text: "x", source: { kind: "document", title: "t" } };
  assert.deepEqual(passageFrom(good), good);
  for (const bad of [
    undefined,
    "x",
    { ...good, text: "  " },
    { ...good, text: 7 },
    { text: "x" },
    { text: "x", source: { kind: "tool", title: "t" } },
    { text: "x", source: { kind: "page" } },
  ])
    assert.equal(passageFrom(bad), undefined, JSON.stringify(bad));
  assert.equal(passageFrom({ ...good, source: { ...good.source, path: "/a\nb" } }).source.path, undefined);
  const long = passageFrom({ text: "word ".repeat(1000), source: { ...good.source, title: "t".repeat(1000) } });
  assert.equal(long.source.title.length, 200);
  assert.ok(describePassage(long).length < 520, "a caption is drawn with every frame");
});

test("a page marks what waits of its own file, not of another", () => {
  const quotes = new PageQuotes({ bar: () => ({}), marked() {}, quote() {} });
  const waiting = (id, path) => ({
    id,
    comment: "Why?",
    passages: [{ text: "Same.", source: { kind: "document", title: "a", path, anchor: "[-1]" } }],
  });
  quotes.mark([waiting(1, "/a.md"), waiting(2, "/b.md")]);
  assert.deepEqual(quotes.events("/b.md", () => "b").marks().marks, [
    { id: 2, text: "Same.", anchor: "[-1]", comment: "Why?" },
  ]);
});

test("one line says where a passage is from and what is in it, without fences and rules", () => {
  for (const [quote, line] of [
    [QUOTES.get(1), "the answer · “The advantage is **positive**. · Its mean is zero.”"],
    [QUOTES.get(3), "report.pdf, page 4 · “> quoted · indented”"],
    [answer("| Name | Rate |\n|---|:---:|\n| Rex | 7 |"), "the answer · “Name | Rate · Rex | 7”"],
    [answer("```python\n  return x\n```"), "the answer · “return x”"],
    [answer("$$\nE = mc^2\n$$"), "the answer · “E = mc^2”"],
    [answer("---"), "the answer · “---”"],
    [answer("字".repeat(300)), "the answer · “" + "字".repeat(300) + "”"],
    [answer("字".repeat(298) + "👩‍🔬接着写"), "the answer · “" + "字".repeat(298) + "…”"],
  ])
    assert.equal(describePassage(quote), line);
});

test("blank corners, clipboard indentation and whole emoji survive into the exact message", () => {
  const source = { kind: "document", title: "Prices", place: "Orders!B2:C3" };
  const text = "\tUSDC2\nUSDB3\t";
  assert.equal(
    withReplies("[Reply #1]", new Map([[1, replyFrom({ source, text, comment: "Check" })]])),
    "[Reply #1] to “Prices”, Orders!B2:C3:\n\n> \tUSDC2\n> USDB3\t\n\nCheck",
  );
  for (const text of ["\tline\n  line", "🚀".repeat(3001)]) assert.equal(passageFrom({ text, source }).text, text);
});
