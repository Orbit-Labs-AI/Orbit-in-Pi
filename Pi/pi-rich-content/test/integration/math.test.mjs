import assert from "node:assert/strict";
import { test } from "node:test";
import { Resvg } from "@resvg/resvg-js";
import { MathCache } from "../../src/pictures/math-cache.ts";
import { typeset, typesetCells, typesetSvg, geometryCacheStatus } from "../../src/pictures/math-typeset.mjs";
import { inkOf, strengthOf } from "../support/ink.mjs";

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
  test(`formula ${index + 1} becomes a valid, bounded PNG`, () => {
    const result = typeset(request(source));
    const png = Buffer.from(result.data, "base64");
    assert.equal(png.subarray(1, 4).toString(), "PNG");
    assert.equal(png.readUInt32BE(16), result.widthPx);
    assert.equal(png.readUInt32BE(20), result.heightPx);
    assert.ok(result.widthPx * result.heightPx < 4_000_000);
  });
}

test("invalid input, commands that load something, and runaway macros fail safely", () => {
  for (const source of [
    "",
    "x".repeat(8193),
    String.raw`\frac{1}{`,
    String.raw`\unknowncommand{x}`,
    String.raw`\includegraphics{file:///etc/passwd}`,
    String.raw`\newcommand{\foo}{x}`,
    String.raw`\def\loop{\loop}\loop`,
  ])
    assert.throws(() => typeset(request(source)));
  assert.throws(() => typeset({ ...request("x"), foreground: "url(https://example.com)" }));
});

test("a table keeps its rules over its whole height and width", () => {
  const lined = inkOf(typeset(request(String.raw`\begin{array}{c|c}1&2\\\hline3&4\end{array}`)));
  const plain = inkOf(typeset(request(String.raw`\begin{array}{cc}1&2\\3&4\end{array}`)));
  assert.ok(lined.full.columns.length > 0 && lined.full.rows.length > 0);
  assert.deepEqual(plain.full, { columns: [], rows: [] });
});

test("the thin strokes of a formula keep their color on a screen, and bold is bolder still", () => {
  const strength = (source) => {
    const request = { source, foreground: "#4b3f34", emPx: 32, mode: "inline" };
    const cell = { cellWidthPx: 14, cellHeightPx: 32, maxColumns: 60, maxRows: 32 };
    return strengthOf(typesetCells({ ...request, ...cell }), cell.cellWidthPx, cell.cellHeightPx);
  };
  for (const source of ["A_t", String.raw`\theta \leftarrow \theta - \eta g`, "q^2", "x_i"])
    assert.ok(strength(source) > 0.68, source + " " + strength(source));
  assert.ok(strength(String.raw`\mathbf{x}`) > strength(String.raw`\mathrm{x}`) + 0.05);
});

test("the number of an equation stands at the right edge, on the line of its equation", () => {
  const wide = (source, maxColumns = 60) => typesetCells(cells(source, { maxColumns }));
  const numbered = wide("x+y=z\\tag{1}");
  assert.equal(numbered.columns, 60);
  assert.equal(numbered.rows, wide("x+y=z").rows);
  const { columns } = inkOf(numbered);
  assert.ok(numbered.widthPx - columns.at(-1) < 9, "it ends at the edge");
  const jump = columns.findIndex((x, index) => x - columns[index - 1] > 100);
  const middle = (columns[0] + columns[jump - 1]) / 2;
  assert.ok(Math.abs(middle - numbered.widthPx / 2) < 9, "the equation stays in the middle");
  assert.equal(wide("x+y=z\\tag{1}", 10).rows, 2, "a number without room beside goes below");
  assert.equal(
    typesetCells(cells("\\begin{align}x\\\\y\\end{align}", { maxColumns: 60, number: 9 })).data,
    wide("\\begin{align}x\\tag{9}\\\\y\\tag{10}\\end{align}").data,
    "the lines count on from the first number",
  );
  const number = (source) => inkOf(wide(source)).columns.filter((x) => x > 900);
  const [own, tag] = ["\\begin{equation}x\\end{equation}", "x\\tag{1}"].map(number);
  assert.ok(Math.abs(own[0] - tag[0]) <= 1 && Math.abs(own.length - tag.length) <= 1, "KaTeX numbers its environments");
  const lines = inkOf(wide("\\begin{align}a&=b\\\\c&=d\\nonumber\\\\e&=f\\tag{*}\\end{align}"));
  const right = lines.columns.filter((x) => x > 900);
  assert.ok(right.length > 20);
  assert.ok(inkOf(typeset(request("x\\tag{1}"))).columns.length > inkOf(typeset(request("x"))).columns.length + 20);
});

