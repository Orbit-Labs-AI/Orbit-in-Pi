import assert from "node:assert/strict";
import { test } from "node:test";
import { PageQuotes } from "../../src/replies/page-quotes.ts";
import { describeQuote, quoteFrom, withPassages } from "../../src/replies/quote.ts";
import { repliedIn, saved, withoutPassages } from "../../src/replies/replied.ts";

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
const noted = (prompt, quotes = QUOTES) => {
  const data = JSON.parse(JSON.stringify(saved({ prompt, quotes })));
  const entries = {
    other: { type: "custom", customType: "other", parentId: "note" },
    note: { type: "custom", customType: "orbit.rich-content.replies", data, parentId: "before" },
  };
  return repliedIn({ getEntry: (id) => entries[id] }, { parentId: "other" });
};

const PROMPTS = [
  ["a comment behind its chip stands below the passage", "[Reply #1] Why zero?", `${ONE}\n\nWhy zero?`],
  ["a chip without a comment", "[Reply #4]", FOUR],
  [
    "several, and words for all of them",
    "[Reply #1] Why?\n\n[Reply #2] A chart.\n\nThen update the summary.",
    `${ONE}\n\nWhy?\n\n${TWO}\n\nA chart.\n\nThen update the summary.`,
  ],
  ["a comment of several lines", "Hello\n\n[Reply #3] First\nsecond", `Hello\n\n${THREE}\n\nFirst\nsecond`],
  [
    "chips in the middle of a sentence stay there as names",
    "I think [Reply #1] denies [Reply #2].",
    `${ONE}\n\n${TWO}\n\nI think [Reply #1] denies [Reply #2].`,
  ],
  ["a chip in a list stays in it", "- [Reply #4] no\n- yes", `${FOUR}\n\n- [Reply #4] no\n- yes`],
  [
    "one named again at the beginning of a line stays there as a name",
    "[Reply #4] no\n[Reply #4] is it",
    `${FOUR}\n\nno\n[Reply #4] is it`,
  ],
  ["one named twice is quoted once", "[Reply #4] and [Reply #4]", `${FOUR}\n\n[Reply #4] and [Reply #4]`],
  ["a comment that quotes something itself", "[Reply #4] > said I", `${FOUR}\n\n> said I`],
  [
    "chips under each other, answered together",
    "[Reply #1]\n[Reply #4]\nBoth are wrong.",
    `${ONE}\n\n\n${FOUR}\n\n\nBoth are wrong.`,
  ],
  ["a chip nobody knows is text", "[Reply #9] what?", "[Reply #9] what?"],
  ["no chip at all", "Just words.", "Just words."],
];

for (const [what, prompt, sent] of PROMPTS)
  test(`the model gets the passage above the comment, and the prompt comes back as it was: ${what}`, () => {
    assert.equal(withPassages(prompt, QUOTES), sent);
    const replied = noted(prompt);
    assert.deepEqual(replied.quotes, QUOTES);
    assert.equal(withoutPassages(sent, replied), prompt);
    assert.equal(withoutPassages(`${sent}\n\n[PDF #5: /a.pdf]`, replied), `${prompt}\n\n[PDF #5: /a.pdf]`);
  });

test("a message that is not what was sent stays as it is, and so does one without a note", () => {
  const [, prompt, sent] = PROMPTS[0];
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
  assert.deepEqual(read({ prompt: "x", quotes }), { prompt: "x", quotes: new Map([[3, answer("c")]]) });
});

test("a long passage loses its middle between words, or else between characters as one sees them", () => {
  const source = { kind: "answer", title: "your answer" };
  const cut = (text) => quoteFrom({ text, source }).text;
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
  assert.deepEqual(quoteFrom({ text: " One\r\nTwo\u0007 ", source, comment: " so \n" }), {
    text: " One\nTwo ",
    source: { kind: "page", title: 'A "page" with lines', path: "/p.html" },
    comment: "so",
  });
  const good = { text: "x", source: { kind: "document", title: "t" } };
  assert.deepEqual(quoteFrom(good), good);
  for (const bad of [
    undefined,
    "x",
    { ...good, text: "  " },
    { ...good, text: 7 },
    { text: "x" },
    { text: "x", source: { kind: "tool", title: "t" } },
    { text: "x", source: { kind: "page" } },
  ])
    assert.equal(quoteFrom(bad), undefined, JSON.stringify(bad));
  assert.equal(quoteFrom({ ...good, source: { ...good.source, path: "/a\nb" } }).source.path, undefined);
  const long = quoteFrom({ text: "word ".repeat(1000), source: { ...good.source, title: "t".repeat(1000) } });
  assert.equal(long.source.title.length, 200);
  assert.ok(describeQuote(long).length < 520, "a caption is drawn with every frame");
});

test("a page marks what waits of its own file, not of another", () => {
  const quotes = new PageQuotes({ bar: () => ({}), marked() {}, quote() {} });
  const waiting = (id, path) => ({ id, text: "Same.", source: { kind: "document", title: "a", path, anchor: "[-1]" } });
  quotes.mark([waiting(1, "/a.md"), waiting(2, "/b.md")]);
  assert.deepEqual(quotes.events("/b.md", () => "b").marks().marks, [{ id: 2, text: "Same.", anchor: "[-1]" }]);
});

test("one line says where a passage is from and what is in it, without fences and rules", () => {
  for (const [quote, line] of [
    [QUOTES.get(1), "the answer · “The advantage is **positive**. · Its mean is zero.”"],
    [QUOTES.get(3), "report.pdf, page 4 · “> quoted · indented”"],
    [answer("| Name | Rate |\n|---|:---:|\n| Rex | 7 |"), "the answer · “Name | Rate · Rex | 7”"],
    [answer("```python\n  return x\n```"), "the answer · “return x”"],
    [answer("$$\nE = mc^2\n$$"), "the answer · “E = mc^2”"],
    [answer("---"), "the answer · “---”"],
  ])
    assert.equal(describeQuote(quote), line);
});

test("blank corners, clipboard indentation and whole emoji survive into the exact message", () => {
  const source = { kind: "document", title: "Prices", place: "Orders!B2:C3" };
  const text = "\tUSDC2\nUSDB3\t";
  assert.equal(
    withPassages("[Reply #1] Check", new Map([[1, quoteFrom({ source, text })]])),
    "[Reply #1] to “Prices”, Orders!B2:C3:\n\n> \tUSDC2\n> USDB3\t\n\nCheck",
  );
  for (const text of ["\tline\n  line", "🚀".repeat(3001)]) assert.equal(quoteFrom({ text, source }).text, text);
});
