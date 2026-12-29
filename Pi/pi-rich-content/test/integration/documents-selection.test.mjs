import assert from "node:assert/strict";
import { test } from "node:test";
import { documents } from "../support/documents.mjs";
import { word, workbook } from "../support/ooxml.mjs";
import { at, cell } from "../support/pages.mjs";

/** Drags from one place of the page to another, as a hand does, and returns what is selected then. */
async function drag(page, from, to) {
  await page.controls.press(at(...from), cell, 1);
  for (const part of [0.3, 0.6, 1])
    await page.controls.move(at(from[0] + (to[0] - from[0]) * part, from[1] + (to[1] - from[1]) * part), 1);
  await page.controls.release(at(...to), 1, true);
  return page.controls.selection();
}

const paragraph = (text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tableCell = (text) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${paragraph(text)}</w:tc>`;

test("Word: a selection keeps the paragraphs, and the cells of a table", async (t) => {
  const f = documents(t);
  const rows = [
    ["Region", "Sales"],
    ["North", "7.4"],
  ].map((row) => `<w:tr>${row.map(tableCell).join("")}</w:tr>`);
  const body = [
    '<w:p><w:r><w:t xml:space="preserve">First </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>paragraph</w:t></w:r></w:p>',
    paragraph("Second paragraph"),
    `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>${rows.join("")}</w:tbl>`,
  ];
  const page = await f.open("report.docx", word(body.join("")));
  const [from, to] = await f.waitFor(
    "[data-ooxml-selection-run]",
    `(() => {
      const boxes = [...document.querySelectorAll("[data-ooxml-selection-run]")].map((run) => run.getBoundingClientRect());
      const [first, last] = [boxes[0], boxes.at(-1)];
      return [[first.left + 1, first.top + first.height / 2], [last.right - 1, last.top + last.height / 2]];
    })()`,
  );
  assert.equal(await drag(page, from, to), "First paragraph\nSecond paragraph\nRegion\tSales\nNorth\t7.4");
});

test("a sheet: the cells under the drag are copied as spreadsheets exchange them", async (t) => {
  const f = documents(t);
  const text = (name, value) => `<c r="${name}" t="inlineStr"><is><t>${value}</t></is></c>`;
  const rows = `<row r="1">${text("A1", "Region")}${text("B1", "Say &quot;hi&quot;")}</row><row r="2">${text("A2", "North")}<c r="B2"><v>7.4</v></c></row>`;
  for (const [name, bytes] of [
    ["orders.xlsx", workbook(rows)],
    ["orders.csv", 'Region,"Say ""hi"""\nNorth,7.4\n'],
  ]) {
    const page = await f.open(name, bytes);
    const place = await f.waitFor(
      "#stage canvas, .record.head",
      `(()=>{
      const stage=document.querySelector("#stage").getBoundingClientRect();
      if (e.tagName==="CANVAS")return e.width && [[stage.left+70,stage.top+34],[stage.left+134,stage.top+54]];
      return [e.firstChild,document.querySelector('[data-index="0"] [data-col="1"]')].map(cell=>{
        const box=cell.getBoundingClientRect();return [box.x+10,box.y+box.height/2];
      });
    })()`,
    );
    assert.equal(await drag(page, ...place), 'Region\t"Say ""hi"""\nNorth\t7.4', name);
    await f.click(page, 'input[type="search"]');
    await page.controls.input({ kind: "text", text: "North" });
    assert.equal(await page.controls.selection(), "", "a caret in Find is not the previous selection of cells");
    const box = await f.waitFor(
      'input[type="search"]',
      "({x:e.getBoundingClientRect().left+4,y:e.getBoundingClientRect().top+10,w:e.getBoundingClientRect().width})",
    );
    assert.equal(
      await drag(page, [box.x + box.w - 20, box.y], [box.x, box.y]),
      "North",
      "the search field's own selection",
    );
  }
});

test("copying source, a tree and a patch keeps lines, indentation and columns without gutters", async (t) => {
  const f = documents(t);
  for (const [name, source, expected] of [
    ["code.ts", "let n=2;\n  n++;", "let n=2;\n  n++;"],
    ["values.json", '{"a":{"value":42}}', "$: { 1 }\n  a: { 1 }\n    value: 42"],
    ["changes.diff", "@@ -1 +1 @@\n-Before\n+After", "Before\tAfter"],
  ]) {
    const page = await f.open(name, source);
    const [from, to] = await f.inspect(`(()=>{
      const values=[...document.querySelectorAll('.record:not(.hunk) .value')];
      const first=values[0].getBoundingClientRect(),last=values.at(-1).getBoundingClientRect();
      return [[first.left+1,first.y+first.height/2],[last.right-1,last.y+last.height/2]];
    })()`);
    assert.equal(await drag(page, from, to), expected, name);
  }
});

test("a drag selects from wherever in a letter it begins, and begins anew on text that is selected", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "plain.html",
    "<!doctype html><body style='font: 16px sans-serif'><p>The advantage of an action.",
  );
  const [x, y] = await f.inspect(`(() => {
    const range = new Range();
    range.setStart(document.querySelector("p").firstChild, 6);
    range.setEnd(document.querySelector("p").firstChild, 7);
    const { left, right, top, height } = range.getBoundingClientRect();
    return [(left + right) / 2, top + height / 2];
  })()`);
  // A cell of a terminal begins at any fraction of a pixel.
  for (const past of [-0.6, 0.05, 0.3, 0.6, 1.2])
    assert.match(
      await drag(page, [x + past, y], [x + past + 80, y]),
      /^(?:v|a)?antage/,
      `${past} pixels past its middle`,
    );
  const again = await drag(page, [x + 30, y], [x + 60, y]);
  assert.match(again, /^\S{1,8} ?$/, "from the middle of what was selected");
});

test("dragging past the window and selecting all copy the logical rows, including those no longer drawn", async (t) => {
  const f = documents(t);
  const lines = Array.from({ length: 400 }, (_, i) => "line " + (i + 1));
  const page = await f.open("long.txt", lines.join("\n"));
  const point = (i, side) =>
    f.waitFor(
      '[data-index="' + i + '"] .value',
      `(()=>{const box=e.getBoundingClientRect();return [box.${side}+${side === "left" ? 1 : -1},box.top+box.height/2]})()`,
    );
  const start = await point(2, "left");
  await page.controls.press(at(...start), cell, 1);
  await page.controls.move(at(start[0] + 20, start[1] + 20), 1);
  await page.controls.wheel(at(300, 300), 0, 24 * 130);
  await f.waitFor(".row-list", "!e.querySelector('[data-index=\"2\"]')");
  const end = await point(147, "right");
  await page.controls.move(at(...end), 1);
  await page.controls.release(at(...end), 1, true);
  assert.equal(await page.controls.selection(), lines.slice(2, 148).join("\n"));
  await page.controls.input({ kind: "key", key: "a", code: "KeyA", keyCode: 65, modifiers: 4, event: "down" });
  assert.equal(await page.controls.selection(), lines.join("\n"));
  assert.ok(await f.inspect("document.querySelectorAll('.record').length<60"));
});
