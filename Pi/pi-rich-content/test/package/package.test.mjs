import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { walk } from "../../../../scripts/pi/imports.mjs";
import { packageRoot } from "../../../../scripts/pi/runtime.mjs";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { packedPackage } from "../../../../scripts/pi/testkit/packed.mjs";
import { checkNotices } from "../../scripts/vendor-notices.mjs";
import { documents } from "../support/documents.mjs";
import { sdkPath } from "../support/host.mjs";
import * as legacy from "../support/legacy-office.mjs";
import * as office from "../support/office.mjs";
import { word } from "../support/ooxml.mjs";
import { toolDir } from "../support/pi.mjs";

const { root, entry } = packedPackage(toolDir);
const moduleUrl = (name) => pathToFileURL(join(root, name));

test("the tarball and the full installation including this platform's dependencies stay within budget", () => {
  const folders = new Set([root]);
  let installed = entry.unpackedSize;
  for (const folder of folders) {
    if (folder !== root) for (const path of walk(folder)) installed += statSync(path).size;
    const { dependencies, optionalDependencies, peerDependencies, peerDependenciesMeta } = readJson(
      join(folder, "package.json"),
    );
    for (const name of Object.keys({ ...dependencies, ...optionalDependencies, ...peerDependencies })) {
      if (peerDependenciesMeta?.[name]?.optional && !dependencies?.[name] && !optionalDependencies?.[name]) continue;
      const found = packageRoot(folder, name, { optional: Boolean(optionalDependencies?.[name]) });
      if (found) folders.add(realpathSync(found));
    }
  }
  for (const [what, bytes, limit] of [
    ["npm tarball", entry.size, 17_000_000],
    ["installed plugin and dependencies", installed, 54_000_000],
  ])
    assert.ok(
      bytes <= limit,
      `${what}: ${bytes} bytes exceeds the ${limit}-byte budget. Review vendored files and runtime dependencies.`,
    );
});

