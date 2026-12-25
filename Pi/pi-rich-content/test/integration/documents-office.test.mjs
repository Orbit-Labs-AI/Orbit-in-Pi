import assert from "node:assert/strict";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { pageInput } from "../../src/browser/page-keys.ts";
import { PageServer } from "../../src/browser/page-server.ts";
import { documents } from "../support/documents.mjs";
import { tui } from "../support/host.mjs";
import * as legacy from "../support/legacy-office.mjs";
import * as office from "../support/office.mjs";
import { word, workbook } from "../support/ooxml.mjs";
import { readerKeys } from "../support/reader-keys.mjs";

test("Office and OpenDocument readers draw the document and find its text in Chrome", async (t) => {
  const f = documents(t);
  for (const [extension, bytes] of Object.entries({ ...office, ...legacy })) {
    await t.test(extension, async () => {
      const page = await f.open("report." + extension, bytes);
      const text = await f.text(page);
      const problem = () => [extension, text, ...page.problems].join(" ");
      assert.ok(page.reader, await problem());
      assert.deepEqual(page.problems, [], await problem());
      assert.match(text, /OrbitText|Only a picture/);
      await f.waitFor("canvas", "e.width > 0 && e.height > 0");
      await f.click(page, 'input[type="search"]');
      await page.controls.input({ kind: "text", text: "OrbitText" });
      await until(async () => await f.element("output", "e.textContent==='1/1'"), extension + " search match");
      await readerKeys(f, page);
      const before = await f.element(".scale", "parseInt(e.textContent)");
      assert.equal(page.zoom(1), true);
      await f.waitFor(".scale", `parseInt(e.textContent)>${before}`);
      assert.deepEqual(page.problems, [], extension);
    });
  }
});

test("Word paints the opening page while later pages are still being laid out, but the report waits", async (t) => {
  const f = documents(t);
  const answer = PageServer.prototype.answer;
  // Keep the actual parser and viewer. Give the engine a deterministic, externally released last page.
  t.mock.method(PageServer.prototype, "answer", async function (request, frame) {
    const result = await answer.call(this, request, frame);
    if (!request.request.url.endsWith("/dist/docx.mjs")) return result;
    result.body = Buffer.from(`
      export * from "./docx.mjs?engine";
      import {DocxDocument as Engine} from "./docx.mjs?engine";
      export const DocxDocument = { async load(bytes, options) {
        const book = await Engine.load(bytes, options);
        const done = new Promise(resolve => document.addEventListener('finish-layout', resolve, {once:true}));
        const complete = book.waitUntilLayoutComplete.bind(book);
        book.waitUntilLayoutComplete = () => Promise.all([complete(), done]);
        if (!options.progressiveLayout) await done;
        return book;
      }};
    `).toString("base64");
    return result;
  });
  const paragraphs = "<w:p><w:r><w:t>OrbitText with a long list of sections.</w:t></w:r></w:p>".repeat(750);
  const page = await f.browser.page(f.write("progressive.docx", word(paragraphs)));
  await page.resize(800, 600);
  await page.refresh();
  let settled = false;
  const ready = page.drawn().then(() => {
    settled = true;
  });
  try {
    await f.waitFor("#stage canvas", "e.width > 0 && e.height > 0 && e.checkVisibility()");
    assert.equal(settled, false);
  } finally {
    await f.inspect("document.dispatchEvent(new Event('finish-layout'))");
  }
  await ready;
  assert.match(await f.text(page), /OrbitText/);
});

test("a workbook jumps to a cell, sorts as a table and returns to the same selection", async (t) => {
  const f = documents(t);
  const text = (ref, value) => `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
  const rows = [
    ["Product", "Price"],
    ["Book", "10"],
    ["Paper", "3"],
  ]
    .map(([item, value], i) => `<row r="${i + 1}">${text("A" + (i + 1), item)}${text("B" + (i + 1), value)}</row>`)
    .join("");
  const page = await f.open("orders.xlsx", workbook(rows));
  await page.controls.input(pageInput(tui, "g"));
  await page.controls.input({ kind: "text", text: "B2" });
  await page.controls.input(pageInput(tui, "\r"));
  await until(async () => (await page.controls.selection()) === "10", "a selected cell");
  await page.controls.input(pageInput(tui, "o"));
  await f.click(page, 'button[title="Sort and filter this sheet"]');
  await f.click(page, 'button[title="Sort by Price"]');
  await f.waitFor('[data-index="0"] [data-col="0"]', 'e.textContent==="Paper"');
  await f.click(page, ".tools button");
  assert.equal(await page.controls.selection(), "10");
  assert.deepEqual(page.problems, []);
});

test("CSV: UTF-8 and GB 18030 exports both retain the Chinese column values", async (t) => {
  const f = documents(t);
  for (const [name, bytes] of [
    ["utf8.csv", "id,city\n7,北京"],
    ["gb18030.csv", Buffer.concat([Buffer.from("id,city\n7,"), Buffer.from("b1b1bea9", "hex")])],
  ]) {
    const page = await f.open(name, bytes);
    assert.deepEqual(page.problems, []);
    assert.ok(
      await f.element(
        '[role="gridcell"][data-col="1"]',
        "e.textContent==='北京' && e.checkVisibility() && e.getBoundingClientRect().height>0",
      ),
      name,
    );
    await f.click(page, 'input[type="search"]');
    await page.controls.input({ kind: "text", text: "北京" });
    await f.waitFor("output", "e.textContent==='1/1'");
  }
});

test("RTF: macOS shows the formatted text, not its markup", { skip: process.platform !== "darwin" }, async (t) => {
  const f = documents(t);
  const page = await f.open("note.rtf", String.raw`{\rtf1\ansi{\b Important} note}`);
  assert.match(await f.text(page), /Important note/);
  assert.ok(await f.element("b", "e.textContent==='Important'"));
  assert.doesNotMatch(await f.text(page), /layout cannot be shown/);
  const sized = await f.open("sized.rtf", String.raw`{\rtf1\ansi\fs56 Big\par\fs20 Small}`);
  assert.ok(
    await f.inspect(
      "parseFloat(getComputedStyle(document.querySelector('.part p')).fontSize)>parseFloat(getComputedStyle(document.querySelector('.part p:last-of-type')).fontSize)",
    ),
  );
  await readerKeys(f, sized);
  assert.deepEqual(page.problems, []);
});
