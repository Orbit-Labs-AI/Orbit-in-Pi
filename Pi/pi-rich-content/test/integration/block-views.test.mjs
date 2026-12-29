import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { documents } from "../support/documents.mjs";
import { deck, shape, slides, word } from "../support/ooxml.mjs";
import { writePdf } from "../support/pdf.mjs";
import { picking } from "../support/picking.mjs";
import { workbook } from "../support/workbooks.mjs";

const passagesOf = ({ passages }) => passages.map(({ source: { place }, text }) => [place, text]);
const line = (index) => `.row-list > [data-index="${index}"] .value`;
const at = (row, col) =>
  row ? `.row-list > [data-index="${row - 1}"] [data-col="${col}"]` : `.head [data-col="${col}"]`;
const START = [0.02, 0.5];

const CODE = `import x from "y";

export function first(a) {
  if (a) {
    b();
  }

  return c;
}

const second = 2;
`;

test("in code a line stands for its block, and a drag takes the lines between", async (t) => {
  const f = documents(t);
  const page = await f.open("code.ts", CODE);
  const picker = picking(f, page);
  await page.replies.select();
  await picker.hover(line(2), START);
  assert.equal(await picker.name(), "lines 3–9");
  await picker.press(line(2), START);
  await picker.press(line(4), START);
  assert.equal(await picker.count(), 2, "one line is taken out of the function");
  await picker.press(line(0), START);
  assert.deepEqual(passagesOf(await picker.reply()), [
    ["lines 3–4", "export function first(a) {\n  if (a) {"],
    ["lines 6–9", "  }\n\n  return c;\n}"],
    ["line 1", 'import x from "y";'],
  ]);
  await picker.drag(line(10), line(7), [START, START]);
  assert.deepEqual(passagesOf(await picker.reply()), [["lines 8–11", "  return c;\n}\n\nconst second = 2;"]]);
  await picker.hover(line(4), START);
  const names = [];
  for (const key of ["ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowRight", "ArrowRight", "ArrowDown"]) {
    await picker.key(key);
    names.push(await picker.name());
  }
  assert.deepEqual(names, ["lines 4–6", "lines 3–9", "lines 1–11", "lines 3–9", "lines 4–6", "line 8"]);
});

test("an entry of a tree stands for all that is in it, and is quoted with its path", async (t) => {
  const f = documents(t);
  const page = await f.open("values.json", '{"items":[{"name":"Pi","rate":42},{"name":"Rex","rate":7}],"total":49}');
  const picker = picking(f, page);
  await page.replies.select();
  await picker.press(line(2), START);
  await picker.press(line(8), START);
  assert.deepEqual(passagesOf(await picker.reply()), [
    ["$.items[0]", '0: { 2 }\n  name: "Pi"\n  rate: 42'],
    ["$.total", "total: 49"],
  ]);
});

test("a patch gives a hunk and a file as they were written", async (t) => {
  const f = documents(t);
  const file = (name, change) => `diff --git a/${name} b/${name}
--- a/${name}
+++ b/${name}
@@ -10,3 +10,4 @@
 const a = 1;
${change}
 end();`;
  const [one, two] = [file("src/a.ts", "-old();\n+fresh();\n+more();"), file("src/b.ts", "-gone();\n+here();")];
  const page = await f.open("fix.patch", `${one}\n${two}\n`);
  const picker = picking(f, page);
  await page.replies.select();
  await picker.press(line(3), START);
  await picker.press(line(9), START);
  const reply = await picker.reply();
  assert.deepEqual(await picker.marked(reply), [2, "#1", "#1"]);
  assert.deepEqual(passagesOf(reply), [
    ["src/a.ts, lines 10–13", one.split("\n").slice(3).join("\n")],
    ["src/b.ts, lines 10–12", two],
  ]);
});

const ORDERS = "Region,Sales,Year\nNorth,7.4,1\nSouth,3.1,2\nEast,9.9,3\nWest,5,4\n";

