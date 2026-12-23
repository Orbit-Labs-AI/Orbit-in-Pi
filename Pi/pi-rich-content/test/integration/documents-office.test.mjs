import assert from "node:assert/strict";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { documents } from "../support/documents.mjs";
import * as legacy from "../support/legacy-office.mjs";
import * as office from "../support/office.mjs";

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
      const before = await f.element(".scale", "parseInt(e.textContent)");
      assert.equal(page.zoom(1), true);
      await f.waitFor(".scale", `parseInt(e.textContent)>${before}`);
      assert.deepEqual(page.problems, [], extension);
    });
  }
});

test("CSV: UTF-8 and GB 18030 exports both retain the Chinese column values", async (t) => {
  const f = documents(t);
  for (const [name, bytes] of [
    ["utf8.csv", "id,city\n7,北京"],
    ["gb18030.csv", Buffer.concat([Buffer.from("id,city\n7,"), Buffer.from("b1b1bea9", "hex")])],
  ]) {
    const page = await f.open(name, bytes);
    assert.deepEqual(page.problems, []);
    // Search works even on a detached sheet. Check that Chrome actually painted the grid below the toolbar.
    const pixels = await f.inspect(`(() => {
      const canvas=[...document.querySelectorAll("#stage canvas")].find(node=>node.clientWidth>=400);
      if(!canvas)return 0;
      const sample=document.createElement("canvas").getContext("2d");
      sample.drawImage(canvas,0,0,300,150,0,0,300,150);
      return new Set(new Uint32Array(sample.getImageData(0,0,300,150).data.buffer)).size;
    })()`);
    assert.ok(pixels > 2, `${name}: the visible grid had only ${pixels} colors`);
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
  assert.deepEqual(page.problems, []);
});
