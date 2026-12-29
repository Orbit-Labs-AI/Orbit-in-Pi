import assert from "node:assert/strict";
import { readFileSync, readdirSync, truncateSync } from "node:fs";
import { test } from "node:test";
import { pageInput } from "../../src/browser/page-keys.ts";
import { PageServer } from "../../src/browser/page-server.ts";
import { documents } from "../support/documents.mjs";
import { macPicture, samples } from "../support/formats.mjs";
import { tui } from "../support/host.mjs";
import { readerKeys } from "../support/reader-keys.mjs";
import { noisePng } from "../support/visual-fixtures.mjs";

test("local readers show saved content without running it, search, zoom and switch parts in Chrome", async (t) => {
  const f = documents(t);
  const files = samples(f.directory);
  const seen = [];
  const answer = PageServer.prototype.answer;
  t.mock.method(PageServer.prototype, "answer", async function (...args) {
    const response = await answer.apply(this, args);
    seen.push([args[0].request.url, response.method]);
    return response;
  });
  for (const [name, data] of Object.entries(files)) {
    await t.test(name, async () => {
      seen.length = 0;
      const page = await f.open(name, data);
      const description = await f.text(page);
      assert.deepEqual(page.problems, [], name + " " + description + " " + page.problems.join(" "));
      if (name.endsWith(".pages") || name.endsWith(".numbers")) {
        assert.ok(await f.element("img", "e.naturalWidth===40 && e.naturalHeight===32"));
      } else {
        const word = name === "talk.key" ? "First chapter" : name === "face.woff2" ? "quick brown" : "OrbitText";
        assert.ok(description.includes(word), description);
        await f.click(page, 'input[type="search"]');
        await page.controls.input({ kind: "text", text: word });
        await f.waitFor("output", "/^1\\/[1-9]/.test(e.textContent)");
      }
      await readerKeys(f, page);
      const scale = await f.element(".scale", "parseInt(e.textContent)");
      assert.ok(page.zoom(1));
      await f.waitFor(".scale", `parseInt(e.textContent)>${scale}`);
      assert.ok(seen.every(([url, method]) => !url.includes("example.invalid") && method !== "Fetch.continueRequest"));
      // The page before may still finish its own requests.
      const origin = await f.inspect("location.origin");
      const own = seen.map(([url]) => url).filter((url) => url.startsWith(origin));
      assert.ok(own.length);
      if (name !== "talk.key") assert.ok(!own.some((url) => url.includes("pdfjs-dist") || url.includes("silurus")));
      if (name === "run.ipynb") {
        assert.match(description, /printed value/);
        assert.match(description, /ValueError: example/);
        assert.equal(await f.element(".article strong", "e.textContent"), "notebook");
        await f.waitFor(".result img", "e.naturalWidth===40");
      }
      if (name === "mail.eml") {
        assert.match(description, /你好/);
        assert.match(description, /notes.txt/);
        assert.doesNotMatch(description, /not shown/);
      }
      if (name === "book.epub") assert.match(description, /First chapter[\s\S]*Second chapter/);
      if (name === "data.sqlite") {
        assert.match(description, /9007199254740993/);
        await page.resize(360, 540);
        assert.ok(
          await f.inspect(`[...document.querySelectorAll('.head button')].every((button,i)=>
          button.getBoundingClientRect().left===document.querySelector('[data-index="0"]').children[i].getBoundingClientRect().left)`),
        );
        await page.resize(800, 600);
        await f.click(page, 'button[title="Contents"]');
        await f.click(page, '.index button[title="another"]');
        assert.match(await f.text(page), /Second table/);
        assert.equal(await f.inspect("document.querySelectorAll('.index button').length"), 2);
      }
      if (/\.(?:excalidraw|drawio|canvas|dot)$/.test(name)) {
        assert.ok(
          await f.element(
            "svg",
            "e.viewBox.baseVal.width >= e.getBBox().width && e.viewBox.baseVal.height >= e.getBBox().height",
          ),
          "the initial viewBox includes the shapes even before paint",
        );
      }
      if (name === "change.patch") {
        assert.match(await f.element(".changed .before", "e.textContent"), /Old line/);
        assert.match(await f.element(".changed .after", "e.textContent"), /OrbitText/);
      }
      if (name === "face.woff2") {
        assert.match(description, /山川异域/);
        assert.match(description, /system fallback/);
        assert.ok(await f.inspect("document.fonts.check('24px Preview')"));
      }
      if (/\.(?:excalidraw|mmd|dot|drawio|canvas)$/.test(name))
        assert.ok(await f.element("svg", "e.getBoundingClientRect().width>10 && e.getBoundingClientRect().height>10"));
    });
  }
});

