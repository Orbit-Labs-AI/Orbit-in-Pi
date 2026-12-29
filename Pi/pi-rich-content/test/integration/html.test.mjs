import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { installAdapter } from "../../src/markdown/adapter.ts";
import { attribute, htmlToMarkdown, script } from "../../src/markdown/html.ts";
import { typeset } from "../../src/pictures/math-typeset.mjs";
import { formulas } from "../support/formulas.mjs";
import { tui, piVersion, plainTheme, styledTheme } from "../support/host.mjs";

const text = (lines) => lines.map((line) => strip(line).trimEnd()).join("\n");

function fixture(t, overrides = {}) {
  const oldCaps = tui.getCapabilities();
  tui.setCapabilities({ images: null, trueColor: true, hyperlinks: false });
  const state = { html: true, frames: "open" };
  const adapter = installAdapter(tui, piVersion, {
    enabled: () => true,
    images: () => false,
    placeholders: () => false,
    foreground: () => "#ffffff",
    math: () => undefined,
    warn: () => assert.fail("native fallback"),
    html: () => state.html,
    frames: () => state.frames,
    ...overrides,
  });
  t.after(() => {
    adapter.dispose();
    tui.setCapabilities(oldCaps);
  });
  const markdown = (source, theme = plainTheme) =>
    new tui.Markdown(source, 0, 0, theme, undefined, {
      transform: (value) =>
        adapter.transform(value, { messageType: "assistant", isStreaming: false, availableWidth: 80 }),
    });
  return { state, adapter, markdown };
}

const FENCE = "```";
/** Block HTML and Markdown that says the same. */
const SAME = [
  ["a title and a text", "<h2>Title</h2><p>One <b>bold</b> and <i>it</i>.</p>", "## Title\n\nOne **bold** and *it*."],
  ["nested lists", "<ul><li>a</li><li>b<ol><li>c</li></ol></li></ul>", "- a\n- b\n  1. c"],
  ["a list whose items nobody closed", "<ol start=3><li>a<li>b<ul><li>c</ul><li>d</ol>", "3. a\n4. b\n   - c\n5. d"],
  [
    "a table",
    "<table><tr><th>A</th><th>B|C</th></tr><tr><td>1</td><td><p>2</p><p>3</p></td></tr></table>",
    "| A | B\\|C |\n| --- | --- |\n| 1 | 2<br>3 |",
  ],
  [
    "a table whose rows nobody closed",
    "<table><thead><tr><th>A<th>B<tbody><tr><td>1<td>2<tr><td>3</table>",
    "| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | |",
  ],
  ["details", "<details><summary>More</summary>Hidden text</details>", "**▸ More**\n\nHidden text"],
  [
    "code",
    '<pre><code class="language-ts">\nconst a = <b>1</b> &lt; 2;\n\n  f();\n</code></pre>',
    FENCE + "ts\nconst a = 1 < 2;\n\n  f();\n" + FENCE,
  ],
  [
    "code with a fence in it",
    "<pre>" + FENCE + "\nx\n" + FENCE + "</pre>",
    "~~~~\n" + FENCE + "\nx\n" + FENCE + "\n~~~~",
  ],
  ["a quote", "<blockquote><p>quoted</p><pre>a\nb</pre></blockquote>", "> quoted\n>\n> ~~~\n> a\n> b\n> ~~~"],
  [
    "code in an item",
    "<ul><li>one<pre>a\n  b</pre></li><li>two</li></ul>",
    "- one\n\n  ~~~\n  a\n    b\n  ~~~\n\n- two",
  ],
  ["text after a list in its item", "<ul><li>a<ul><li>b</li></ul>c</li></ul>", "- a\n  - b\n\n  c"],
  ["lines", '<div align="center">x<br>y</div>', "x\\\ny"],
  ["powers and marks", "<p>mc<sup>2</sup> <u>u</u> <mark>m</mark></p>", "mc<sup>2</sup> <u>u</u> <mark>m</mark>"],
  ["scripts, styles and comments", "<!-- <script> --><script>if (a<b) '</script><style>p{}</style>kept", "kept"],
  ["references", "<p>caf&eacute; &amp; &#x4E2D; &copy 2024</p>", "café & 中 © 2024"],
  [
    "tags that are spelled out",
    "<p>Vec&lt;T&gt;, &lt;b&gt; and &amp;lt; are text</p>",
    "Vec\\<T>, \\<b> and \\&lt; are text",
  ],
  ["marks that are spelled out", "<p>&#42;not&#42; C:\\_x</p>", "\\*not\\* C:\\\\_x"],
  ["code in a line", "<p><code>a`b <b>c</b> &lt;br&gt; \\d*</code></p>", "``a`b c <br> \\d*``"],
  ["a link", '<p><a href="https://pi.dev/a_(b)?c&amp;d">Pi</a></p>', "[Pi](<https://pi.dev/a_(b)?c&d>)"],
  [
    "addresses in the text",
    "<p>https://example.org/?a=1&amp;b=2&amp;copy=3, a@example.org [x](https://example.org/?a&amp;b)</p>",
    "https://example.org/?a=1&b=2&copy=3, a@example.org [x](https://example.org/?a&b)",
  ],
  ["a title in a summary", "<details><summary><h3>Set up</h3></summary>x</details>", "**▸ Set up**\n\nx"],
  ["a whole document", "<!DOCTYPE html>\n<html><head><title>T</title></head><body><p>x</p></body></html>", "x"],
  [
    "a picture",
    '<div><img src="my logo (1).png" alt="A [logo]" width="200"></div>',
    "![A \\[logo\\]](<my logo (1).png>)",
  ],
  ["formulas", "<p>$a &lt; b$, \\(\\frac12\\)</p><p>$$\\sqrt x$$</p>", "$a < b$, \\(\\frac12\\)\n\n$$\\sqrt x$$"],
  [
    "formulas in a table",
    "<table><tr><td>$\\frac{1}{2}$</td><td>$|x|$</td><td>$\\|x\\|$</td></tr></table>",
    "| $\\frac{1}{2}$ | $\\|x\\|$ | $\\Vert{}x\\Vert{}$ |\n|---|---|---|",
  ],
];
for (const frames of ["open", "boxed"])
  test("block HTML is drawn like the Markdown that says the same: " + frames + " frames", async (t) => {
    const { markdown } = fixture(t, { frames: () => frames });
    tui.setCapabilities({ images: null, trueColor: true, hyperlinks: true });
    for (const [name, html, same] of SAME)
      await t.test(name, () => {
        for (const width of [60, 24])
          for (const place of ["", "> "]) {
            const draw = (text) => markdown(place + text.replaceAll("\n", "\n" + place), styledTheme).render(width);
            assert.deepEqual(draw(html), draw(same), place + width);
          }
      });
  });

