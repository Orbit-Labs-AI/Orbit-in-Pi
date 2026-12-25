import assert from "node:assert/strict";
import { appendFileSync, truncateSync } from "node:fs";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { pageInput } from "../../src/browser/page-keys.ts";
import { PageServer } from "../../src/browser/page-server.ts";
import { pageDocument } from "../../src/documents/document.ts";
import { documents } from "../support/documents.mjs";
import { book, foldedMail, laneDiagram } from "../support/formats.mjs";
import { tui } from "../support/host.mjs";

test("separate notebook outputs fail locally, while Markdown gets the document renderer and no network permission", async (t) => {
  const f = documents(t);
  const source = JSON.stringify({
    cells: [
      {
        cell_type: "markdown",
        source: String.raw`**“中文”**加粗 $a_1 * b * c_2$

$$\begin{pmatrix} a & b \\ c & d \end{pmatrix}$$`,
      },
      {
        cell_type: "code",
        source: "not run",
        outputs: [
          { data: { "text/html": "<script>" + "x".repeat(2 * 1024 ** 2) + "</script>", "text/plain": "Plot summary" } },
          {
            data: {
              "text/html":
                "<img src='https://example.invalid'><script>document.title='ran'</script><p onclick='alert(1)'>Kept text</p>",
            },
          },
          null,
          { output_type: "stream", text: "Final output" },
        ],
      },
      { cell_type: "markdown", source: "Conclusion" },
    ],
  });
  const page = await f.open("results.ipynb", source);
  assert.deepEqual(page.problems, []);
  assert.equal(await f.inspect("document.querySelectorAll('.katex').length"), 2);
  assert.equal(await f.element("strong", "e.textContent"), "“中文”");
  assert.match(await f.text(page), /omitted.*Plot summary[\s\S]*Kept text[\s\S]*Final output[\s\S]*Conclusion/);
  assert.equal(await f.inspect("document.querySelectorAll('.part script,.part [onclick],.part img').length"), 0);
  const { policy } = await pageDocument(page.file);
  assert.doesNotMatch(policy, /https?:|\*/);
  assert.match(policy, /default-src 'none'/);
});

test("mail keeps adjacent encoded words, the preferred alternative, a headerless part and a cut-off last part", async (t) => {
  const f = documents(t);
  const page = await f.open("letter.eml", foldedMail);
  const text = await f.text(page);
  assert.deepEqual(page.problems, [], text);
  assert.match(text, /关于季度报告的修改意见/);
  assert.match(text, /Chosen plain text[\s\S]*Headerless part[\s\S]*Newsletter[\s\S]*Last part[\s\S]*报告.pdf/);
  assert.match(text, /Incomplete multipart/);
  assert.doesNotMatch(text, /Redundant HTML|skip me/);
});

test("XHTML self-closing elements do not swallow a chapter, and a missing chapter does not hide the next", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "novel.epub",
    book(["<h1>Chapter One</h1><p>Before <b/>ordinary text</p>", "", "<h1>Last chapter</h1>"]),
  );
  assert.deepEqual(page.problems, []);
  assert.match(await f.text(page), /Chapter One[\s\S]*ordinary text[\s\S]*Chapter omitted[\s\S]*Last chapter/);
  assert.equal(await f.element("b", "e.textContent"), "");
  assert.equal(await f.inspect("document.querySelectorAll('article script').length"), 0);
});

test("drawings respect their containers; unsupported DOT syntax shows the original instead of spurious nodes", async (t) => {
  const f = documents(t);
  const page = await f.open("groups.drawio", laneDiagram);
  assert.deepEqual(page.problems, []);
  assert.deepEqual(
    await f.inspect(
      "[...document.querySelectorAll('svg rect[width=\"100\"]')].map(el=>[el.x.baseVal.value,el.y.baseVal.value])",
    ),
    [
      [70, 100],
      [430, 100],
    ],
  );
  const canvas = await f.open(
    "board.canvas",
    JSON.stringify({
      nodes: [
        {
          id: "a",
          x: 0,
          y: 0,
          width: 200,
          height: 120,
          text: "This note is long enough to need more than one line inside its card.",
        },
      ],
    }),
  );
  assert.ok(await f.element("svg text", "e.children.length>1 && e.getBBox().width<200"), await f.text(canvas));
  const dot = await f.open("compound.dot", "digraph { /* notes */ subgraph group { a -> b; } }");
  assert.match(await f.text(dot), /Shown as text:.*DOT[\s\S]*subgraph/);
  assert.equal(await f.inspect("document.querySelectorAll('svg').length"), 0);
});

