import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { test } from "node:test";
import { Script } from "node:vm";
import { markdownPage, imageReferences, remoteImageHosts } from "../../src/documents/markdown-page.ts";
import { rasterData } from "../../src/pictures/assets.ts";

const body = (html) => /<main class="paper">([\s\S]*?)<\/main>/.exec(html)?.[1] ?? "";
const png = await fs.readFile(new URL("../../assets/demo.png", import.meta.url));

test("preview renders heading hierarchy, nested tasks, tables, quotes, highlighting, and footnotes", () => {
  const source =
    "# Title\n\n## Section\n\n### Detail\n\n- [x] Done\n  - Nested\n\n> Quote\n\n| A | B |\n|---|---|\n| one | two |\n\n```js\nconst value = 2;\n```\n\nA note[^a].\n\n[^a]: Footnote text.";
  const html = markdownPage(source);
  const output = body(html);
  assert.match(output, /<h1 id="title">Title<\/h1>/);
  assert.match(output, /<h2 id="section">Section<\/h2>/);
  assert.match(output, /<h3 id="detail">Detail<\/h3>/);
  assert.match(html, /aria-label="Document outline"/);
  assert.match(output, /<input[^>]*disabled/);
  assert.match(output, /<blockquote>/);
  assert.match(output, /class="table-wrap"/);
  assert.match(output, /class="hljs-keyword"/);
  assert.match(output, /data-footnote-ref/);
  assert.match(output, /Footnote text/);
  assert.doesNotMatch(html, /<script/);
});

test("preview bolds CJK emphasis the way the terminal renderer does", () => {
  for (const [source, expected] of [
    ["**“引用”**正文", "<strong>“引用”</strong>正文"],
    ["**加粗：**说明", "<strong>加粗：</strong>说明"],
    ["这是**（注释）**内容", "这是<strong>（注释）</strong>内容"],
    ["これは**「重要」**です", "これは<strong>「重要」</strong>です"],
    ["**注意：**请先**备份**数据", "<strong>注意：</strong>请先<strong>备份</strong>数据"],
    ["**优点：**速度快，**缺点：**内存高", "<strong>优点：</strong>速度快，<strong>缺点：</strong>内存高"],
    ["中文**加粗**中文", "中文<strong>加粗</strong>中文"],
    ["5**2 equals 25", "5**2 equals 25"],
  ])
    assert.equal(body(markdownPage(source)).trim(), `<p>${expected}</p>`, source);
});

test("footnotes still render when the answer opens with display math", () => {
  // marked-footnote expects its footnotes token first; a leading $$ block used to take that place and crash the preview.
  const output = body(markdownPage("$$\\frac{1}{2}$$\n\nA claim[^1].\n\n[^1]: The note."));
  assert.match(output, /class="equation"/);
  assert.match(output, /data-footnote-ref/);
  assert.match(output, /The note\./);
});

test("links use conventional heading anchors, unique slugs, and bounded local file targets", () => {
  const source =
    "# Hello **World**\n\n[Jump](#hello-world)\n\n# Hello World\n\n# A &amp; B\n\n## Energy $E=mc^2$\n\n" +
    "[Local](docs/readme.md) [Sibling](../sibling.html) [Outside](../../outside.html)";
  const html = markdownPage(source, { folder: "/synthetic-project/notes" });
  const output = body(html);
  assert.match(output, /id="hello-world"/);
  assert.match(output, /id="hello-world-1"/);
  assert.match(output, /id="a--b"/);
  assert.match(output, /id="energy-emc2"/);
  assert.match(output, /href="#hello-world"/);
  assert.match(output, /href="file:\/\/\/synthetic-project\/notes\/docs\/readme.md"/);
  assert.match(output, /href="file:\/\/\/synthetic-project\/sibling.html"/);
  assert.doesNotMatch(output, /href="[^"]*outside/);
  assert.match(html, /href="#energy-emc2">Energy E=mc\^2<\/a>/);
});