test(
  "Chrome reads macOS picture conversions without replacing the original",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const f = documents(t);
    const input = f.write("photo.png", noisePng(64, 64));
    for (const format of ["heic", "tiff", "psd"]) {
      await t.test(format, async () => {
        const data = macPicture(input, format);
        const before = readdirSync(f.directory);
        const page = await f.open("photo.png." + format);
        assert.deepEqual(page.problems, [], await f.text(page));
        assert.ok(await f.element("img", "e.naturalWidth===64 && e.naturalHeight===64"));
        assert.deepEqual(readFileSync(page.file), data);
        assert.deepEqual(
          readdirSync(f.directory).filter((p) => p !== "state"),
          before.filter((p) => p !== "state"),
        );
      });
    }
  },
);

test("invalid, over-limit and nested files explain why the reader stopped", async (t) => {
  const f = documents(t);
  for (const [name, value, reason] of [
    ["bad.ipynb", "{}", /Jupyter/],
    ["invalid.json", "{", /Shown as text/],
    ["deep.json", "[".repeat(66) + "1" + "]".repeat(66), /64 levels/],
    ["deep.xml", '<!DOCTYPE doc [<!ENTITY example "no">]><doc>&example;</doc>', /entities/],
    ["empty.pages", "no preview", /embedded iWork/],
    ["empty.zip", "PK", /invalid archive/],
    ["bad.sqlite", "damaged", /database/],
    ["broken.parquet", "broken", /Parquet footer/],
    ["unsafe.mmd", "%%{init: {}}%%\nflowchart LR\n A-->B", /directives/],
  ]) {
    const page = await f.open(name, value);
    assert.match(await f.text(page), reason, name);
    if (/\.(?:json|xml|ipynb|mmd)$/.test(name)) {
      assert.match(await f.text(page), /Shown as text/);
      assert.ok((await f.element(".record .value", "e.textContent"))?.includes(value.split("\n")[0]), name);
    }
    assert.ok(page.problems.length, name);
  }
  truncateSync(f.write("huge.ipynb", ""), 17 * 1024 ** 2);
  assert.match(await f.text(await f.open("huge.ipynb")), /16(?:\.0)? MB/);
});

test("only a window of code is drawn; find opens a collapsed block", async (t) => {
  const f = documents(t);
  const page = await f.open("main.ts", "function example() {\n  return 'needle';\n}\n" + "// comment\n".repeat(10_000));
  assert.ok(await f.inspect("document.querySelectorAll('.record').length<60"));
  await f.click(page, ".fold");
  assert.equal(await f.element('[data-index="1"]', "e.textContent"), null);
  await page.controls.input(pageInput(tui, "/"));
  await page.controls.input({ kind: "text", text: "needle" });
  await f.waitFor('[data-index="1"].match', "e.textContent.includes('needle')");
});

