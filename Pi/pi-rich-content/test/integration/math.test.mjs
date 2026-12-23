import assert from "node:assert/strict";
import { test } from "node:test";
import { Resvg } from "@resvg/resvg-js";
import { MathCache } from "../../src/pictures/math-cache.ts";
import { typeset, typesetCells, typesetSvg, geometryCacheStatus } from "../../src/pictures/math-worker.mjs";

const request = (source) => ({ source, foreground: "#dddddd", emPx: 16 });
const formulas = [
  String.raw`x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}`,
  String.raw`\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt\pi}{2}`,
  String.raw`\begin{aligned}a&=b+c\\d&=e+f\end{aligned}`,
  String.raw`A=\begin{pmatrix}1&2\\3&4\end{pmatrix}`,
  String.raw`f(x)=\begin{cases}x^2&x\ge0\\-x&x<0\end{cases}`,
  String.raw`\underbrace{a+\cdots+a}_{n\text{ terms}}=na`,
  String.raw`\cancel{x}+\mathbb{R}+\boldsymbol{\alpha}`,
];
for (const [index, source] of formulas.entries()) {
  test(`MathJax typesets formula ${index + 1} into a valid, bounded PNG`, () => {
    const result = typeset(request(source));
    const png = Buffer.from(result.data, "base64");
    assert.equal(png.subarray(1, 4).toString(), "PNG");
    assert.equal(png.readUInt32BE(16), result.widthPx);
    assert.equal(png.readUInt32BE(20), result.heightPx);
    assert.ok(result.widthPx * result.heightPx < 4_000_000);
  });
}

test("invalid input, unsupported/network commands, and runaway macros fail safely", () => {
  for (const source of [
    "",
    "x".repeat(8193),
    String.raw`\frac{1}{`,
    String.raw`\unknowncommand{x}`,
    String.raw`\href{https://example.com}{x}`,
    String.raw`\require{html}`,
    String.raw`\includegraphics{file:///etc/passwd}`,
    String.raw`\def\loop{\loop}\loop`,
  ])
    assert.throws(() => typeset(request(source)));
  assert.throws(() => typeset({ ...request("x"), foreground: "url(https://example.com)" }));
});

test("table rules match an explicitly styled reference raster", () => {
  const { svg } = typesetSvg(request(String.raw`\begin{array}{c|c}1&2\\\hline3&4\end{array}`));
  const unstyled = svg.replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, "");
  const reference = unstyled.replace(/<line /g, '<line stroke-width="70" fill="none" ');
  const pixels = (value) => new Resvg(value, { font: { loadSystemFonts: false } }).render().pixels;
  assert.deepEqual(pixels(svg), pixels(reference));
  assert.notDeepEqual(pixels(svg), pixels(unstyled), "omitting styles must visibly lose rules");
});

test("font-dependent glyphs and percentage layouts fall back instead of silently losing content", () => {
  for (const source of [String.raw`p=\text{概率}`, String.raw`\unicode[Arial]{x4E2D}`, String.raw`x=1\tag{1}`]) {
    assert.throws(() => typeset(request(source)));
  }
});

test("macros cannot leak between independent formula renderings", () => {
  typeset(request(String.raw`\newcommand{\privatefoo}{x}\privatefoo`));
  assert.throws(() => typeset(request(String.raw`\privatefoo`)));
});

test("theme foreground changes the raster and is not silently reused", () => {
  const dark = typeset(request("x^2"));
  const light = typeset({ ...request("x^2"), foreground: "#222222" });
  assert.notEqual(dark.data, light.data);
});

test("worker deduplicates requests, caches failures, and closes cleanly", async (t) => {
  let changed;
  const event = new Promise((resolve) => {
    changed = resolve;
  });
  const cache = new MathCache(() => {
    if (cache.status().pending === 0) changed();
  });
  t.after(() => cache.dispose());
  const good = request(String.raw`\frac{1}{2}`);
  const bad = request(String.raw`\invalidcommand{x}`);
  assert.equal(cache.get(good), undefined);
  assert.equal(cache.get(good), undefined);
  assert.equal(cache.get(bad), undefined);
  assert.equal(cache.status().pending, 2);
  await Promise.race([
    event,
    new Promise((_, reject) => {
      const timeout = setTimeout(() => reject(new Error("Worker did not complete")), 10_000);
      t.after(() => clearTimeout(timeout));
    }),
  ]);
  assert.ok(cache.get(good)?.data);
  assert.equal(cache.get(bad), undefined);
  assert.equal(cache.status().pending, 0);
  assert.equal(cache.status().completed, 1);
  assert.equal(cache.status().failures, 1);
  cache.dispose();
  assert.equal(cache.get(good), undefined);
});

