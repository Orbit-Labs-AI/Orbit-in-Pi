import assert from "node:assert/strict";
import { test } from "node:test";
import { Resvg } from "@resvg/resvg-js";
import katex from "katex";
import { layOut } from "../../src/pictures/formula-layout.mjs";
import { typesetCells } from "../../src/pictures/math-typeset.mjs";
import { documents } from "../support/documents.mjs";
import { inkOf } from "../support/ink.mjs";
import { html, katexNames, options, stylesheet } from "../support/katex.mjs";

const picture = (source, extra) =>
  typesetCells({
    source,
    foreground: "#dddddd",
    mode: "display",
    cellWidthPx: 14,
    cellHeightPx: 32,
    maxColumns: 80,
    maxRows: 40,
    ...extra,
  });

/** KaTeX itself prints what \\show and \\message say, where the forms of the commands are tried. */
const silent = (t) => ["log", "error"].map((name) => t.mock.method(console, name, () => {}));

/** What the installed KaTeX names and the terminal does not draw, each with its reason. */
const EXCEPTIONS = {
  "\\]": "it only reports an error",
  "\\includegraphics": "a formula loads no file and no address",
};

test("the terminal typesets every command of the installed KaTeX", (t) => {
  const written = silent(t);
  const names = katexNames();
  assert.ok(names.length > 2000);
  assert.deepEqual(
    names.filter(({ tex }) => !tex).map(({ name }) => name),
    ["\\]"],
    "a name without a formula here is not tested",
  );
  for (const { mock } of written) mock.resetCalls();
  const failed = names.filter(({ name, tex }) => {
    if (name in EXCEPTIONS) return false;
    try {
      return !picture(tex).data;
    } catch {
      return true;
    }
  });
  assert.deepEqual(failed, []);
  assert.ok(
    written.every(({ mock }) => mock.callCount() === 0),
    "no command writes over the interface",
  );
  assert.throws(() => picture("\\includegraphics{x.png}"));
});

/** Pixels for one em, enough to see a hairline, and pixels across a sheet of formulas. */
const EM = 32;
const ACROSS = 4000;

/** How far each pixel of a sheet is from white. */
function inkOn(height, content) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${ACROSS}" height="${height}"><rect width="100%" height="100%" fill="#fff"/>${content}</svg>`;
  const { pixels } = new Resvg(svg, { font: { loadSystemFonts: false } }).render();
  return Uint8Array.from({ length: ACROSS * height }, (_, i) => {
    return 255 - Math.min(pixels[4 * i], pixels[4 * i + 1], pixels[4 * i + 2]);
  });
}

/** The pixels with ink on one sheet and none on the other, not even beside them. */
function* missing(from, to) {
  const around = [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((x) => y * ACROSS + x));
  for (let i = ACROSS + 1; i < from.length - ACROSS - 1; i++)
    if (from[i] > 160 && around.every((step) => to[i + step] < 40)) yield i;
}