test("JSON preserves the spelling of numbers and order of numeric keys", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "numbers.json",
    '{"2":"second","1":"first","huge":1e400,"rate":0.12345678901234567891,"n":1.10}',
  );
  assert.match(await f.text(page), /2: "second"\s+1: "first"\s+huge: 1e400\s+rate: 0.12345678901234567891\s+n: 1.10/);
});

test("numeric sorting works with byte units, thousands separators and exponents", async (t) => {
  const f = documents(t);
  for (const [i, size] of [1536 * 1024, 900, 3 * 1024, 20 * 1024, 12 * 1024 ** 2].entries())
    truncateSync(f.write("folder/" + i + ".bin", ""), size);
  const folder = await f.open("folder");
  await f.click(folder, 'button[title="Sort by Size"]');
  const values = () =>
    f.inspect("[...document.querySelectorAll('.row-list [data-col=\"0\"]')].map(cell=>cell.textContent)");
  assert.deepEqual(await values(), ["1.bin", "2.bin", "3.bin", "0.bin", "4.bin"]);
  const csv = await f.open("prices.csv", 'Price\n"1,234.50"\n999.00\n0.5\n1e-7\n-3\n');
  await f.click(csv, 'button[title="Sort by Price"]');
  const wanted = ["-3", "1e-7", "0.5", "999.00", "1,234.50"];
  assert.deepEqual(await values(), wanted);
  await f.click(csv, 'button[title="Sort by Price"]');
  assert.deepEqual(await values(), wanted.reverse());
});

test("numbered source preserves a real replacement character and long log lines split on character boundaries", async (t) => {
  const f = documents(t);
  const source = "// 替换字符 \uFFFD 的处理\nconst 名字 = '你好';";
  assert.equal((await f.text(await f.open("name.js", source))).trimEnd(), source);
  const page = await f.open(
    "long.log",
    "first\n" + "你好世界".repeat(60000) + "\nthird\nfourth\n" + "more\n".repeat(400),
  );
  await f.click(page, ".tools button:last-child");
  await f.waitFor(".record .value", "e.textContent.startsWith('你好世界')");
  assert.doesNotMatch(await f.text(page), /\uFFFD/);
  await page.controls.input(pageInput(tui, "g"));
  await page.controls.input({ kind: "text", text: "4" });
  await page.controls.input(pageInput(tui, "\r"));
  await f.waitFor(".match", "e.textContent.includes('fourth')");
  assert.equal(await f.element(".match .number", "e.textContent"), "4");
  appendFileSync(page.file, "one more\n");
  await page.refresh();
  await page.drawn();
  await f.waitFor(".at", "e.value==='4'");
});

test("a superseded row jump and search cannot overwrite the current view or leave a progress message", async (t) => {
  const f = documents(t);
  const page = await f.open("race.log", "abcdefghij\n".repeat(100_000));
  const answer = PageServer.prototype.answer;
  let pending;
  let returned = 0;
  t.mock.method(PageServer.prototype, "answer", async function (...args) {
    const response = await answer.apply(this, args);
    if (args[0].request.url.endsWith("/.pi/source/race.log")) {
      pending = Promise.withResolvers();
      await pending.promise;
      returned++;
    }
    return response;
  });
  const key = (value) => page.controls.input(pageInput(tui, value));
  const text = (value) => page.controls.input({ kind: "text", text: value });
  const jump = async (value) => {
    await key("g");
    await text(value);
    await key("\r");
  };
  try {
    await jump("60000");
    await until(() => !!pending, "an in-flight range");
    await jump("5");
    await f.waitFor(".match", "e.dataset.index==='4'");
    pending.resolve();
    await until(() => returned === 1, "late response returned");
    pending = undefined;
    await key("/");
    await text("missing");
    await key("\r");
    await until(() => !!pending, "an in-flight search");
    await text("x");
    pending.resolve();
    await until(() => returned === 2, "late search returned");
    await f.waitFor(".tools span", "e.textContent.startsWith('Bytes 1–')");
    assert.equal(await f.element(".record", "e.dataset.index"), "0");
  } finally {
    pending?.resolve();
  }
});