const PICTURE = '<div><img src="bird.png" alt="bird"></div>';

test("a formula or a picture in an HTML block comes when it is there, like one outside of it", (t) => {
  let ready = false;
  const { adapter, markdown, state } = formulas(t, {
    visual(_source, _width, _scope, pending) {
      if (!ready) pending();
      return [ready ? "the picture" : "loading"];
    },
  });
  for (const [html, same] of [
    ["<div>$a+1$</div>", "$a+1$"],
    ["<p>one $a+2$ two</p>", "one $a+2$ two"],
    ["> <div>$$a+3$$</div>", "> $$a+3$$"],
    ["<table><tr><td>$a+4$</td></tr></table>", "| $a+4$ |\n|---|"],
    [PICTURE, "![bird](bird.png)"],
  ]) {
    [ready, state.ready] = [false, new Set()];
    adapter.invalidate();
    const answers = [markdown(html), markdown(same)];
    const [waiting, waitingToo] = answers.map((answer) => answer.render(40));
    assert.deepEqual(waiting, waitingToo);
    [ready, state.ready] = [true, true];
    assert.equal(adapter.refreshWaiting(), 2, html);
    const [come, comeToo] = answers.map((answer) => answer.render(40));
    assert.deepEqual(come, comeToo);
    assert.notDeepEqual(come, waiting, html);
  }
});

test("HTML in a draft, the input field, a thought or an unfinished answer reads no picture", (t) => {
  const read = [];
  const { adapter, markdown } = fixture(t, {
    visual: ({ source }) => [read.push(source) && "the picture"],
    thumbnail: (href) => void read.push(href),
  });
  const draw = (use, context) => {
    const answer = new tui.Markdown(PICTURE, 0, 0, plainTheme, undefined, {
      transform: (text) => adapter.transform(text, { messageType: "assistant", isStreaming: false, ...context }),
    });
    use?.call(adapter, answer);
    assert.match(text(answer.render(40)), /bird/);
  };
  draw(adapter.useDraft);
  draw(adapter.useInput);
  draw(undefined, { messageType: "assistant-thinking" });
  draw(undefined, { isStreaming: true });
  assert.deepEqual(read, []);
  markdown(PICTURE).render(40);
  assert.deepEqual(read, ["bird.png"]);
});