test("the packed plugin contains its kit, demos, readers and notices, not build tools or an extra copy of Pi", async () => {
  const manifest = readJson(join(root, "package.json"));
  assert.equal(manifest.license, "MIT");
  assert.equal(readFileSync(join(root, "LICENSE"), "utf8"), readFileSync(join(toolDir, "../../LICENSE"), "utf8"));
  for (const path of [
    "src/kit/settings/store.ts",
    "src/kit/rex/client.ts",
    "src/pane/main.mjs",
    "src/pane/pi-viewer.mjs",
    "assets/demo/overview.md",
    "assets/demo/math.md",
    "assets/demo/blocks.md",
    "assets/demo/inline.md",
    "assets/demo.png",
    "src/documents/page/reader.mjs",
    "src/documents/page/reader.css",
    "vendor/pdfjs-dist/LICENSE",
    "vendor/pdfjs-dist/build/pdf.min.mjs",
    "vendor/pdfjs-dist/build/pdf.worker.min.mjs",
    "README.md",
    "README.zh-CN.md",
    "CHANGELOG.md",
    "CHANGELOG.zh-CN.md",
  ]) {
    assert.ok(existsSync(join(root, path)), path);
  }
  assert.ok(!lstatSync(join(root, "src/kit")).isSymbolicLink());
  for (const name of ["test", "scripts", "package-lock.json", "vendor/pdfjs-dist/types"])
    assert.ok(!existsSync(join(root, name)), name);
  for (const field of ["scripts", "devDependencies", "orbit"]) assert.equal(manifest[field], undefined);
  assert.deepEqual(manifest.pi.extensions, ["./index.ts"]);
  assert.deepEqual(Object.keys(manifest.dependencies).sort(), ["@resvg/resvg-js", "@silvia-odwyer/photon-node"]);
  // Node does not strip types under node_modules. Use the very loader Pi uses there.
  const { createJiti } = createRequire(sdkPath)("jiti");
  const jiti = createJiti(import.meta.url, { moduleCache: false });
  const { readerFile } = await jiti.import(join(root, "src/documents/reader-files.ts"));
  assert.equal(readerFile("/.pi/pdfjs-dist/web/pdf_viewer.mjs"), join(root, "vendor/pdfjs-dist/web/pdf_viewer.mjs"));
  const { markdownPage } = await jiti.import(join(root, "src/documents/markdown-page.ts"));
  const html = markdownPage("# Fixture\n\n$x^2 + \\ce{H2O}$\n\n```mermaid\ngraph TD; A-->B;\n```");
  assert.match(html, /class="katex"/);
  assert.match(html, /data-mermaid/);
  assert.match(html, /data:font\/woff2;base64,/);
  assert.doesNotMatch(html, /url\(fonts\/|data:font\/(woff|ttf);/);
  const { codeHtml } = await jiti.import(join(root, "src/documents/code.ts"));
  assert.match(codeHtml("const answer = 42", "typescript"), /hljs-keyword/);
  assert.match(codeHtml("func answer() {}", "swift"), /hljs-keyword/);
  const { escapeHtml } = await jiti.import(join(root, "src/documents/html.ts"));
  for (const file of ["LICENSE", "vendor/katex/THIRD_PARTY_NOTICES", "vendor/mermaid/THIRD_PARTY_NOTICES"]) {
    assert.ok(html.includes(escapeHtml(readFileSync(join(root, file), "utf8"))), file);
  }
  assert.doesNotMatch(markdownPage("# Plain text"), /SIL OPEN FONT LICENSE|Pele/);
});

test("the installed Office reader opens all nine formats and a Word equation without development files", async (t) => {
  const { createJiti } = createRequire(sdkPath)("jiti");
  const jiti = createJiti(import.meta.url);
  const { PageBrowser: Browser } = await jiti.import(join(root, "src/browser/pages.ts"));
  const { PageSession: Session } = await jiti.import(join(root, "src/browser/page-session.ts"));
  const reader = documents(t, {}, { Browser, Session });
  const docx = word(
    '<w:p><w:r><w:t>OrbitText</w:t></w:r><m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x+1</m:t></m:r></m:oMath></w:p>',
  );
  for (const [format, data] of Object.entries({ ...office, ...legacy, docx })) {
    const page = await reader.open("report." + format, data);
    assert.deepEqual(page.problems, [], format);
    assert.match(await reader.text(page), /OrbitText|Only a picture/, format);
    if (format === "docx") {
      await page.resize(320, 440);
      await reader.waitFor(".layer .article", "e.textContent.includes('OrbitText')");
      assert.deepEqual(page.problems, [], "the browser can load the text reader from the installed package");
    }
  }
});

test("the installed PowerPoint font worker can request just the glyphs a slide needs", async () => {
  const { collectSlideFontDemand } = await import(moduleUrl("vendor/@silurus/ooxml/dist/pptx-font-demand.mjs"));
  const textBody = { paragraphs: [{ bullet: { type: "none" }, runs: [{ type: "text", text: "OrbitText" }] }] };
  const points = collectSlideFontDemand({ elements: [{ type: "shape", textBody }] }, undefined, 1024);
  for (const char of "OrbitText") assert.ok(points.includes(char.codePointAt(0)), char);
  assert.ok(!points.includes("Z".codePointAt(0)));
});

test("the tarball includes notices for every bundled package and the upstream ports", () => {
  checkNotices(root);
  const notices = (name) => readFileSync(join(root, "vendor", name, "THIRD_PARTY_NOTICES"), "utf8");
  assert.ok(
    notices("mermaid").includes(readFileSync(join(toolDir, "node_modules/mermaid/THIRD_PARTY_NOTICES"), "utf8")),
  );
  assert.match(
    notices("mermaid"),
    /github\.com\/kieler\/elkjs\/tree\/([\d.]+)[^]*npmjs\.com\/package\/elkjs\/v\/\1[^]*Eclipse Public License - v 2\.0/,
  );
  assert.match(notices("marked-footnote"), /Copyright \(c\) 2023-2024 Stilearning/);
  assert.match(notices("pdfjs-dist"), /Copyright 2017 Google Inc\.[^]*Permission is hereby granted/);
  for (const path of notices("pdfjs-dist").match(/^[a-z_]+\/LICENSE\w*$/gm)) {
    assert.ok(existsSync(join(root, "vendor/pdfjs-dist", path)), path);
  }
  const ports = readFileSync(join(toolDir, "node_modules/xlcalc/THIRD_PARTY.md"), "utf8")
    .replace(/[ \t]+$/gm, "")
    .trim();
  assert.ok(notices("xlcalc").includes(ports));
  const worker = readFileSync(join(root, "vendor/xlcalc/xlcalc.mjs"), "utf8");
  assert.match(worker.slice(0, worker.indexOf("*/")), /SheetJS[^]*Changed: Excel's J1/);
  assert.match(notices("hyparquet"), /Copyright \(c\) 2016 Zhipeng Jia[^]*Permission is hereby granted/);
  assert.match(notices("katex"), /Design Science[^]*Reserved Font Name KaTeX_Main[^]*SIL OPEN FONT LICENSE/);
});

test("all three installed rendering workers can load their local resources", async () => {
  async function workerJob(name, request) {
    const worker = new Worker(moduleUrl(name), { stdout: true, stderr: true });
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Packed worker timed out: ${name}`)), 15_000);
        worker.once("error", reject);
        worker.once("message", (message) => resolve(message.results[0].result));
        worker.postMessage({ type: "render", id: 1, requests: [request] });
      });
    } finally {
      clearTimeout(timer);
      await worker.terminate();
    }
  }
  // Every family of KaTeX's fonts, and the commands of its extension for chemistry.
  const source = String.raw`x^2+\mathbf{b}\boldsymbol{\alpha}\mathbb{R}\mathcal{F}\mathfrak{g}\mathscr{L}\mathsf{s}\mathtt{t}\Bigg(\bigg(\Big(\sum\ce{H2O}`;
  const math = await workerJob("src/pictures/math-worker.mjs", { source, foreground: "#ffffff", emPx: 16 });
  assert.equal(Buffer.from(math.data, "base64").subarray(1, 4).toString(), "PNG");
  const png = await readFile(join(root, "assets/demo.png"));
  const thumb = await workerJob("src/pictures/thumbnail-worker.mjs", {
    base64: png.toString("base64"),
    mime: "image/png",
    columns: 32,
    cellAspect: 1,
    widthPx: png.readUInt32BE(16),
    heightPx: png.readUInt32BE(20),
  });
  assert.ok(thumb.pixels.length > 0);
  const visual = await workerJob("src/pictures/visual-worker.mjs", {
    kind: "image",
    source: `data:image/png;base64,${png.toString("base64")}`,
    widthPx: 128,
    heightPx: 64,
    columns: 16,
    rows: 4,
  });
  assert.equal(Buffer.from(visual.data, "base64").subarray(1, 4).toString(), "PNG");
});
