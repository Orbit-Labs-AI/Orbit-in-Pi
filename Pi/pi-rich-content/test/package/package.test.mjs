import assert from "node:assert/strict";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { readJson } from "../../../../scripts/pi/testkit/files.mjs";
import { packedTool } from "../../../../scripts/pi/testkit/packed.mjs";
import { checkNotices } from "../../scripts/vendor-notices.mjs";
import { sdkPath } from "../support/host.mjs";
import { toolDir } from "../support/pi.mjs";

const root = packedTool(toolDir);
const moduleUrl = (name) => pathToFileURL(join(root, name));

test("the packed plugin contains its kit, demos, readers and notices, not build tools or an extra copy of Pi", async () => {
  const manifest = readJson(join(root, "package.json"));
  assert.equal(manifest.license, "MIT");
  assert.equal(readFileSync(join(root, "LICENSE"), "utf8"), readFileSync(join(toolDir, "../../LICENSE"), "utf8"));
  for (const path of [
    "src/kit/settings/store.ts",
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
  for (const name of ["test", "scripts", "package-lock.json", "src/kit/rex/client.ts", "vendor/pdfjs-dist/types"])
    assert.ok(!existsSync(join(root, name)), name);
  for (const field of ["scripts", "devDependencies", "orbit"]) assert.equal(manifest[field], undefined);
  assert.deepEqual(manifest.pi.extensions, ["./index.ts"]);
  assert.equal(manifest.dependencies["pdfjs-dist"], undefined, "the PDF reader ships only its browser files");
  // Node does not strip types under node_modules. Use the very loader Pi uses there.
  const { createJiti } = createRequire(sdkPath)("jiti");
  const jiti = createJiti(import.meta.url, { moduleCache: false });
  const { readerFile } = await jiti.import(join(root, "src/documents/reader-files.ts"));
  assert.equal(readerFile("/.pi/pdfjs-dist/web/pdf_viewer.mjs"), join(root, "vendor/pdfjs-dist/web/pdf_viewer.mjs"));
  const { markdownPage } = await jiti.import(join(root, "src/documents/markdown-page.ts"));
  const html = markdownPage("# Fixture\n\n$x^2$\n\n```mermaid\ngraph TD; A-->B;\n```");
  assert.match(html, /class="katex"/);
  assert.match(html, /data-mermaid/);
  assert.match(html, /data:font/);
  const { escapeHtml } = await jiti.import(join(root, "src/documents/html.ts"));
  for (const file of ["LICENSE", "vendor/katex/THIRD_PARTY_NOTICES", "vendor/mermaid/THIRD_PARTY_NOTICES"]) {
    assert.ok(html.includes(escapeHtml(readFileSync(join(root, file), "utf8"))), file);
  }
  assert.doesNotMatch(markdownPage("# Plain text"), /SIL OPEN FONT LICENSE|Pele/);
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
  assert.match(notices("katex"), /Design Science[^]*Reserved Font Name KaTeX_Main[^]*SIL OPEN FONT LICENSE/);
});

test("all three installed rendering workers can load their local resources", async () => {
  async function workerJob(name, request, type) {
    const worker = new Worker(moduleUrl(name), { stdout: true, stderr: true });
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Packed worker timed out: ${name}`)), 15_000);
        worker.once("error", reject);
        worker.once("message", resolve);
        worker.postMessage({ id: 1, request, type });
      });
    } finally {
      clearTimeout(timer);
      await worker.terminate();
    }
  }
  const math = await workerJob("src/pictures/math-worker.mjs", { source: "x^2", foreground: "#ffffff", emPx: 16 });
  assert.equal(Buffer.from(math.result.data, "base64").subarray(1, 4).toString(), "PNG");
  const png = await readFile(join(root, "assets/demo.png"));
  const thumb = await workerJob("src/pictures/thumbnail-worker.mjs", {
    base64: png.toString("base64"),
    mime: "image/png",
    columns: 32,
    cellAspect: 1,
    widthPx: png.readUInt32BE(16),
    heightPx: png.readUInt32BE(20),
  });
  assert.ok(thumb.result.pixels.length > 0);
  const visual = await workerJob(
    "src/pictures/visual-worker.mjs",
    {
      kind: "image",
      source: `data:image/png;base64,${png.toString("base64")}`,
      widthPx: 128,
      heightPx: 64,
      columns: 16,
      rows: 4,
    },
    "render",
  );
  assert.equal(Buffer.from(visual.frame.data, "base64").subarray(1, 4).toString(), "PNG");
});
