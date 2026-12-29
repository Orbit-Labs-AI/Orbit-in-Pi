import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { documents } from "../support/documents.mjs";
import { slides, word, workbook } from "../support/ooxml.mjs";
import { writePdf } from "../support/pdf.mjs";
import { randomly } from "../support/random.mjs";

const WIDTHS = [320, 400, 480, 600, 800, 1200, 2000];
const FINGER = 44;

const lines = (count, make) => Array.from({ length: count }, (_, i) => make(i)).join("\n");
const REPORT = `# Report of the west region\n\n${lines(30, (i) => `Paragraph ${i}.\n`)}
## Orders

| Region | Orders | Revenue | Remark |
|---|---|---|---|
| North | 14 | 1,204.50 | counted again |
| West region | 987654321 | 24,090.00 | research-lab/large-context-reasoning-extended-preview-2026 |

~~~sh
node --enable-source-maps ./tools/release.mjs --output dist --test final --and one more --option
~~~
`;
const ORDERS = `Region,Orders,Remark\n${lines(40, (i) => `Region ${i},${i * 7919},"${i % 3 ? "" : `Counted again on 12 December after the return of two pallets, end ${i}`}"`)}`;

/** Every control one can see, and whether a finger hits it. */
const CONTROLS = `(() => {
  const all = [...document.querySelectorAll(":is(header, .index:not([hidden]), .tools) :is(button,input)")];
  return all.filter((e) => e.getClientRects().length).map((e) => {
    const { bottom, height, left, right, top, width } = e.getBoundingClientRect();
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    const inside = left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight;
    return { name: e.title || e.ariaLabel, height, width, isHit: inside && hit === e };
  });
})()`;
const namesOf = (controls) => controls.map(({ name }) => name);

test("the toolbar is one row at every width, a finger hits each button, and the menu has what has no room", async (t) => {
  const f = documents(t);
  writePdf(join(f.directory, "paper.pdf"), 0, 4);
  for (const [name, text, wanted] of [
    ["report.md", REPORT, ["Contents", "Previous page", "Next page", "Smaller", "Larger", "Show the source (v)"]],
    ["orders.csv", ORDERS, ["Contents", "Go to cell (A1)", "Smaller", "Larger", "Show the source (v)"]],
    ["paper.pdf", undefined, ["Contents", "Previous page", "Next page", "Smaller", "Larger", "Show the text (v)"]],
  ]) {
    const page = await f.open(name, text);
    for (const width of WIDTHS) {
      await page.resize(width, 440);
      await f.evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))");
      const where = `${name} at ${width}`;
      let controls = await f.evaluate(CONTROLS);
      const names = new Set(namesOf(controls));
      if (names.has("More (m)")) {
        await f.click(page, '[title="More (m)"]');
        controls = [...controls, ...(await f.evaluate(CONTROLS))];
      }
      assert.ok(
        controls.every(({ isHit }) => isHit),
        `${where}: ${JSON.stringify(controls)}`,
      );
      for (const { height, name: label, width: wide } of controls)
        assert.ok(height >= FINGER && wide >= FINGER, `${where}: ${label} ${wide}×${height}`);
      const all = new Set(namesOf(controls));
      for (const control of wanted) {
        const other = control.replace("the text", "the pages");
        assert.ok(all.has(control) || all.has(other), `${where}: ${control} in ${[...all]}`);
      }
      assert.ok(all.has("Find"), where);
      const { bar, side } = await f.evaluate(
        "({ bar: document.querySelector('header').offsetHeight, side: document.documentElement.scrollWidth - innerWidth })",
      );
      assert.deepEqual([bar, side], [FINGER + 1, 0], where);
      await f.key(page, "Escape");
      assert.equal(await f.element(".menu", "e.hidden"), true, "Escape closes the menu");
    }
  }
});

test("what is in the menu works there: the zoom, the source and the word about a document", async (t) => {
  const f = documents(t);
  const page = await f.open("report.md", REPORT);
  await page.resize(320, 440);
  await f.waitFor('[title="More (m)"]', "!e.hidden");
  await f.click(page, '[title="More (m)"]');
  await f.click(page, '.menu [title="Larger"]');
  await f.waitFor(".menu .scale", "e.textContent === '120%'");
  await f.click(page, '.menu [title="Show the source (v)"]');
  await f.waitFor(".layer .rows .value", "e.textContent === '# Report of the west region'");
  assert.equal(await f.element(".menu", "e.hidden"), true);
  await page.resize(1200, 440);
  await f.waitFor("header .scale", "e.textContent === '100%' && document.querySelector('[title=\"More (m)\"]').hidden");
  await f.click(page, 'header [title="Show the preview (v)"]');
  await f.waitFor(".article h1", "!document.querySelector('.layer')");
});

