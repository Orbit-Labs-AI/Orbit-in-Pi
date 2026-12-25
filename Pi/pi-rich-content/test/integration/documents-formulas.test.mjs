import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { PageServer } from "../../src/browser/page-server.ts";
import { readZipRecords, writeZip } from "../../vendor/xlcalc/xlcalc.mjs";
import { documents } from "../support/documents.mjs";
import { xlsx } from "../support/office.mjs";
import { openpyxl, stored, workbook, xlsxWriter } from "../support/workbooks.mjs";

// The drawing engine also requires the stylesheet of an Office workbook.
async function spreadsheet(...args) {
  const parts = readZipRecords(workbook(...args));
  const styles = readZipRecords(xlsx).get("xl/styles.xml");
  return Buffer.from(await writeZip([...parts.values(), styles]));
}

test("the Excel reader fills missing results, including chart bars and the text Pi searches", async (t) => {
  const f = documents(t);
  const answer = PageServer.prototype.answer;
  t.mock.method(PageServer.prototype, "answer", async function (request, frame) {
    const result = await answer.call(this, request, frame);
    if (!request.request.url.endsWith("/dist/xlsx.mjs")) return result;
    result.body = Buffer.from(`
      export * from "./xlsx.mjs?engine";
      import {XlsxWorkbook as Engine} from "./xlsx.mjs?engine";
      export const XlsxWorkbook = { load(...args) {
        const counts=document.body.dataset;
        counts.parses=Number(counts.parses || 0)+1;
        return Engine.load(...args);
      }};
    `).toString("base64");
    return result;
  });
  for (const [name, formula, copies] of [
    ["openpyxl.xlsx", openpyxl, undefined],
    ["writer.xlsx", xlsxWriter, [0, 0]],
  ]) {
    const file = await spreadsheet(
      {
        Sales: [
          ["City", "Jan", "Feb", "Total"],
          ["Rome", 12, 30, "=SUM(B2:C2)"],
          ["Lima", 2, 8, "=B3+C3"],
        ],
      },
      {
        formula,
        series: { categories: "Sales!$A$2:$A$3", values: "Sales!$D$2:$D$3", color: "19BD73", copies },
        // Also take the path that displays a larger workbook while its formulas are still running.
        change: (xml) => (copies ? xml.padStart(520_000) : xml),
      },
    );
    const page = await f.open(name, file);
    assert.deepEqual(page.problems, []);
    assert.match(await f.text(page), /Rome \| 12 \| 30 \| 42/);
    if (!copies)
      assert.equal(
        await f.inspect("document.body.dataset.parses"),
        "1",
        "a small calculated workbook is parsed just once",
      );
    assert.equal(await f.element(".note", "e.textContent"), "Calculated");
    await until(
      () =>
        f.inspect(`[...document.querySelectorAll("#stage canvas")].some(canvas => {
        if (!canvas.width || !canvas.height) return false;
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.canvas.width = canvas.width;
        ctx.canvas.height = canvas.height;
        ctx.drawImage(canvas, 0, 0);
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let painted = 0;
        for (let i=0; i<pixels.length; i+=4)
          if (pixels[i]===25 && pixels[i+1]===189 && pixels[i+2]===115) painted++;
        return painted > 500;
      })`),
      () => name + ": no bars in the chart",
    );
    await f.click(page, 'input[type="search"]');
    await page.controls.input({ kind: "text", text: "42" });
    await f.waitFor("output", "e.textContent==='1/1'");
    assert.deepEqual(readFileSync(join(f.directory, name)), file);
  }
});

test("a formula over the calculation limit leaves the original sheet readable", async (t) => {
  const f = documents(t);
  const file = await spreadsheet({ Sales: [["Total", "=SUM(_xlfn.SEQUENCE(1000000,3))"]] });
  const page = await f.open("large.xlsx", file);
  assert.match(await f.text(page), /Total/);
  assert.equal(await f.element(".note", "e.textContent"), "Not calculated");
  assert.equal(page.problems.length, 1);
  assert.match(page.problems[0], /over the limit/);
});

test("the reader keeps saved results and shows the source of a formula it cannot calculate", async (t) => {
  const f = documents(t);
  const saved = await f.open("saved.xlsx", await spreadsheet({ Sheet: [[stored("1+1", 29)]] }));
  assert.deepEqual(saved.problems, []);
  assert.match(await f.text(saved), /29/);
  assert.ok(await f.element(".note", "e.hidden"));
  const page = await f.open("unknown.xlsx", await spreadsheet({ Budget: [["=MyAddin( 1 )", "=2+2"]] }));
  assert.match(await f.text(page), /=MyAddin\( 1 \) \| 4/);
  assert.equal(page.problems.length, 1);
  assert.match(page.problems[0], /1 formula.*Budget!A1: =MyAddin\( 1 \)/);
});
