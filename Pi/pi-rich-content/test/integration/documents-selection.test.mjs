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
    await f.waitFor("#stage canvas", "e.width > 0");
    const { left, top } = await f.waitFor(
      "#stage",
      "({left:e.getBoundingClientRect().left,top:e.getBoundingClientRect().top})",
    );
    // Below the letters of the columns and right of the numbers of the rows.
    const place = (column, row) => [left + 70 + column * 64, top + 34 + row * 20];
    assert.equal(await drag(page, place(0, 0), place(1, 1)), 'Region\t"Say ""hi"""\nNorth\t7.4', name);
    await f.click(page, 'input[type="search"]');
    await page.controls.input({ kind: "text", text: "North" });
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
