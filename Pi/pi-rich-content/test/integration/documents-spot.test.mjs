import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { documents } from "../support/documents.mjs";
import { slides, word, workbook } from "../support/ooxml.mjs";
import { writePdf } from "../support/pdf.mjs";

/** Open another copy so neither Chrome's history nor an old reader can restore it for us. */
async function roundTrip(t, name, data, move, there, check) {
  const spots = [];
  const f = documents(t, { moved: (spot) => spots.push(spot) });
  if (!data) writePdf(join(f.directory, name));
  const first = await f.open(name, data);
  if (typeof move === "function") await move(f, first);
  else await f.evaluate(move);
  await until(
    () => spots.some(there),
    () => `place in ${name}: ${JSON.stringify(spots)}; ${first.problems}`,
  );
  const spot = spots.findLast(there);
  const next = "other-" + name;
  if (!data) writePdf(join(f.directory, next));
  else f.write(next, data);
  const page = await f.browser.page(join(f.directory, next));
  page.spot.goBack(spot);
  await page.resize(800, 600);
  await page.refresh();
  await page.drawn();
  await until(
    async () =>
      check(
        await f.evaluate(name.endsWith(".html") ? "document.querySelector('main').scrollTop" : "documentView()?.spot"),
        spot,
      ),
    () => `back at ${JSON.stringify(spot)} in ${name}: ${page.problems}`,
  );
  assert.deepEqual(page.problems, []);
}

test("a web page returns to the inner pane the user scrolled; page code cannot report a place", (t) =>
  roundTrip(
    t,
    "plans.html",
    '<main style="height:200px; overflow:auto"><p style="height:5000px">Plans</p></main>',
    "if (globalThis.piSpot || globalThis.__piSpot) throw Error('exposed'); document.querySelector('main').scrollTop=1400",
    (spot) => spot[0]?.top > 0,
    (top) => top === 1400,
  ));

const rows = Array.from({ length: 300 }, (_, i) => "A line " + (i + 1));
const near = (actual, saved) => Math.abs(actual - saved) < 0.003;
const samePart = (at, spot) => at && near(at.gone, spot.gone) && at.scale === spot.scale && at.page === spot.page;

test("a zoomed article returns to the same paragraph", (t) =>
  roundTrip(
    t,
    "story.md",
    rows.join("\n\n"),
    "documentView().zoom(2); documentView().root.scrollTop=2000",
    (spot) => spot.scale > 1 && spot.gone > 0.05,
    samePart,
  ));

test("a narrow Word document returns to the same paragraph in Text even on a wider screen", (t) =>
  roundTrip(
    t,
    "report.docx",
    word(rows.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join("")),
    async (f, page) => {
      await page.resize(320, 450);
      await f.waitFor(".layer .article p");
      await f.evaluate("documentView().root.scrollTop = 2400");
    },
    (spot) => spot.layer === "text" && spot.gone > 0.05,
    (at, spot) => at?.layer === "text" && at.section === spot.section && samePart(at, spot),
  ));

test("a log returns to its line", (t) =>
  roundTrip(
    t,
    "log.txt",
    rows.join("\n"),
    "documentView().goTo(132)",
    (spot) => spot.line === 132,
    (at) => at?.line === 132,
  ));

test("a source line returns in Source, not in a preview that has different lines", (t) =>
  roundTrip(
    t,
    "values.yaml",
    rows.map((line) => "- " + line).join("\n"),
    async (f, page) => {
      await f.click(page, ".switch-source");
      await f.waitFor(".switch-source", "e.textContent==='Preview'");
      await f.evaluate("documentView().goTo(132)");
    },
    (spot) => spot.line === 132,
    (at) => at?.line === 132 && at.layer === "source",
  ));

test("the order, filter and row of a table come back together", (t) =>
  roundTrip(
    t,
    "table.csv",
    "Line,Group\n" + rows.map((line, i) => line + "," + (i % 2 ? "odd" : "even")).join("\n"),
    `const input=document.querySelector('.tools input'); input.value='odd'; input.dispatchEvent(new Event('input')); document.querySelector('button[title="Sort by Line"]').click();documentView().root.scrollTop=750`,
    (spot) => spot.line > 10 && spot.filter === "odd" && spot.sort?.i === 0,
    (at, spot) => at?.line === spot.line && at.filter === spot.filter && at.sort?.i === spot.sort.i,
  ));

test("a PDF returns to the second page", (t) =>
  roundTrip(t, "text.pdf", undefined, "documentView().goTo(2)", (spot) => spot.page === 1, samePart));

for (const [name, bytes] of [
  ["report.docx", word("<w:p><w:r><w:t>Read here</w:t></w:r></w:p>")],
  ["pitch.pptx", slides("Read here")],
])
  test(name + " returns to the same part of a zoomed page", (t) =>
    roundTrip(
      t,
      name,
      bytes,
      `documentView().zoom(3);
      [...document.querySelectorAll("#stage *")].find(e=>getComputedStyle(e).overflowY==="auto" && e.scrollHeight>e.clientHeight).scrollTop=160`,
      (spot) => spot.gone > 0.05,
      samePart,
    ),
  );

test("a spreadsheet returns to its cells", (t) =>
  roundTrip(
    t,
    "cells.xlsx",
    workbook(rows.map((_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i + 1}</v></c></row>`).join("")),
    "documentView().cell('A150')",
    (spot) => spot.sheet === 0 && spot.offset.y > 500,
    (at, spot) => at?.sheet === 0 && Math.abs(at.offset.y - spot.offset.y) < 2,
  ));