test("a log starts with one range and seeks in either direction", async (t) => {
  const f = documents(t);
  const ranges = [];
  const answer = PageServer.prototype.answer;
  t.mock.method(PageServer.prototype, "answer", async function (...args) {
    const response = await answer.apply(this, args);
    if (response.responseCode === 206 && args[0].request.url.endsWith("/.pi/source/events.log"))
      ranges.push(Buffer.byteLength(response.body, "base64"));
    return response;
  });
  truncateSync(f.write("events.log", "0000123456\n".repeat(50_000) + "Later entry\n"), 80 * 1024 ** 2);
  const log = await f.open("events.log");
  assert.deepEqual(ranges, [512 * 1024]);
  await pageJump(log, "50001");
  await f.waitFor(".match", "e.textContent.includes('Later entry')");
  assert.equal(ranges.length, 2);
  await pageJump(log, "2");
  await f.waitFor(".match", 'e.dataset.index==="1"');
  await log.controls.input(pageInput(tui, "/"));
  await log.controls.input({ kind: "text", text: "Later" });
  await f.waitFor("output", "e.textContent==='0/0'");
  await log.controls.input(pageInput(tui, "\r"));
  await f.waitFor(".match", "e.textContent.includes('Later entry')");
  assert.equal(ranges.length, 4);
  async function pageJump(target, value) {
    await target.controls.input(pageInput(tui, "g"));
    await target.controls.input({ kind: "text", text: value });
    await target.controls.input(pageInput(tui, "\r"));
  }
});

test("sorting and filtering keep the column titles on screen; a cell jump retains the copied value", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "values.csv",
    'Name,Price\nBook,10\nPaper,3\n"two\nlines",20\n' + "Pencil,11\n".repeat(200),
  );
  await f.click(page, 'button[title="Sort by Price"]');
  await f.waitFor('[data-index="0"] [data-col="1"]', 'e.textContent==="3"');
  await f.click(page, 'button[title="Sort by Price"]');
  await f.waitFor('[data-index="0"] [data-col="1"]', 'e.textContent==="20"');
  await f.click(page, 'input[aria-label="Filter rows"]');
  await page.controls.input({ kind: "text", text: "pencil" });
  await f.waitFor('[data-index="0"] [data-col="0"]', 'e.textContent==="Pencil"');
  await f.click(page, ".at");
  await page.controls.input({ kind: "text", text: "B187" });
  await page.controls.input(pageInput(tui, "\r"));
  // Row 187 of the file, of which the filter leaves out the first three below the names.
  await f.waitFor('[data-index="182"] [aria-selected="true"]', 'e.textContent==="11"');
  assert.equal(await page.controls.selection(), "11");
  assert.ok(
    await f.element(
      ".head",
      "e.getBoundingClientRect().top===e.parentNode.getBoundingClientRect().top && e.parentNode.scrollTop>1000",
    ),
  );
});

test("a valid view exposes the exact source and unsupported text keeps its content and the reason", async (t) => {
  const f = documents(t);
  for (const [name, source] of [
    ["config.yaml", "# preserve this comment\nbase: &base\n  city: Tokyo\na: *base\n"],
    ["area.geojson", '{"type":"Feature","city":"Tokyo"}'],
    ["schema.xsd", '<?xml-stylesheet type="text/xsl" href="https://example.invalid/s.xsl"?><city>Tokyo</city>'],
    ["flow.mmd", "---\ntitle: City\n---\nflowchart LR\nA[Click the button] --> B[Tokyo]"],
  ]) {
    const page = await f.open(name, source);
    assert.doesNotMatch(await f.text(page), /Shown as text/);
    assert.match(await f.text(page), /Tokyo/);
    await page.controls.input(pageInput(tui, "v"));
    await f.waitFor(".switch-source", "e.textContent==='Preview'");
    assert.ok((await f.text(page)).includes(source.trimEnd()), name);
    await f.click(page, ".switch-source");
    await f.waitFor(".switch-source", "e.textContent==='Source'");
    assert.deepEqual(page.problems, [], name);
  }
  for (const [name, source] of [
    ["rename.patch", "diff --git a/old b/new\nrename from old\nrename to new"],
    ["tsconfig.json", '{ // this comment matters\n  "key":true\n}'],
    ["log.json", '{"a":1}\n{"b":2}'],
    ["bad.yaml", "a: [broken"],
    ["bad.toml", "name = ["],
    ["big.json", '{"title":"whole file","data":"' + "x".repeat(4 * 1024 ** 2) + '"}'],
  ]) {
    const page = await f.open(name, source);
    assert.match(await f.text(page), /Shown as text: .+/);
    assert.ok((await f.element(".value", "e.textContent")).startsWith(source.slice(0, 15).split("\n")[0]), name);
  }
});