test("a formula in an HTML block leaves the rows under its picture empty on terminals without placeholders", (t) => {
  const image = typeset({ source: "\\frac{1}{2}", foreground: "#ffffff", emPx: 16 });
  const { markdown } = fixture(t, { images: () => true, math: () => image });
  tui.setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
  const [first, ...others] = markdown("<div>$$\\frac{1}{2}$$</div>").render(40);
  assert.match(first, /^ *\x1b_G/);
  assert.ok(others.length && others.every((row) => row === ""), "Pi crops a picture by its empty rows");
});

test("attributes and scripts of HTML read as they are written", () => {
  assert.equal(attribute(" href=\"a&amp;b\" title='x'", "href"), "a&b");
  assert.equal(script("2", "sup"), "²");
  assert.equal(script("i+1", "sub"), "_(i+1)", "characters without a Unicode subscript fall back to a readable form");
  assert.equal(script("n+1", "sup"), "ⁿ⁺¹");
});

test("HTML that nobody would write is read in one pass, too", () => {
  const started = performance.now();
  for (const part of ["<b>", "<a ", '<a "', "<script ", "<!--", "\\(", "$", "<li>", "<br>", "&lt;", "`", "<td>a|"])
    htmlToMarkdown("<div>" + part.repeat(20_000));
  assert.ok(performance.now() - started < 5000);
});

test("inline and block HTML render with the theme; render.html off shows the tags", (t) => {
  const { state, markdown } = fixture(t);
  const inline = markdown(
    "Press <kbd>Ctrl</kbd>+<kbd>C</kbd>, x<sup>2</sup>, H<sub>2</sub>O, <b>bold</b>, <u>u</u> and a<br>break.",
    styledTheme,
  ).render(80);
  assert.match(text(inline), /Press Ctrl\+C, x², H₂O, bold, u and a\nbreak\./);
  assert.ok(inline.join("").includes("\x1b[1m"), "bold uses the theme");
  const block = text(
    markdown("<table><tr><th>Name</th><th>Score</th></tr><tr><td>Pi</td><td>42</td></tr></table>").render(60),
  );
  assert.match(block, /Name\s+Score/);
  assert.match(block, /Pi\s+42/);
  assert.doesNotMatch(block, /<t[dhr]>/);
  const details = text(markdown("<details>\n<summary>Notes</summary>\n\nInside **md**\n</details>").render(60));
  assert.match(details, /▸ Notes/);
  assert.doesNotMatch(details, /<\/?details>|<\/?summary>/);
  state.html = false;
  const off = markdown("a <b>b</b>");
  assert.match(text(off.render(40)), /a <b>b<\/b>/);
});

