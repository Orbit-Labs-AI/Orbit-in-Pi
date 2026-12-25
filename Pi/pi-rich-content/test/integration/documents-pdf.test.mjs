import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { pageInput } from "../../src/browser/page-keys.ts";
import { PageServer } from "../../src/browser/page-server.ts";
import { documents } from "../support/documents.mjs";
import { tui } from "../support/host.mjs";
import { lockedPdf, writePdf } from "../support/pdf.mjs";

test("PDF: turn pages, zoom, search and follow a link without opening the document outside Pi", async (t) => {
  const f = documents(t);
  writePdf(join(f.directory, "book #1.pdf"));
  const page = await f.open("book #1.pdf");
  assert.deepEqual(page.problems, []);
  assert.match(await f.text(page), /First chapter/);
  assert.equal(await f.element(".of", "e.textContent"), "/ 2");
  const scale = await f.element(".scale", "parseInt(e.textContent)");
  assert.equal(page.zoom(1), true);
  await f.waitFor(".scale", `parseInt(e.textContent) > ${scale}`);
  await f.click(page, 'button[title="Next page"]');
  await f.waitFor(".at", 'e.value === "2"');
  await until(async () => /Last chapter/.test(await f.text(page)), "render the second page");
  await f.click(page, 'button[title="Previous page"]');
  await f.waitFor(".at", 'e.value === "1"');
  await f.click(page, 'a[href^="https:"]');
  await until(() => f.log.some(([name]) => name === "open"), "open the link");
  assert.deepEqual(f.log, [["open", "https://example.org/book"]]);
  await f.click(page, 'input[type="search"]');
  await page.controls.input({ kind: "text", text: "Last" });
  await f.waitFor("output", 'e.textContent === "1/1"');
  await f.waitFor(".at", 'e.value === "2"');
});

test("PDF: a wrong password leaves the question open and the right one shows the page", async (t) => {
  const f = documents(t);
  const page = await f.browser.page(f.write("locked.pdf", lockedPdf));
  await page.refresh();
  await until(() => page.caret, "the password field to receive focus");
  assert.equal(
    await f.evaluate("globalThis.documentReady.then(() => document.activeElement.type)"),
    "password",
    "the password prompt itself is a completed first view",
  );
  for (const [question, answer] of [
    [/has a password/, "no"],
    [/does not open it/, "book"],
  ]) {
    await until(async () => question.test(await f.text(page)), String(question));
    await page.controls.input({ kind: "text", text: answer });
    await page.controls.input(pageInput(tui, "\r"));
  }
  await until(async () => /First chapter/.test(await f.text(page)), "first page after unlocking");
  assert.deepEqual(page.problems, []);
});
test("PDF: a scan larger than 64 MB opens in parts, including its final page", async (t) => {
  const f = documents(t);
  writePdf(join(f.directory, "scan.pdf"), 65 * 1024 * 1024);
  const parts = [];
  const answer = PageServer.prototype.answer;
  t.mock.method(PageServer.prototype, "answer", async function (...args) {
    const result = await answer.apply(this, args);
    if (result.responseCode === 206) parts.push(Buffer.byteLength(result.body, "base64"));
    return result;
  });
  const page = await f.open("scan.pdf");
  assert.deepEqual(page.problems, []);
  assert.match(await f.text(page), /First chapter/);
  await f.click(page, 'button[title="Next page"]');
  await f.waitFor(".at", 'e.value === "2"');
  await until(async () => /Last chapter/.test(await f.text(page)), "render the second page");
  assert.ok(parts.length >= 2 && parts.every((n) => n <= 4 * 1024 * 1024), String(parts));
  assert.ok(parts.reduce((sum, n) => sum + n, 0) < 1024 * 1024, "less than a megabyte for the first page and index");
});
