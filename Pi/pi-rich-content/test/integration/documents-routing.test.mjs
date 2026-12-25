import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir, writeFiles } from "../../../../scripts/pi/testkit/files.mjs";
import { shownFile } from "../../src/artifacts/store.ts";
import { PageServer } from "../../src/browser/page-server.ts";
import { splitReferences } from "../../src/messages/chips.ts";
import { sessionMedia } from "../../src/viewer/media.ts";
import { documents } from "../support/documents.mjs";
import { xlsx } from "../support/office.mjs";
import { writePdf } from "../support/pdf.mjs";

test("the gallery includes PDF-only user messages, not just answers and pictures", (t) => {
  const path = writePdf(join(tempDir(t), "report.pdf"));
  const content = [{ type: "text", text: `See [PDF #3]\n\n[PDF #3: ${path}]` }];
  const media = sessionMedia([{ type: "message", id: "msg", message: { role: "user", content } }]);
  assert.equal(media.length, 1);
  assert.equal(media[0].path, path);
  assert.equal(media[0].kind, "page");
});

test("a missing second document cannot take the first one's reference with it", (t) => {
  const root = writeFiles(tempDir(t), { "one.pdf": "%PDF-one", "two.pdf": "%PDF-two" });
  const [first, last] = ["one.pdf", "two.pdf"].map((file) => join(root, file));
  const text = `Compare [PDF #1] [PDF #2]\n\n[PDF #1: ${first}]\n[PDF #2: ${last}]`;
  rmSync(last);
  const { references } = splitReferences(text);
  assert.ok(references.some((ref) => ref.path === first));
  const media = sessionMedia([{ type: "message", id: "entry", message: { role: "user", content: text } }]);
  assert.ok(media.some((item) => item.path === first && item.kind === "page"));
});

test("the document path accepted by the artifact tool can also name a folder", async (t) => {
  const root = writeFiles(tempDir(t), { "sub/file.txt": "note" });
  assert.equal(await shownFile("sub", root), join(root, "sub"));
});

for (const [name, data] of [
  ["counts.csv", "Item,Count\nOrbitText,27"],
  ["orders.xlsx", xlsx],
]) {
  test(`a text-only description of ${name} includes cell values or explicitly says only a picture is available`, async (t) => {
    const f = documents(t);
    const page = await f.open(name, data);
    assert.deepEqual(page.problems, []);
    const description = await f.text(page);
    assert.match(
      description,
      /OrbitText|only.*(?:picture|image)|(?:picture|image).*only|(?:no|cannot|unavailable).*text/i,
    );
    assert.ok(description.length <= 2000, "the model does not receive an entire table");
  });
}

test("a later range read failure reaches the PDF reader, not a blank loading screen", async (t) => {
  const f = documents(t);
  writePdf(join(f.directory, "scan.pdf"), 65 * 1024 * 1024);
  let chunks = 0;
  const answer = PageServer.prototype.answer;
  t.mock.method(PageServer.prototype, "answer", async function (...args) {
    const response = await answer.apply(this, args);
    if (response.responseCode !== 206 || ++chunks === 1) return response;
    return {
      method: "Fetch.fulfillRequest",
      responseCode: 500,
      body: Buffer.from("The scan changed. Reload it.").toString("base64"),
      responseHeaders: [{ name: "content-type", value: "text/plain" }],
    };
  });
  const page = await f.browser.page(join(f.directory, "scan.pdf"));
  await page.resize(800, 600);
  await page.refresh();
  // Inspect the reader’s own completion, not the tool’s best-effort timeout fallback.
  const message = await f.evaluate("globalThis.documentReady.then(() => document.body.innerText)");
  assert.match(message, /The scan changed\. Reload it\./);
  assert.ok(chunks > 1);
  assert.match(await f.text(page), /cannot be shown|[Rr]eload|[Ff]ailed|[Cc]ould not/);
  assert.ok(page.problems.length);
});