test("all supported math delimiters and math fences typeset; code, escapes, and currency stay literal", () => {
  const source =
    String.raw`Inline $x^2$ and \(E=mc^2\).

$$
x = \frac{-b \pm \sqrt{b^2-4ac}}{2a}
$$

\[
\int_0^1 x\,dx = \frac12
\]

` +
    "```math\na^2+b^2=c^2\n```\n\n" +
    "```plain-source\n$$\\frac{1}{2}$$\n```\n\n" +
    "Inline code: `$x^2$`. Prices: $5 and $10. Shell: $HOME/$PATH. Escaped: \\$x\\$.";
  const output = body(markdownPage(source));
  assert.equal((output.match(/<figure class="equation">/g) ?? []).length, 3);
  assert.equal((output.match(/class="katex"/g) ?? []).length, 5);
  assert.match(output, /<pre><code>\$\$\\frac\{1\}\{2\}\$\$<\/code>/);
  assert.match(output, /Prices: \$5 and \$10/);
  assert.match(output, /Shell: \$HOME\/\$PATH/);
  assert.match(output, /Escaped: \$x\$/);
});

test("a page typesets the commands the terminal has beyond KaTeX's", () => {
  const output = body(
    markdownPage(String.raw`$$\norm{x}+\ce{H2O}+\text{准确率}$$

$$\begin{multline}a\\b\end{multline}$$

$$\htmlClass{toolbar}{x}$$`),
  );
  assert.equal((output.match(/class="katex"/g) ?? []).length, 3);
  assert.doesNotMatch(output, /class="math-source"|class="[^"]*toolbar/);
});

test("nested display math is typeset in full previews, not only top-level blocks", () => {
  const output = body(markdownPage("> $$\\frac12$$\n\n- Example\n\n  $$x^2$$"));
  assert.equal((output.match(/class="equation"/g) ?? []).length, 2);
});