test("parts far beside, above or below their formula stay within its picture", () => {
  // resvg does not throw for a clipped part outside the canvas: it ends the whole process, and Pi with it.
  for (const source of [
    String.raw`\kern{-40em}\sqrt{x}y`,
    String.raw`\mathllap{\overbrace{abcdef}}x`,
    String.raw`x\raisebox{30em}{$\widehat{ab}$}`,
    String.raw`\smash{\raisebox{-9em}{$\xrightarrow{ab}$}}x`,
  ]) {
    const { columns, rows } = inkOf(typesetCells(cells(source)));
    assert.ok(columns.length > 1 && rows.length > 1, source);
    assert.ok(typeset(request(source)).data);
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
  assert.equal(cache.get(good), "waiting");
  assert.equal(cache.get(good), "waiting");
  assert.equal(cache.get(bad), "waiting");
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

test("an inline formula stands on the baseline of the prose, or a little above it to stay legible", () => {
  const inline = (source, extra) => typesetCells(cells(source, { mode: "inline", maxColumns: 40, ...extra }));
  const prose = Math.round(18 * 0.78) * 2;
  for (const source of ["x_i", "E = mc", String.raw`\hat{x}`]) {
    const result = inline(source);
    assert.deepEqual([result.rows, result.heightPx, result.baselinePx], [1, 18 * 2, prose], source);
    checkPng(result);
  }
  for (const source of ["f(x)", String.raw`\sum_{i=1}^n i`, String.raw`\frac{a}{b}`, String.raw`\int_0^1 f`]) {
    const { rows, baselinePx } = inline(source);
    assert.equal(rows, 1, source);
    assert.ok(baselinePx < prose && baselinePx >= prose - 2 * 18 * 0.17, `${source}: ${baselinePx} of ${prose}`);
  }
});

test("an inline formula too tall or too wide for its line is set like a display", () => {
  const inline = (source, extra) => typesetCells(cells(source, { mode: "inline", maxColumns: 40, ...extra }));
  for (const source of [String.raw`\dfrac{\pi^2}{6}`, String.raw`\begin{pmatrix}a&b\\c&d\end{pmatrix}`, "a \\\\ b"]) {
    const { data, rows } = inline(source);
    assert.ok(rows > 1, source);
    assert.equal(data, typesetCells(cells(source, { maxColumns: 40 })).data, "at full size");
    assert.throws(() => inline(source, { maxRows: 1 }), /illegible/u);
  }
  for (const source of [String.raw`x=1\tag{1}`, String.raw`\begin{align}a&=b\end{align}`])
    assert.equal(
      inline(source).data,
      typesetCells(cells(source, { maxColumns: 40 })).data,
      "KaTeX allows it in a display only",
    );
  const wide = "a+b+c+d+e+f+g+h";
  assert.ok(inline(wide).columns > 20 && inline(wide).rows === 1, "a line has room for more than a few letters");
  assert.ok(inline(wide, { maxColumns: 16 }).columns <= 16);
  assert.throws(() => inline(wide, { maxColumns: 4 }), /illegible/u, "a formula as small as dust helps nobody");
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

test("a picture has fewer pixels where its cells hold more than a terminal takes, and never fails for that", () => {
  const drawn = (source, cell, most) =>
    typesetCells(cells(source, { cellWidthPx: cell, cellHeightPx: cell, maxColumns: most, maxRows: most }));
  const square = drawn(String.raw`\rule{50em}{50em}`, 24, 100);
  assert.equal(square.widthPx, square.columns * 24);
  assert.equal(square.heightPx, square.rows * 24);
  checkPng(square);
  for (const [source, cell, most, columns] of [
    ["x\\tag{1}", 28, 200, 200],
    ["x".repeat(200), 64, 297, 115],
    [String.raw`\rule{70em}{70em}`, 40, 100, 70],
  ]) {
    const large = drawn(source, cell, most);
    assert.equal(large.columns, columns);
    assert.ok(Math.abs(large.widthPx / large.columns - large.heightPx / large.rows) < 1, "in proportion");
    assert.ok(large.widthPx > 2000 || large.widthPx === large.heightPx, `${large.widthPx} pixels`);
    checkPng(large);
  }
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

test("inline and display requests use the styles of TeX, not just different raster scales", () => {
  const source = String.raw`\sum_{i=1}^n i`;
  const inline = typesetSvg({ ...request(source), mode: "inline" });
  const display = typesetSvg({ ...request(source), mode: "display" });
  assert.ok(inline.heightPx < display.heightPx && inline.widthPx > display.widthPx, "limits stand beside or above");
  assert.equal(typesetCells(cells(source, { mode: "inline" })).rows, 1);
  assert.throws(() => typesetSvg({ ...request(source), mode: "unknown" }));
});

test("cell renders keep the guards for sources and macros in both modes", () => {
  for (const mode of ["display", "inline"]) {
    for (const source of [
      "",
      "x".repeat(8193),
      String.raw`\includegraphics{https://example.com/image.png}`,
      String.raw`\def\loop{\loop}\loop`,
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
  const second = typesetSvg({ ...request(source), foreground: "#123456", emPx: 32 });
  const after = geometryCacheStatus();
  assert.equal(after.typesets - before.typesets, 1);
  assert.equal(after.hits - before.hits, 1);
  assert.match(second.svg, /#123456/u);
  assert.doesNotMatch(second.svg, /#dddddd|currentColor/u);
  assert.ok(second.widthPx > first.widthPx);
  assert.throws(() => typesetSvg({ ...request(source), foreground: "red" }), /parameters/u);
  assert.throws(() => typesetSvg(request(String.raw`\warmprivate`)));
});