test("a search stays visible after rotation, and g reaches a page field that moved into the menu", async (t) => {
  const f = documents(t);
  writePdf(join(f.directory, "book.pdf"), 0, 6);
  const page = await f.open("book.pdf");
  await f.click(page, 'input[type="search"]');
  await f.type(page, "chapter");
  await page.resize(320, 440);
  await f.waitFor("header .done", "e.offsetWidth > 0");
  const search = await f.evaluate(CONTROLS);
  assert.ok(
    search.every(({ isHit }) => isHit),
    JSON.stringify(search),
  );
  assert.ok(namesOf(search).includes("End the search"));
  await f.key(page, "Escape");
  await f.waitFor(".menu .at", "!e.getClientRects().length");
  await f.key(page, "g", 71);
  assert.equal(await f.element(".at", "document.activeElement === e"), true, "go to the page number");
  await f.type(page, "3");
  await f.key(page, "Enter");
  await until(() => f.evaluate("documentView().place.at === 3"), "the requested page");
  assert.equal(await f.element(".menu", "e.hidden"), true, "the page is unobstructed");
});

test("rotating a document does not discard the active search or move the keyboard out of Find", async (t) => {
  const f = documents(t);
  const page = await f.open("stock.docx", word("<w:p><w:r><w:t>Stock in reserve</w:t></w:r></w:p>"));
  await page.resize(320, 440);
  await f.waitFor(".layer .article", "e.textContent.includes('Stock')");
  await f.key(page, "/", 191);
  await f.type(page, "Stock");
  await f.waitFor("output", "e.textContent === '1/1'");
  await page.resize(1200, 440);
  await f.evaluate(
    "new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))))",
  );
  await f.type(page, " in");
  assert.equal(await f.element('input[type="search"]', "e.value"), "Stock in");
  await f.key(page, "Escape");
  await f.key(page, "v", 86);
  await until(() => f.evaluate("documentView().unit === 'Page'"), "the page is still one key away");
});

test("long lines of code, logs and trees take as many lines as they need, and none lies on another", async (t) => {
  const f = documents(t);
  const { below, pick } = randomly(7);
  const parts = [
    "const total = ",
    "a.b(c[0]);",
    "    ",
    "\t",
    "核对表格，再比较",
    "👩‍💻🦊",
    "é",
    "();;)))",
    "https://example.org/a/b?c=d&e",
    " ",
  ];
  const text = lines(150, () => Array.from({ length: below(24) }, () => pick(parts)).join(""));
  const page = await f.open("server.log", text);
  const check = `(async () => {
    const root = document.querySelector(".rows");
    const wrong = [];
    for (let top = 0; top < root.scrollHeight; top += root.clientHeight) {
      root.scrollTop = top;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      let below;
      for (const row of root.querySelectorAll(".record")) {
        const [box, own] = [row, row.querySelector(".value")].map((e) => e.getBoundingClientRect());
        if (own.bottom > box.bottom + 1 || (below !== undefined && Math.abs(box.top - below) > 1)) wrong.push(row.textContent);
        below = box.bottom;
      }
    }
    return { wrong, side: root.scrollWidth - root.clientWidth, last: root.querySelector(".record:last-child .number").textContent };
  })()`;
  for (const width of [320, 390, 600, 1200]) {
    await page.resize(width, 440);
    await until(
      () => f.evaluate("documentView().room > 0 && document.querySelector('.rows').clientWidth === innerWidth"),
      "laid out",
    );
    const { last, side, wrong } = await f.evaluate(check);
    assert.deepEqual([wrong, side, last], [[], 0, "150"], `at ${width}`);
  }
  await page.resize(320, 440);
  await f.click(page, ".at");
  await f.evaluate("document.querySelector('.at').select()");
  await f.type(page, "80");
  await f.key(page, "Enter");
  await until(() => f.evaluate("documentView().place.at === 80"), "line 80 is on top");
  const { shown, top } = await f.evaluate(`(() => {
    const row = document.querySelector('[data-index="79"]');
    return { shown: row.className, top: row.getBoundingClientRect().top - document.querySelector(".rows").getBoundingClientRect().top };
  })()`);
  assert.deepEqual([shown, Math.round(top)], ["record match", 0]);
});