test("a formula has its ink where a browser draws KaTeX's", async (t) => {
  silent(t);
  const real = [
    "x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}",
    "\\int_0^\\infty e^{-x^2}\\,dx=\\frac{\\sqrt\\pi}{2}",
    "\\left(\\sum_{k=1}^n a_k b_k\\right)^2\\le\\left(\\sum_{k=1}^n a_k^2\\right)",
    "f(x)=\\begin{cases}x^2&x\\ge0\\\\-x&x<0\\end{cases}",
    "\\begin{bmatrix}a_{11}&\\cdots&a_{1n}\\\\\\vdots&\\ddots&\\vdots\\end{bmatrix}",
    "\\begin{array}{|c|c|}\\hline a&\\dfrac{b}{c}\\\\\\hline\\end{array}",
    "\\cfrac{1}{1+\\cfrac{1}{1+\\cfrac{1}{x}}}+\\sqrt[3]{\\frac{x^3+y^3}{2}}+\\sqrt{\\begin{matrix}a\\\\b\\\\c\\\\d\\end{matrix}}",
    "\\underbrace{\\overbrace{a+b}^{x}+c}_{y}\\xrightarrow[u]{over}\\widehat{abc}\\hat{x}\\vec{v}\\overleftrightarrow{abc}",
    "\\operatorname*{arg\\,max}_{\\theta\\in\\Theta}\\lim_{n\\to\\infty}\\oint_{\\partial\\Sigma}\\mathbf{F}\\cdot d\\mathbf{r}",
    "{\\Huge x}{\\tiny x^{x^x}}\\text{caf\\'e \\textbf{bold \\textit{both}} \\texttt{mono}}",
    "\\mathllap{ab}x\\mathrlap{cd}\\mathclap{e}\\raisebox{1em}{y}\\Bigg(\\bigg(\\Big(\\big(x\\big)\\Big)\\bigg)\\Bigg)",
    "\\begin{CD}A@>a>>B\\\\@VbVV@AAcA\\\\C@=D\\end{CD}\\colorbox{unknown}{x}\\textcolor{unknown}{y}",
  ];
  const names = katexNames().filter(
    // Only Chinese and the like need a font this page lacks.
    ({ name, tex }) => tex && !(name in EXCEPTIONS) && !/[ÐÞþ]|(?:orig|image)of|⊶|⊷/u.test(tex),
  );
  // Numbers stand at the edge of the terminal, not of the formula.
  const formulas = [...real, ...names.map(({ tex }) => tex)].filter((tex) =>
    /katex-base(?![\s\S]*katex-tag)/.test(html(tex)),
  );
  const { capture, inspect, open } = documents(t);
  await open(
    "formulas.html",
    `<!doctype html><meta charset="utf-8"><style>${stylesheet()} body{margin:0;width:${ACROSS}px;background:#fff;color:#000;
    font-size:${EM / 1.21}px} p{display:inline-block;margin:.7em 1.2em;width:max-content} a{text-decoration:none;color:inherit}
    .katex-display{margin:0;width:max-content}.katex-display>.katex{text-align:left}
    .katex .mtable .vertical-separator{min-width:0}</style>${formulas.map((tex) => `<p>${html(tex)}</p>`).join("")}`,
  );
  await inspect("Promise.all([...document.fonts].map((font) => font.load())).then(() => true)");
  const places = await inspect(`[...document.querySelectorAll("p")].map((p) => {
    const strut = p.querySelector(".katex-base > .katex-strut");
    const baseline = strut.getBoundingClientRect().bottom + (parseFloat(strut.style.verticalAlign) || 0) * ${EM};
    const { left, top, right, bottom } = p.getBoundingClientRect();
    return { x: p.querySelector(".katex-html").getBoundingClientRect().left, baseline, left, top, right, bottom };
  })`);
  const height = Math.ceil(places.at(-1).bottom) + EM;
  const page = await capture({ x: 0, y: 0, width: ACROSS, height });
  const browser = inkOn(height, `<image href="data:image/png;base64,${page}" width="${ACROSS}" height="${height}"/>`);
  const drawn = formulas.map((tex, index) => {
    const { inner } = layOut(() => katex.__renderToHTMLTree(tex, options));
    const { x, baseline } = places[index];
    return `<g transform="translate(${x} ${baseline}) scale(${EM / 1000})">${inner.replaceAll("currentColor", "#000")}</g>`;
  });
  const terminal = inkOn(height, drawn.join(""));
  const wrong = new Map();
  for (const [what, pixels] of [
    ["too much", missing(terminal, browser)],
    ["lacking", missing(browser, terminal)],
  ])
    for (const pixel of pixels) {
      const [x, y] = [pixel % ACROSS, Math.floor(pixel / ACROSS)];
      const outside = ({ left, top, right, bottom }) =>
        Math.max(left - x, x - right, 0) + Math.max(top - y, y - bottom, 0);
      const nearest = places.reduce((best, place, index) => (outside(place) < outside(places[best]) ? index : best), 0);
      const key = `${formulas[nearest]}: ${what}`;
      wrong.set(key, (wrong.get(key) ?? 0) + 1);
    }
  // The dashes of a line begin elsewhere.
  assert.deepEqual(
    [...wrong].filter(([, pixels]) => pixels > 6),
    [],
  );
});