const cells = (source, extra = {}) => ({
  source,
  foreground: "#dddddd",
  mode: "display",
  cellWidthPx: 9,
  cellHeightPx: 18,
  maxColumns: 80,
  maxRows: 32,
  ...extra,
});

function checkPng(result) {
  const png = Buffer.from(result.data, "base64");
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  assert.equal(png.readUInt32BE(16), result.widthPx);
  assert.equal(png.readUInt32BE(20), result.heightPx);
  assert.ok(result.widthPx <= 4096 && result.heightPx <= 4096);
  assert.ok(result.widthPx * result.heightPx <= 4_000_000);
  assert.ok(png.byteLength <= 2_000_000);
}

// Cell-canvas coverage imported from the unpublished local worker tests; the
// released block-raster, safety, table-rule, and lifecycle tests above remain.
test("cell canvases are exact, sharp, and bounded by the requested grid", () => {
  const result = typesetCells(cells(String.raw`\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}`));
  assert.ok(result.columns >= 1 && result.columns <= 80);
  assert.ok(result.rows >= 1 && result.rows <= 32);
  assert.equal(result.widthPx, result.columns * 9 * 2);
  assert.equal(result.heightPx, result.rows * 18 * 2);
  checkPng(result);
});

test("one-row inline canvases keep a stable prose baseline and reject genuinely tall formulas", () => {
  for (const source of ["E = mc^2", "x_i", String.raw`\sum_{i=1}^n i`]) {
    const result = typesetCells(cells(source, { mode: "inline", maxColumns: 24, maxRows: 1 }));
    assert.equal(result.rows, 1);
    assert.ok(result.columns <= 24);
    assert.equal(result.heightPx, 18 * 2);
    assert.equal(result.baselinePx, Math.round(18 * 0.78) * 2);
    checkPng(result);
  }
  for (const source of [String.raw`\dfrac{\pi^2}{6}`, String.raw`\frac{1}{\frac{2}{\frac{3}{4}}}`]) {
    assert.throws(() => typesetCells(cells(source, { mode: "inline", maxColumns: 24, maxRows: 1 })), /illegible/u);
  }
  assert.throws(() => typesetCells(cells("x".repeat(100), { mode: "inline", maxColumns: 1 })), /illegible/u);
});

test("inline ink stays inside its canvas with ascenders and descenders around the baseline", () => {
  const result = typesetCells(cells("x_i", { mode: "inline" }));
  const { widthPx: width, heightPx: height, baselinePx: baseline } = result;
  const pixels = new Resvg(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
      `<image href="data:image/png;base64,${result.data}" width="${width}" height="${height}"/></svg>`,
    { font: { loadSystemFonts: false } },
  ).render().pixels;
  const inkRows = [];
  for (let y = 0; y < height; y++) {
    if (pixels.subarray(y * width * 4, (y + 1) * width * 4).some((value, i) => i % 4 === 3 && value > 0))
      inkRows.push(y);
  }
  assert.ok(inkRows[0] > 0 && inkRows[0] < baseline);
  assert.ok(inkRows.at(-1) >= baseline && inkRows.at(-1) < height - 1);
});

test("large terminal capacity is not mistaken for the actual allocated cell canvas", () => {
  for (const mode of ["display", "inline"]) {
    const result = typesetCells(
      cells("x", {
        mode,
        cellWidthPx: 32,
        cellHeightPx: 64,
        maxColumns: 297,
        maxRows: 297,
      }),
    );
    assert.ok(result.columns <= 2 && result.rows === 1);
    assert.equal(result.widthPx, result.columns * 32 * 2);
    assert.equal(result.heightPx, 64 * 2);
    checkPng(result);
  }
});

test("wide formulas fall back to one device pixel instead of exceeding the raster limit", () => {
  const result = typesetCells(
    cells("x".repeat(150), {
      cellWidthPx: 20,
      cellHeightPx: 40,
      maxColumns: 200,
      maxRows: 40,
    }),
  );
  assert.equal(result.widthPx, result.columns * 20);
  assert.equal(result.heightPx, result.rows * 40);
  checkPng(result);
});