test("a patch shows both sides beside each other where there is room, and one below the other where there is not", async (t) => {
  const f = documents(t);
  const patch =
    "--- a/server.ts\n+++ b/server.ts\n@@ -1,3 +1,4 @@\n import http from 'node:http';\n-export const timeout = 4000; // before a request is given up\n+export const timeout = 9000; // before a request is given up, also for uploads\n+export const retries = 3;\n server.listen(80);\n";
  const page = await f.open("change.diff", patch);
  const shown = `[...document.querySelectorAll(".record:not(.hunk)")].map((row) =>
    [...row.querySelectorAll(".before, .after")].filter((side) => side.getClientRects().length)
      .map((side) => [side.className, side.querySelector(".value").textContent.slice(0, 30)]))`;
  await page.resize(400, 440);
  await f.waitFor(".rows.stacked", "true");
  assert.deepEqual(await f.evaluate(shown), [
    [["after", "import http from 'node:http';"]],
    [
      ["before", "export const timeout = 4000; /"],
      ["after", "export const timeout = 9000; /"],
    ],
    [["after", "export const retries = 3;"]],
    [["after", "server.listen(80);"]],
  ]);
  const gutter = await f.evaluate(`(() => {
    const rows = documentView();
    const { right } = rows.root.querySelector(".record:not(.hunk) .after .side-number").getBoundingClientRect();
    return [3, 4, 5, 6].map((i) => right - rows.boxOf(i, i).left);
  })()`);
  assert.ok(
    gutter.every((gap) => gap >= 0 && gap < 8),
    "numbers stay outside the frame: " + gutter,
  );
  await page.resize(1200, 440);
  await f.waitFor(".rows:not(.stacked)", "true");
  const beside = await f.evaluate(shown);
  assert.ok(beside.every((sides) => sides.length === 2));
  const widths = await f.evaluate(`(() => {
    const rows = documentView();
    const style = rows.root.style, put = style.setProperty;
    let writes = 0;
    style.setProperty = function (name, ...args) {
      if (name === "--side") writes++;
      return put.call(this, name, ...args);
    };
    try {
      rows.resize();
      return writes;
    } finally {
      delete style.setProperty;
    }
  })()`);
  assert.ok(widths <= 1, "one width for the whole patch, not per line or per scroll");
});

test("numbers end below each other, and a click on a cell says what its column has no room for", async (t) => {
  const f = documents(t);
  const page = await f.open("orders.csv", ORDERS);
  await page.resize(400, 440);
  const right = await f.evaluate(`[...document.querySelectorAll('.row-list [data-col="1"]')].map((e) => {
    const range = new Range();
    range.selectNodeContents(e);
    return Math.round(range.getBoundingClientRect().right);
  })`);
  assert.equal(new Set(right).size, 1);
  assert.equal(await f.element('.row-list [data-col="0"]', "getComputedStyle(e).textAlign"), "left");
  await f.evaluate(
    "document.querySelector('[data-index=\"0\"] [data-col=\"2\"]').scrollIntoView({ inline: 'center' })",
  );
  await f.click(page, '[data-index="0"] [data-col="2"]');
  const strip = "Remark" + "Counted again on 12 December after the return of two pallets, end 0";
  await f.waitFor(".whole-value", `!e.hidden && e.textContent === ${JSON.stringify(strip)}`);
  const covered = await f.evaluate(
    "document.querySelector('.scroller').getBoundingClientRect().bottom - document.querySelector('.whole-value').getBoundingClientRect().top",
  );
  assert.ok(covered <= 1, "nothing of the table is behind it");
  await f.click(page, '[data-index="1"] [data-col="2"]');
  await f.waitFor(".whole-value", "e.hidden");

  const cell = (name, value) => `<c r="${name}" t="inlineStr"><is><t>${value}</t></is></c>`;
  const long = "Quarterly figures of the west region, corrected";
  const sheet = await f.open(
    "orders.xlsx",
    workbook(
      `<row r="1">${cell("A1", long)}<c r="B1"><v>987654321012</v></c></row><row r="2">${cell("A2", "x")}</row>`,
    ),
  );
  await sheet.resize(400, 440);
  for (const [name, said] of [
    ["B1", "B1987654321012"],
    ["A2", undefined],
    ["A1", `A1${long}`],
  ]) {
    await f.click(sheet, ".at");
    await f.type(sheet, name);
    await f.key(sheet, "Enter");
    await f.waitFor(".whole-value", said ? `!e.hidden && e.textContent === ${JSON.stringify(said)}` : "e.hidden");
    await f.evaluate("document.querySelector('.at').value = ''");
  }
});