test("a table gives cells, rectangles, rows and columns, and names them as its file does", async (t) => {
  const f = documents(t);
  const page = await f.open("orders.csv", ORDERS);
  const picker = picking(f, page);
  await page.replies.select();
  await picker.press(at(1, 0));
  await picker.drag(at(2, 1), at(3, 2));
  await picker.press(at(0, 1));
  assert.equal(await picker.count(), 3);
  await picker.press(at(1, 0));
  assert.equal(await picker.count(), 2);
  assert.equal(await f.evaluate("document.querySelector('[aria-sort]')"), null, "a click on a name sorts nothing");
  const reply = await picker.reply();
  assert.deepEqual(passagesOf(reply), [
    ["rows 3–4, columns Sales–Year", "3.1\t2\n9.9\t3"],
    ["rows 1–5, column Sales", "Sales\n7.4\n3.1\n9.9\n5"],
  ]);
  assert.deepEqual(await picker.marked(reply), [2, "#1", "#1"]);
  await picker.hover(at(2, 1));
  const names = [];
  for (const key of ["ArrowDown", "ArrowRight", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowUp", "ArrowRight"]) {
    await picker.key(key);
    names.push(await picker.name());
  }
  assert.deepEqual(names, [
    "row 4, column Sales",
    "row 4, column Year",
    "row 4, column Sales",
    "row 4, column Region",
    "row 4",
    "row 3",
    "row 3, column Region",
  ]);
  names.length = 0;
  for (const key of ["ArrowUp", "ArrowUp", "ArrowRight", "ArrowUp", "ArrowDown", "ArrowDown"]) {
    await picker.key(key);
    names.push(await picker.name());
  }
  assert.deepEqual(names, [
    "row 2, column Region",
    "row 1, column Region",
    "row 1, column Sales",
    "column Sales",
    "row 1, column Sales",
    "row 2, column Sales",
  ]);
  await picker.key(" ");
  await picker.key("ArrowDown", 8);
  await picker.key("ArrowRight", 8);
  assert.deepEqual(passagesOf(await picker.reply()), [["rows 2–3, columns Sales–Year", "7.4\t1\n3.1\t2"]]);
});

test("rows that are chosen stay the same ones when the table is filtered or sorted meanwhile", async (t) => {
  const f = documents(t);
  const page = await f.open("orders.csv", ORDERS);
  const picker = picking(f, page);
  await page.replies.select();
  await picker.drag(at(2, 0), at(3, 0));
  await picker.press(at(4, 1));
  const before = await picker.frames();
  await f.click(page, ".tools input");
  await f.type(page, "st");
  await until(async () => (await f.evaluate("documentView().rows.length")) === 2, "only East and West are left");
  await until(async () => {
    const now = await picker.frames();
    return now.length === 2 && String(now) !== String(before);
  }, "East is still marked where it is now, and so is the number of West");
  assert.deepEqual(passagesOf(await picker.reply()), [
    ["rows 3–4, column Region", "South\nEast"],
    ["row 5, column Sales", "5"],
  ]);
});

const SALES = [
  ["Region", "Sales", "Year"],
  ["North", 7.5, 1],
  ["South", 3.25, 2],
  ["East", 9, 3],
  ["All", "=SUM(B2:B4)"],
];

test("a sheet gives cells, the rectangle of a drag, rows, columns and charts", async (t) => {
  const f = documents(t);
  const series = {
    categories: "Orders!$A$2:$A$4",
    values: "Orders!$B$2:$B$4",
    color: "4472C4",
    copies: [7.5, 3.25, 9],
  };
  const page = await f.open("orders.xlsx", workbook({ Orders: SALES }, { drawn: true, series }));
  const picker = picking(f, page);
  const boxOf = (top, left, bottom = top, right = left) =>
    f.evaluate(
      `globalThis.documentView?.().rects({ sheet: 0, top: ${top}, left: ${left}, bottom: ${bottom}, right: ${right} })[0]`,
    );
  await until(() => boxOf(1, 1).catch(() => undefined), "the sheet is drawn");
  const middle = async (row, column) => {
    const { bottom, left, right, top } = await boxOf(row, column);
    return [(left + right) / 2, (top + bottom) / 2];
  };
  await page.replies.select();
  await until(() => f.evaluate("!!documentView().blocks.first()"), "its cells are known");
  await picker.keys(" ", "ArrowDown", " ");
  assert.equal(await picker.count(), 2, "keys alone work as soon as the sheet is ready");
  assert.deepEqual(passagesOf(await picker.reply()), [
    ["Orders!A1", "Region"],
    ["Orders!A2", "North"],
  ]);
  await picker.drag(await middle(2, 1), await middle(3, 2));
  const [, row] = await middle(4, 1);
  await picker.press([20, row]);
  await picker.press([200, 300]);
  assert.equal(await picker.name(), "✓ Orders · chart 1");
  const reply = await picker.reply();
  assert.deepEqual(passagesOf(reply), [
    ["Orders!A2:B3", "North\t7.5\nSouth\t3.25"],
    ["Orders!A4:C4", "East\t9\t3"],
    ["Orders, chart 1 over A7:G21", "\tSeries 1\nNorth\t7.5\nSouth\t3.25\nEast\t9"],
  ]);
  assert.deepEqual(await picker.marked(reply), [3, "#1", "#1", "#1"]);
  await picker.hover(await middle(1, 2));
  const names = [];
  for (const key of ["ArrowDown", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowRight", "ArrowRight"]) {
    await picker.key(key);
    names.push(await picker.name());
  }
  assert.deepEqual(names, [
    "Orders · B2",
    "Orders · A2",
    "Orders · row A2:C2",
    "Orders · all cells",
    "Orders · row A2:C2",
    "Orders · A2",
  ]);
});

const paragraph = (text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const BREAK = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';

test("Word gives paragraphs, tables with their rows and cells, and runs over several pages", async (t) => {
  const f = documents(t);
  const cells = (...texts) => `<w:tr>${texts.map((text) => `<w:tc>${paragraph(text)}</w:tc>`).join("")}</w:tr>`;
  const body = [
    paragraph("First words here."),
    `<w:tbl>${cells("Name", "Rate")}${cells("Pi", "42")}${cells("Rex", "7")}</w:tbl>`,
    paragraph("Below the table."),
    BREAK,
    paragraph("On the second page."),
  ];
  const page = await f.open("report.docx", word(body.join("")));
  const picker = picking(f, page);
  const run = (index) => `[data-ooxml-selection-run][data-run-index="${index}"]`;
  await f.waitFor(run(0));
  const texts = await f.evaluate(
    "[...document.querySelectorAll('[data-page-index=\"0\"] [data-ooxml-selection-run]')].map((e) => e.textContent.trim())",
  );
  const at = (text) => run(texts.indexOf(text));
  await page.replies.select();
  await picker.hover(at("42"));
  const names = [await picker.name()];
  for (const key of ["ArrowDown", "ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowDown", "ArrowLeft"]) {
    await picker.key(key);
    names.push(await picker.name());
  }
  assert.deepEqual(names, [
    "page 1 · cell",
    "page 1 · cell",
    "page 1 · cell",
    "page 1 · row",
    "page 1 · table",
    "page 1 · paragraph",
    "page 1",
  ]);
  await picker.press(at("42"));
  await picker.drag(at("Pi"), at("Rex"));
  await picker.press(at("First"));
  const reply = await picker.reply();
  assert.deepEqual(passagesOf(reply), [
    ["page 1, 2 rows", "Pi\t42\nRex\t7"],
    ["page 1, paragraph", "First words here."],
  ]);
  assert.deepEqual(await picker.marked(reply), [2, "#1", "#1"]);
});

test("slides give their shapes, and the space between them the whole slide", async (t) => {
  const f = documents(t);
  const page = await f.open("deck.pptx", slides("North led", "in each quarter"));
  const picker = picking(f, page);
  await f.waitFor("[data-ooxml-selection-run]");
  await page.replies.select();
  await picker.press("[data-ooxml-selection-run]");
  assert.equal(await picker.name(), "✓ slide 1 · text");
  await picker.key("ArrowLeft");
  assert.equal(await picker.name(), "slide 1");
  const reply = await picker.reply();
  assert.deepEqual(passagesOf(reply), [["slide 1, text", "North led\nin each quarter"]]);
  assert.deepEqual(await picker.marked(reply), [1, "#1"]);
});

test("the first tap on a shape without words takes it, though nothing pointed at its slide before", async (t) => {
  const f = documents(t);
  const page = await f.open("deck.pptx", deck(shape("North led"), shape()));
  const picker = picking(f, page);
  await f.waitFor("[data-ooxml-selection-run]");
  await page.replies.select();
  await f.evaluate(
    '[...document.querySelectorAll("#stage *")].find((e) => getComputedStyle(e).overflowY === "auto" && e.scrollHeight > e.clientHeight).scrollTop = 500',
  );
  await picker.press('[data-slide-index="1"]', [0.2, 0.1]);
  assert.equal(await picker.name(), "✓ slide 2 · shape");
});

/** One page with a gray box on it and no text, as a scanner writes it. */
function scan() {
  const content = "0.6 g 100 300 300 200 re f";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let file = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const at = file.length;
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const start = file.length;
  const table = offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("");
  return `${file}xref\n0 5\n0000000000 65535 f \n${table}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
}

test("a PDF gives paragraphs of its lines, and a page without text the region of a drag", async (t) => {
  const f = documents(t);
  writePdf(join(f.directory, "book.pdf"), 0, 3);
  const book = await f.open("book.pdf");
  const reader = picking(f, book);
  await f.waitFor(".textLayer span");
  await book.replies.select();
  await reader.press(".page[data-page-number='1'] .textLayer span:nth-of-type(1)");
  const reply = await reader.reply();
  const [[place, text]] = passagesOf(reply);
  assert.match(place, /^page 1, paragraph/);
  assert.match(text, /^First chapter\nSection 1 - First chapter\nSection 2 - First chapter/);
  assert.deepEqual(await reader.marked(reply), [1, "#1"]);

  const paragraph =
    "订单在 11 月被写了两次，原因是工作进程在写入之后、确认之前退出：队列认为这条订单还没有处理，于是交给下一个进程再写一遍。 The worker retries it，这个问题只在负载较高时出现。";
  await f.open(
    "letter.html",
    `<style>@page { size: 120mm 150mm; margin: 15mm } body { margin: 0; font: 11pt/2.1 "Songti SC", serif; text-align: justify }</style>
    ${paragraph.replace("队列认为", "<b>队列认为</b>")}<br>床前明月光，<br>疑是地上霜。`,
  );
  writeFileSync(join(f.directory, "letter.pdf"), await f.print());
  const letter = await f.open("letter.pdf");
  const words = ".textLayer span:not(.markedContent)";
  await f.waitFor(words);
  await letter.replies.select();
  const person = picking(f, letter);
  await person.press(words);
  const said = await person.reply();
  assert.deepEqual(passagesOf(said), [["page 1, paragraph", paragraph]], "in the letters somebody typed, not radicals");
  assert.deepEqual(await person.marked(said), [1, "#1"]);
  await letter.replies.select(false);
  await f.dragText(letter, "订单在", "被写了两次");
  const dragged = await person.reply();
  assert.deepEqual(passagesOf(dragged), [["page 1", "订单在 11 月被写了两次"]], "a drag gives them too");

  writeFileSync(join(f.directory, "scan.pdf"), scan());
  const page = await f.open("scan.pdf");
  const picker = picking(f, page);
  await f.waitFor(".page canvas", "1");
  await page.replies.select();
  await picker.drag(".page", ".page", [
    [0.25, 0.4],
    [0.75, 0.6],
  ]);
  const region = await picker.reply();
  assert.deepEqual(passagesOf(region), [["page 1, region", "[from 25 % and 40 % to 75 % and 60 % of the page]"]]);
  assert.deepEqual(await picker.marked(region), [1, "#1"]);
  await picker.press(".page", [0.5, 0.5]);
  assert.deepEqual(passagesOf(await picker.reply()), [["page 1", "[page 1, without text]"]]);
});