test("<mark> highlights its text, and tags outside the supported set disappear while their text stays", (t) => {
  const { markdown } = fixture(t);
  const lines = markdown(
    'a <mark>key</mark> b <custom-tag>kept</custom-tag> <span class="x">span</span> <font color="red">font</font>.',
    styledTheme,
  ).render(80);
  assert.match(text(lines), /^a key b kept span font\.$/m);
  assert.match(
    lines.join(""),
    /\x1b\[7m(?:\x1b\[[\d;]*m)*key(?:\x1b\[[\d;]*m)*\x1b\[27m/,
    "marked text uses reverse video",
  );
});

test("render.cjkBold off leaves bold next to CJK labels exactly as Pi renders it", (t) => {
  const source = "**结论： **Passed";
  const native = text(new tui.Markdown(source, 0, 0, plainTheme).render(80));
  assert.match(native, /\*\*/, "Pi leaves this label literal");
  const state = { cjk: true };
  const { adapter, markdown } = fixture(t, { cjkBold: () => state.cjk });
  assert.doesNotMatch(text(markdown(source).render(80)), /\*\*/, "on: the label is bold");
  state.cjk = false;
  adapter.invalidate();
  assert.equal(text(markdown(source).render(80)), native);
});

test("open frames draw code, diagrams and tables without side borders, so a selection copies only the content", (t) => {
  const { state, markdown } = fixture(t);
  // Pi pads every Markdown row to the width; terminals and Pi's copy trim that trailing padding.
  const code = markdown("```ts\n  const x = 1;\nreturn x;\n```")
    .render(40)
    .map((line) => strip(line).trimEnd());
  assert.match(code[0], /^── ts ─+$/);
  assert.deepEqual(
    code.slice(1, 3),
    ["  const x = 1;", "return x;"],
    "no border, padding or trailing fill around the code",
  );
  assert.match(code[3], /^─+$/);
  const table = markdown("| Name | Count |\n| --- | ---: |\n| apple | 3 |")
    .render(40)
    .map((line) => strip(line).trimEnd());
  assert.deepEqual(table.filter(Boolean), ["Name   Count", "────────────", "apple      3"]);
  state.frames = "boxed";
  const boxed = markdown("```ts\nx\n```").render(30).map(strip);
  assert.match(boxed[0], /^╭─ ts/);
  assert.match(boxed[1], /^│ x\s+│$/);
});

test("CJK bold renders bold through the real Markdown renderer", (t) => {
  const { markdown } = fixture(t, { cjkBold: () => true });
  const lines = markdown("这是**“引用”**测试，以及**（说明）**内容。", styledTheme).render(80);
  assert.equal(text(lines), "这是“引用”测试，以及（说明）内容。");
  assert.ok(lines.join("").includes("\x1b[1m“引用”"), "the span is bold, not literal asterisks");
});

test("character references decode in prose, headings, links and table cells, never in code", (t) => {
  const { markdown } = fixture(t);
  const source = [
    "## R&amp;D &mdash; notes",
    "",
    "Tom &amp; Jerry: 5 &gt; 3, 2 &lt; 4, &#x4E2D;&#25991;, a&nbsp;b, &copy without semicolon.",
    "",
    "[R&amp;D](https://example.invalid) and **x &amp; y** and `&amp;` stays.",
    "",
    "| a &#124; b | c |",
    "|---|---|",
    "| x &amp; y | &lt;z&gt; |",
    "",
    "```",
    "if (a &amp;&amp; b) {}",
    "```",
  ].join("\n");
  const output = text(markdown(source).render(80));
  assert.match(output, /R&D — notes/);
  assert.match(output, /Tom & Jerry: 5 > 3, 2 < 4, 中文, a\xa0b, &copy without semicolon\./);
  assert.match(output, /R&D \(https:\/\/example\.invalid\/?\) and x & y and &amp; stays\./);
  assert.match(output, /a \| b/);
  assert.match(output, /x & y +<z>/);
  assert.match(output, /if \(a &amp;&amp; b\) \{\}/);
});

test("decoded references cannot inject terminal control sequences", (t) => {
  const { markdown } = fixture(t);
  const rows = markdown("Before &#x1b;]52;c;Zm9v&#x07; &#27;[31mred&#x9b;2J after").render(80);
  assert.equal(
    rows.some((row) => /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(row)),
    false,
  );
  assert.match(text(rows), /Before .*after/);
});

test("HTML entities never decode into terminal control, and HTML links pass the same check as Markdown links", () => {
  const control = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;
  assert.doesNotMatch(htmlToMarkdown("<div>&#27;]52;c;ZXZpbA==&#7;</div>"), control, "OSC 52 clipboard write");
  assert.doesNotMatch(htmlToMarkdown("<pre>&#x1b;[8mhidden&#x9b;</pre>"), control);
  assert.doesNotMatch(attribute('alt="&#27;[2Jcleared"', "alt"), control);
  assert.doesNotMatch(attribute('href="https://x.test/&#7;"', "href"), control);
});

test("an inline HTML link takes the Markdown link check, and sup and sub text carries no terminal control", (t) => {
  const { markdown } = fixture(t);
  const control = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;
  const bad = text(markdown('See <a href="javascript:alert(1)">the docs</a> now.').render(80));
  assert.match(bad, /the docs \(unsupported link\)/, "a script link is text that says so");
  assert.doesNotMatch(bad, /javascript:/);
  const good = text(markdown('See <a href="https://example.test/guide">the guide</a>.').render(80));
  assert.match(good, /the guide \(https:\/\/example\.test\/guide\)/);
  const rows = markdown("E = mc<sup>&#27;]52;c;ZXZpbA==&#7;2</sup> and H<sub>&#x1b;[8m2</sub>O").render(80);
  assert.equal(
    rows.some((row) => control.test(row)),
    false,
    "no OSC 52 or SGR from sup and sub",
  );
});