test("in ten rows a full cell leaves the grid usable and a tap returns to filtering", async (t) => {
  const f = documents(t);
  const page = await f.open("orders.csv", ORDERS);
  await page.resize(320, 160);
  await f.key(page, "g", 71);
  await f.type(page, "C2");
  await f.key(page, "Enter");
  await f.waitFor(".whole-value", "!e.hidden && e.textContent.includes('end 0')");
  const reachable = await f.evaluate(`(() => {
    const { bottom } = document.querySelector(".head").getBoundingClientRect();
    const row = document.elementFromPoint(innerWidth / 2, bottom + 15);
    return row?.getAttribute("role");
  })()`);
  assert.equal(reachable, "gridcell");
  await f.click(page, ".whole-value button");
  await f.click(page, ".tools input");
  await f.type(page, "Region 39");
  await f.waitFor(".tools span", "e.textContent === '1 row'");
});

test("a narrow slide opens with readable text, with the original design one press away", async (t) => {
  const f = documents(t);
  const deck = await f.open("deck.pptx", slides("Annual results", "Read the notes on page three."));
  await deck.resize(320, 240);
  await f.waitFor(".layer .article", "e.textContent.includes('Read the notes on page three.')");
  await f.key(deck, "v", 86);
  await f.waitFor(".switch-source", "e.textContent === 'Text'");
  assert.equal(await f.evaluate("documentView().unit"), "Slide");
});

test("Word and PDF open with their words where the pages are too small to read, until the user decides", async (t) => {
  const f = documents(t);
  const paragraph = (text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const report = await f.open("report.docx", word(paragraph("The words of the report.") + paragraph("And more.")));
  const words = ".layer .article";
  assert.equal(await f.element(words, "true"), null, "800 pixels show the page");
  await report.resize(400, 440);
  await f.waitFor(
    words,
    "/The words of the report/.test(e.textContent) && parseFloat(getComputedStyle(e.querySelector('p')).fontSize) >= 16",
  );
  await report.resize(800, 440);
  await until(async () => !(await f.element(words, "true")), "the page again");
  await f.click(report, '[title="Show the text (v)"]');
  await f.waitFor(words, "true");
  await report.resize(1200, 440);
  await report.resize(800, 440);
  assert.ok(await f.element(words, "true"), "what the user chose stays");

  writePdf(join(f.directory, "paper.pdf"), 0, 40);
  const paper = await f.open("paper.pdf");
  assert.equal(await f.element(words, "true"), null);
  await f.click(paper, '[title="Show the text (v)"]');
  await f.waitFor(words, "/Section 1/.test(e.textContent)");
  const read = () => f.evaluate("document.querySelectorAll('.layer .part:not(:empty)').length");
  assert.ok((await read()) < 40, "pages far away are not read yet");
  await f.click(paper, 'input[type="search"]');
  await f.type(paper, "Section 22");
  await until(async () => (await read()) === 40, "a search reads all of them");
  await f.waitFor("output", "/^1\\/\\d+$/.test(e.textContent)");
});

test("a table in a document breaks no word and no number, and nothing but a wide table scrolls sideways", async (t) => {
  const f = documents(t);
  const page = await f.open("report.md", REPORT);
  for (const width of [320, 400, 800]) {
    await page.resize(width, 440);
    const { broken, ends, side } = await f.evaluate(`(() => {
      const linesOf = (e) => { const r = new Range(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map((b) => Math.round(b.top))).size; };
      const cells = [...document.querySelectorAll("table :is(th,td)")];
      return {
        broken: cells.filter((e) => !/\\s|\\S{25}/.test(e.textContent) && linesOf(e) > 1).map((e) => e.textContent),
        ends: ["14", "987654321"].map((text) => { const r = new Range(); r.selectNodeContents(cells.find((e) => e.textContent === text)); return Math.round(r.getBoundingClientRect().right); }),
        side: [document.querySelector(".article"), ...document.querySelectorAll("pre")].map((e) => e.scrollWidth - e.clientWidth),
      };
    })()`);
    assert.deepEqual(broken, [], `at ${width}`);
    assert.equal(ends[0], ends[1]);
    assert.ok(
      side.every((rest) => rest <= 0),
      `at ${width}: ${side}`,
    );
  }
});