test("actual canvas side/area limits apply after fitting, with a bounded 1x area fallback", () => {
  const result = typesetCells(
    cells(String.raw`\rule{50em}{50em}`, {
      cellWidthPx: 24,
      cellHeightPx: 24,
      maxColumns: 100,
      maxRows: 100,
    }),
  );
  assert.equal(result.widthPx, result.columns * 24);
  assert.equal(result.heightPx, result.rows * 24);
  checkPng(result);
  assert.throws(
    () =>
      typesetCells(
        cells("x".repeat(200), {
          cellWidthPx: 32,
          cellHeightPx: 64,
          maxColumns: 297,
          maxRows: 297,
        }),
      ),
    /canvas exceeds/u,
  );
  assert.throws(
    () =>
      typesetCells(
        cells(String.raw`\rule{70em}{70em}`, {
          cellWidthPx: 40,
          cellHeightPx: 40,
          maxColumns: 100,
          maxRows: 100,
        }),
      ),
    /canvas exceeds/u,
  );
  // Natural-size block rendering has its own pixel guard; it must not poison
  // the reusable geometry when the same shape can fit a small cell canvas.
  const source = String.raw`\rule{101em}{101em}`;
  assert.throws(() => typeset(request(source)), /pixel limit/u);
  checkPng(typesetCells(cells(source, { maxColumns: 20, maxRows: 20 })));
});

test("invalid cell geometry and out-of-range grids fail closed", () => {
  for (const extra of [
    { cellWidthPx: 0 },
    { cellHeightPx: NaN },
    { maxColumns: 0 },
    { maxRows: 0 },
    { maxColumns: 298 },
    { maxRows: 298 },
    { mode: "block" },
    { cellWidthPx: 257 },
    { maxColumns: 300, cellWidthPx: 20 },
    { maxRows: Infinity },
    { maxColumns: NaN },
    { foreground: "url(https://example.com)" },
  ])
    assert.throws(() => typesetCells(cells("x", extra)));
});

test("inline and display requests use distinct MathJax styles, not just different raster scales", () => {
  const source = String.raw`\sum_{i=1}^n i`;
  const inline = typesetSvg({ ...request(source), mode: "inline" });
  const display = typesetSvg({ ...request(source), mode: "display" });
  assert.ok(inline.viewBox[3] < display.viewBox[3]);
  assert.notEqual(inline.inner, display.inner);
  assert.equal(typesetCells(cells(source, { mode: "inline" })).rows, 1);
  assert.throws(() => typesetCells(cells(String.raw`\displaystyle\sum_{i=1}^n i`, { mode: "inline" })), /illegible/u);
  assert.throws(() => typesetSvg({ ...request(source), mode: "unknown" }));
});

test("cell renders retain source, macro, font, and network safety guards in both modes", () => {
  for (const mode of ["display", "inline"]) {
    for (const source of [
      "",
      "x".repeat(8193),
      String.raw`\href{https://example.com}{x}`,
      String.raw`\require{html}`,
      String.raw`\includegraphics{https://example.com/image.png}`,
      String.raw`\def\loop{\loop}\loop`,
      String.raw`p=\text{概率}`,
      String.raw`x=1\tag{1}`,
      String.raw`\def\mytag{\tag{1}}x=1\mytag`,
    ])
      assert.throws(() => typesetCells(cells(source, { mode })));
    typesetCells(cells(String.raw`\def\cellprivate{x}\cellprivate`, { mode }));
    assert.throws(() => typesetCells(cells(String.raw`\cellprivate`, { mode })));
  }
});

test("warm geometry remains uncolored, defensive, and macro-isolated", () => {
  const source = String.raw`\newcommand{\warmprivate}{z}\warmprivate_{17}`;
  const before = geometryCacheStatus();
  const first = typesetSvg(request(source));
  const originalBox = [...first.viewBox];
  first.viewBox.fill(0);
  const second = typesetSvg({ ...request(source), foreground: "#123456", emPx: 32 });
  const after = geometryCacheStatus();
  assert.deepEqual(second.viewBox, originalBox);
  assert.equal(after.typesets - before.typesets, 1);
  assert.equal(after.hits - before.hits, 1);
  assert.match(second.inner, /#123456/u);
  assert.doesNotMatch(second.inner, /#dddddd/u);
  assert.ok(second.widthPx > first.widthPx);
  assert.throws(() => typesetSvg({ ...request(source), foreground: "red" }), /parameters/u);
  assert.throws(() => typesetSvg(request(String.raw`\warmprivate`)));
});
