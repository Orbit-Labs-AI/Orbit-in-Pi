import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PageServer } from "../../src/browser/page-server.ts";
import { fileItem } from "../../src/viewer/media.ts";
import { documents } from "../support/documents.mjs";
import { noisePng } from "../support/visual-fixtures.mjs";

test("source, Markdown and folder pages read the original; empty, missing and over-limit files say why", async (t) => {
  const f = documents(t);
  const page = await f.open("note.ts", "const initial = 5;\n");
  assert.match(await f.text(page), /const initial = 5;/);
  assert.ok(await f.element(".hljs-keyword", "e.textContent==='const'"));
  const before = readdirSync(f.directory);
  f.write("note.ts", "const changed = 42;\n");
  assert.equal(await page.refresh(), true);
  assert.match(await f.text(page), /changed = 42/);
  assert.deepEqual(readdirSync(f.directory), before);
  assert.match(await f.text(await f.open("blank.txt", "")), /Empty file/);
  const missing = await fileItem(join(f.directory, "missing.txt"));
  assert.equal(missing.kind, "card");
  assert.match(missing.detail, /no longer|missing|not found/i);
  const markdown = "# Results\n\nFormula $x^2$ and **words**.\n\n![local](graph.png)";
  f.write("graph.png", noisePng(10, 8));
  const doc = await f.open("report.md", markdown);
  assert.match(await f.text(doc), /Results/);
  assert.equal(await f.element("strong", "e.textContent"), "words");
  assert.ok(await f.element(".katex", "e.textContent"));
  assert.ok(await f.element("img", "e.complete && e.naturalWidth===10"));
  assert.equal(readFileSync(doc.file, "utf8"), markdown);
  f.write("data/.ignore", "hidden");
  f.write("data/plain.txt", "shown");
  mkdirSync(join(f.directory, "data/sub"));
  const listing = await f.text(await f.open("data"));
  assert.match(listing, /2 entries, 1 hidden/);
  assert.match(listing, /sub\/[\s\S]+plain\.txt/);
  assert.doesNotMatch(listing, /\.ignore/);
  truncateSync(f.write("large.csv", ""), 65 * 1024 * 1024);
  const large = await f.open("large.csv");
  assert.match(await f.text(large), /64(?:\.0)? MB/);
  truncateSync(f.write("plan.svg", "<svg/>"), 17 * 1024 * 1024);
  const drawing = await f.open("plan.svg");
  assert.match(await f.text(drawing), /plan\.svg is larger than 16\.0 MB/);
});

test("a picture has its own pixels and an audio file loads local playable media", async (t) => {
  const f = documents(t);
  const png = noisePng(40, 30);
  const picture = await f.open("photo.png", png);
  assert.equal((await fileItem(picture.file)).data, png.toString("base64"));
  assert.ok(await f.waitFor("img", "e.complete && e.naturalWidth===40 && e.naturalHeight===30"));
  const wav = Buffer.alloc(8044, 128);
  wav.write("RIFF");
  wav.writeUInt32LE(8036, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(8000, 40);
  const audio = await f.open("sound.wav", wav);
  assert.deepEqual(audio.problems, []);
  assert.ok(await f.waitFor("audio", "e.controls && e.duration===1"));
});

test("a damaged picture or recording explains the failure in the viewer and the artifact report", async (t) => {
  const f = documents(t);
  for (const name of ["photo.png", "song.wav", "clip.mp4"]) {
    const page = await f.open(name, "Not a media file");
    const message = await f.text(page);
    assert.ok(message.includes(name), message);
    assert.match(message, /cannot be (?:shown|played)/);
    assert.ok(
      page.problems.some((problem) => problem.includes(name)),
      page.problems.join("\n"),
    );
  }
});

test("the document server gives each preview only the files its reader needs", async (t) => {
  const f = documents(t);
  f.write("data.json", "[12]");
  for (const [name, source] of [
    ["report.html", "<p>Report</p>"],
    ["readme.md", "# Report"],
    ["source.ts", "const value = 12;"],
    ["counts.csv", "Value\n12"],
    ["image.png", noisePng(10, 8)],
  ]) {
    const server = new PageServer(f.write(name, source), { online: true, problem: assert.fail, leave: assert.fail });
    const read = async (path) => {
      const request = { url: new URL(path, server.address).href, method: "GET" };
      const result = await server.answer({ request, resourceType: "Fetch" }, "tab");
      return result.responseCode;
    };
    assert.equal(await read(name), 200, name);
    assert.equal(await read("data.json"), name === "report.html" ? 200 : 404, name);
    assert.equal(await read("/.pi/page/reader.mjs"), name === "counts.csv" ? 200 : 404, name);
    const needsSource = name === "counts.csv" || name === "image.png";
    assert.equal(await read("/.pi/source/" + name), needsSource ? 200 : 404, name);
    assert.equal(await read("/.pi/source/other.txt"), 404, name);
  }
});

test("document subresources stay offline even when libraries are enabled for artifacts", async (t) => {
  const f = documents(t, {});
  const attempts = [];
  const answer = PageServer.prototype.answer;
  t.mock.method(PageServer.prototype, "answer", async function (...args) {
    const response = await answer.apply(this, args);
    if (response.method === "Fetch.continueRequest") attempts.push(args[0].request.url);
    return response;
  });
  for (const [file, value] of [
    ["sample.csv", "Name\nOrbitText"],
    ["source.js", "const n=1;"],
    ["read.md", "# Note\n\n![Remote](https://cdn.jsdelivr.net/nonexistent.png)"],
  ]) {
    const page = await f.open(file, value);
    assert.deepEqual(page.problems, [], file);
    const policy = await f.inspect("document.querySelector('meta[http-equiv=Content-Security-Policy]')?.content");
    if (file === "read.md") assert.match(policy, /img-src data:/);
  }
  assert.deepEqual(attempts, []);
});