test("commands KaTeX lacks say the same as the ones it has", () => {
  for (const [command, same] of [
    ["\\norm{x}+\\abs{\\frac ab}", "\\left\\lVert x\\right\\rVert+\\left\\lvert\\frac ab\\right\\rvert"],
    ["\\norm*{x}", "\\lVert x\\rVert"],
    ["\\mathds{1}\\mathbbm{1}", "\\mathbb{1}\\mathbb{1}"],
    ["\\mbox{if }x", "\\text{if }x"],
    ["\\dv{f}{x}+\\pdv[2]{u}{t}", "\\frac{\\mathrm{d}f}{\\mathrm{d}x}+\\frac{\\partial^2u}{\\partial t^2}"],
    ["\\begin{psmallmatrix}a&b\\end{psmallmatrix}", "\\left(\\begin{smallmatrix}a&b\\end{smallmatrix}\\right)"],
    ["\\begin{cases*}x&if $x>0$\\end{cases*}", "\\begin{cases}x&\\text{if $x>0$}\\end{cases}"],
    ["\\matrix{a&b\\cr c&d}", "\\begin{matrix}a&b\\\\c&d\\end{matrix}"],
    ["\\label{eq:one}\\require{ams}x", "x"],
    ["\\href{https://example.com}{x}", "{x}"],
    ["\\color{BrickRed}x", "x"],
  ])
    assert.equal(picture(command).data, picture(same).data, command);
  assert.notEqual(picture("\\mathbb{1}").data, picture("1").data, "an indicator function is not a number");
});

test("a tag is whole in the narrowest place, beside its formula or below it", () => {
  for (const tag of ["1", "A.12", "Theorem 1234", "Assumption 12 (ii)"])
    for (const maxColumns of [8, 14, 24, 60]) {
      const { widthPx, ...image } = picture(`x\\tag{${tag}}`, { maxColumns });
      const { columns } = inkOf({ widthPx, ...image });
      const what = `${tag} in ${maxColumns}: ${columns[0]} to ${columns.at(-1)} of ${widthPx}`;
      assert.ok(columns[0] > 0 && columns.at(-1) < widthPx - 1 && columns.at(-1) > widthPx - 16, what);
    }
});

test("a definition holds for its formula only, and wins over the terminal's own", () => {
  const same = (defined, plain) => assert.equal(picture(defined).data, picture(plain).data, defined);
  same("\\newcommand{\\norm}[1]{<#1>}\\norm{x}", "<x>");
  same("\\newcommand{\\pair}[2][a]{(#1,#2)}\\pair{b}\\pair[c]{d}", "(a,b)(c,d)");
  same("\\DeclareMathOperator*{\\best}{arg\\,max}\\best_x", "\\operatorname*{arg\\,max}_x");
  same("\\DeclarePairedDelimiter{\\set}{\\{}{\\}}\\set{x}", "\\{x\\}");
  assert.throws(() => picture("\\pair{b}"));
  same("\\norm{x}", "\\left\\lVert x\\right\\rVert");
});

test("\\providecommand defines only what LaTeX and the formula lack", () => {
  const same = (defined, plain) => assert.equal(picture(defined).data, picture(plain).data, defined);
  same("\\providecommand{\\pi}{3}\\pi", "\\pi");
  same("\\providecommand{\\frac}[2]{#1/#2}\\frac{a}{b}", "\\frac{a}{b}");
  same("\\newcommand{\\vA}{x}\\providecommand{\\vA}[1][z]{y}\\vA", "x");
  same("\\providecommand*{\\mine}[1]{(#1)}\\mine{b}", "(b)");
  same("\\providecommand{\\norm}[1]{<#1>}\\norm{x}", "<x>");
});

test("chemistry, line breaks and the environments of AMS papers are typeset", () => {
  const rows = (tex) => picture(tex).rows;
  assert.equal(picture("\\ce{H2O}").data, picture("\\mathrm{H_2O}").data);
  assert.equal(rows("a \\\\ b \\\\ c"), 3, "each \\\\ begins a line");
  for (const [name, columns] of [
    ["multline", ""],
    ["eqnarray", ""],
    ["flalign*", ""],
    ["xalignat*", "{1}"],
    ["lgathered", ""],
  ])
    assert.ok(rows(`\\begin{${name}}${columns}a=b\\\\c=d\\end{${name}}`) > 1, name);
  const staircase = picture("\\begin{multline*}a+b+c\\\\d+e+f\\end{multline*}");
  assert.ok(staircase.columns > picture("\\begin{gathered}a+b+c\\\\d+e+f\\end{gathered}").columns + 1);
});