test("unsupported or malformed formulas preserve source and cannot enable trusted URL commands", () => {
  const output = body(
    markdownPage(String.raw`$$\notARealCommand{x}$$

$$\href{https://example.test/private}{click}$$

$$\frac{1}{`),
  );
  assert.match(output, /class="math-source"/);
  assert.match(output, /\\notARealCommand\{x\}/);
  assert.match(output, /\$\$\\frac\{1\}\{/);
  assert.doesNotMatch(output, /href="https:\/\/example.test/);
});

test("raw HTML, executable URLs, and embedded scripts cannot become active content", () => {
  const source =
    '<script>globalThis.attacked=1</script>\n\n<img src="https://example.test/leak" onerror="alert(1)">\n\n' +
    "[Bad](javascript:alert%281%29) [Encoded](jav&#x61;script:alert%281%29) [Good](https://pi.dev)";
  const html = markdownPage(source, { title: "<unsafe title>" });
  const output = body(html);
  assert.match(html, /<title>&lt;unsafe title&gt;<\/title>/);
  assert.match(output, /&lt;script&gt;/);
  assert.doesNotMatch(output, /<script|<img|javascript:/);
  assert.match(output, /href="https:\/\/pi.dev\/" rel="noreferrer noopener" target="_blank"/);
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /img-src data:/);
});

test("image discovery excludes literal code and math and resolves Markdown reference images", () => {
  const source =
    "![First][asset]\n\n[asset]: https://example.test/a.png\n\n" +
    "`![not an image](https://example.test/code.png)`\n\n```text\n![also literal](https://example.test/fenced.png)\n```\n\n" +
    String.raw`$$\text{![literal](https://example.test/math.png)}$$`;
  assert.deepEqual(imageReferences(source), ["https://example.test/a.png"]);
  assert.deepEqual(remoteImageHosts(source), ["example.test"]);
});

test("local images are self-contained, unavailable images keep alt text and safe references", () => {
  const html = markdownPage("![Chart](chart.png)\n\n![Remote](https://example.test/r.png)", {
    images: new Map([["chart.png", rasterData(png)]]),
  });
  const output = body(html);
  assert.match(output, /<img src="data:image\/png;base64,[^"]+" alt="Chart"/);
  assert.match(output, /Image: Remote/);
  assert.doesNotMatch(output, /<img[^>]*https:/);
});

test("repeated references cannot multiply embedded images beyond the document output budget", () => {
  const large = Buffer.alloc(8 * 1024 * 1024);
  png.copy(large);
  const html = markdownPage(Array(50).fill("![Repeated](large.png)").join("\n\n"), {
    images: new Map([["large.png", rasterData(large)]]),
  });
  assert.equal((body(html).match(/<img /g) ?? []).length, 2);
  assert.ok(Buffer.byteLength(html) < 25 * 1024 * 1024);
});

test("Mermaid uses only nonce-authorized bundled scripts and retains its original source", () => {
  const html = markdownPage("```mermaid\nflowchart LR\n A[Start] --> B[End]\n```");
  const nonce = /script-src 'nonce-([^']+)'/.exec(html)?.[1];
  assert.ok(nonce);
  assert.equal((html.match(/<script /g) ?? []).length, 2);
  assert.equal((html.match(new RegExp(`<script nonce="${nonce.replace(/[+]/g, "\\+")}"`, "g")) ?? []).length, 2);
  assert.match(html, /src="data:text\/javascript;base64,/);
  assert.doesNotMatch(html, /<script[^>]+src="https?:/);
  assert.match(body(html), /data-mermaid/);
  assert.match(body(html), /Diagram source/);
  assert.match(body(html), /A\[Start\] --&gt; B\[End\]/);
});

test("bundled browser scripts parse and the Mermaid bootstrap enforces strict mode and safe error fallbacks", async () => {
  const html = markdownPage("```mermaid\nflowchart LR\n A-->B\n```");
  const scripts = [...html.matchAll(/src="data:text\/javascript;base64,([^"]+)"/g)].map((match) =>
    Buffer.from(match[1], "base64").toString("utf8"),
  );
  assert.equal(scripts.length, 2);
  new Script(scripts[0]);
  const sources = [
    "flowchart LR\\n A-->B",
    "not-a-diagram",
    '%%{init:{"securityLevel":"loose"}}%%\\nflowchart LR\\n A-->B',
  ];
  const nodes = sources.map((textContent) => ({
    textContent,
    dataset: {},
    prepend(message) {
      this.message = message.textContent;
    },
  }));
  let settings;
  const rendered = [];
  const document = { documentElement: { dataset: {} }, querySelectorAll: () => nodes, createElement: () => ({}) };
  await new Script(scripts[1]).runInNewContext({
    document,
    matchMedia: () => ({ matches: false }),
    mermaid: {
      initialize: (value) => {
        settings = value;
      },
      render: async (_id, source) => {
        rendered.push(source);
        if (source === "not-a-diagram") throw new Error("Invalid");
        return { svg: "<svg></svg>" };
      },
    },
  });
  assert.equal(settings.securityLevel, "strict");
  assert.equal(settings.startOnLoad, false);
  assert.equal(settings.maxEdges, 500);
  assert.equal(nodes[0].innerHTML, "<svg></svg>");
  assert.equal(nodes[1].dataset.rendered, "error");
  assert.equal(nodes[2].dataset.rendered, "error");
  assert.equal(rendered.length, 2, "configuration directives never reach Mermaid");
  assert.equal(document.documentElement.dataset.diagramsReady, "true");
});

test("source and formula count limits preserve unsupported content without unlimited typesetting", () => {
  assert.throws(() => markdownPage("x".repeat(2 * 1024 * 1024 + 1)), /2 MB/);
  const html = markdownPage(Array(3002).fill("$$x^2$$").join("\n\n"));
  assert.equal((body(html).match(/class="katex"/g) ?? []).length, 3000);
  assert.equal((body(html).match(/class="math-source"/g) ?? []).length, 2);
});

test("a footnote label cannot inject markup into the preview", async () => {
  const html = await markdownPage(
    'Text[^x"><meta http-equiv="refresh" content="0;url=https://evil.example/p"><style>body{display:none}</style>].\n\n[^x"><meta http-equiv="refresh" content="0;url=https://evil.example/p"><style>body{display:none}</style>]: note\n',
  );
  const main = body(html);
  assert.doesNotMatch(main, /<meta http-equiv/i);
  assert.doesNotMatch(main, /<style>body\{display:none/);
});
