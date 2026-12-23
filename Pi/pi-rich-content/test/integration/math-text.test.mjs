import assert from "node:assert/strict";
import { test } from "node:test";
import katex from "katex";
import { createTextMathRenderer } from "../../src/markdown/math-text.ts";
import { tui } from "../support/host.mjs";

const make = (t) => {
  const renderer = createTextMathRenderer(tui.visibleWidth);
  t.after(() => renderer.dispose());
  return renderer;
};
const rectangle = (lines, width = Math.max(...lines.map((line) => tui.visibleWidth(line)))) =>
  lines.map((line) => line + " ".repeat(width - tui.visibleWidth(line)));
const invariant = (layout, columns) => {
  assert.ok(layout);
  assert.ok(layout.width > 0 && layout.width <= columns && layout.width <= 256);
  assert.ok(layout.lines.length > 0 && layout.lines.length <= 64);
  assert.ok(layout.width * layout.lines.length <= 8192);
  assert.ok(Number.isSafeInteger(layout.baseline) && layout.baseline >= 0 && layout.baseline < layout.lines.length);
  for (const line of layout.lines) {
    assert.equal(tui.visibleWidth(line), layout.width, JSON.stringify(line));
    assert.doesNotMatch(line, /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{M}\p{Zl}\p{Zp}]|:\/\/|www\./u);
  }
};

const snapshots = [
  ["a normal fraction", String.raw`\frac{a+b}{c}`, 1, [" a + b", "───────", "   c"]],
  ["a simple radical with a real overbar", String.raw`\sqrt{x}`, 1, ["┌─", "√x"]],
  [
    "the quadratic formula",
    String.raw`x=\frac{-b\pm\sqrt{b^2-4ac}}{2a}`,
    2,
    ["          ┌────────", "     −b ± √b² − 4ac", "x = ────────────────", "           2a"],
  ],
  ["an indexed root", String.raw`\sqrt[3]{x+1}`, 1, ["3┌─────", " √x + 1"]],
  ["a tall radical with a continuing stem", String.raw`\sqrt{\frac{x}{y}}`, 2, ["┌───", "│ x", "│───", "√ y"]],
  ["a two-dimensional root index", String.raw`\sqrt[\frac{1}{n}]{x}`, 3, [" 1", "───", " n ┌─", "   √x"]],
  ["complete Unicode scripts", String.raw`x_i^2+y^{n+1}`, 0, ["xᵢ² + yⁿ⁺¹"]],
  ["incomplete script alphabets without partial substitutions", String.raw`x_{ab}^{c+d}`, 1, [" c + d", "x", " ab"]],
  [
    "mixed tall fractions, brackets and scripts",
    String.raw`\frac{1}{2}+\left(\frac{a}{b}\right)^{q+1}`,
    2,
    ["           q + 1", " 1    ⎛ a ⎞", "─── + ⎜───⎟", " 2    ⎝ b ⎠"],
  ],
  ["sum limits", String.raw`\sum_{i=1}^n i^2`, 1, ["  n", "  ∑   i²", "i = 1"]],
  ["an integral and an exponential", String.raw`\int_0^\infty e^{-x}\,dx`, 1, [" ∞  −x", "∫  e   dx", " 0"]],
  [
    "named operator limits and function application",
    String.raw`\lim_{x\to0}\frac{\sin x}{x}`,
    1,
    ["       sin x", "lim   ───────", "x → 0    x"],
  ],
  ["a parenthesized matrix", String.raw`\begin{pmatrix}a&b\\c&d\end{pmatrix}`, 1, ["⎛a  b⎞", "⎜    ⎟", "⎝c  d⎠"]],
  [
    "a matrix with tall cells",
    String.raw`\begin{bmatrix}1&2\\\frac{3}{x}&4\end{bmatrix}`,
    2,
    ["⎡ 1   2⎤", "⎢      ⎥", "⎢ 3    ⎥", "⎢───  4⎥", "⎣ x    ⎦"],
  ],
  [
    "cases",
    String.raw`f(x)=\begin{cases}x^2&x>0\\-x&x\le0\end{cases}`,
    1,
    ["       ⎧x²  x > 0", "f(x) = ⎨", "       ⎩−x  x ≤ 0"],
  ],
  [
    "aligned equations with an empty cell",
    String.raw`\begin{aligned}a&=b+c\\&=d\end{aligned}`,
    1,
    ["a = b + c", "", "  = d"],
  ],
  [
    "multiple aligned column pairs",
    String.raw`\begin{aligned}a&=b & c&=d\\e&=f&g&=h\end{aligned}`,
    1,
    ["a = b  c = d", "", "e = f  g = h"],
  ],
  ["a binomial without an invented fraction rule", String.raw`\binom{n}{k}`, 1, ["⎛ n ⎞", "⎜   ⎟", "⎝ k ⎠"]],
  ["wide Unicode text centered by display columns", String.raw`\frac{\text{你好}}{x}`, 1, [" 你好", "──────", "  x"]],
];
for (const [name, source, baseline, lines] of snapshots) {
  test(`text math snapshot: ${name}`, (t) => {
    const renderer = make(t);
    const expected = rectangle(lines);
    const width = tui.visibleWidth(expected[0]);
    const result = renderer.render(source, width);
    invariant(result, width);
    assert.deepEqual(result, { lines: expected, width, baseline });
    assert.deepEqual(renderer.render(source, 300), result, "a wider viewport must not change geometry");
    if (width > 1) assert.equal(renderer.render(source, width - 1), undefined, "no cropping or broken diagrams");
    assert.deepEqual(renderer.render(source, width), result, "a narrow miss must not poison the cached layout");
  });
}

test("other common roots, limits, delimiters and table alignments remain rectangular", (t) => {
  const renderer = make(t);
  for (const source of [
    String.raw`\sqrt{\sqrt{a}+\frac{b}{c}}`,
    String.raw`\int\limits_0^1 f(x)\,dx`,
    String.raw`\prod_{j=1}^{m+n}a_j`,
    String.raw`\sum\nolimits_{i=1}^n i`,
    String.raw`\operatorname*{argmax}_{x\in X}f(x)`,
    String.raw`\left.\frac{df}{dx}\right|_{x=0}`,
    String.raw`\left\lfloor\frac{a}{b}\right\rfloor`,
    String.raw`\left\lceil\frac{a}{b}\right\rceil`,
    String.raw`\begin{Bmatrix}1&2\\3&4\end{Bmatrix}`,
    String.raw`\begin{vmatrix}1&2\\3&4\end{vmatrix}`,
    String.raw`\begin{Vmatrix}1&2\\3&4\end{Vmatrix}`,
    String.raw`\begin{array}{rl}a&b\\long&d\end{array}`,
    String.raw`\begin{gathered}a=b\\c=d\end{gathered}`,
    String.raw`\begin{aligned}a&=\frac{1}{x}\\b&=\sqrt{y}\end{aligned}`,
    String.raw`x^{\frac{a}{b}}_{\sqrt{y}}`,
    String.raw`\text{概率}=\frac{1}{2}`,
    String.raw`a\quad b\,c`,
    String.raw`x'+\alpha\le\beta\to\infty`,
  ])
    invariant(renderer.render(source, 160), 160);
});

test("styles and metadata that cannot be preserved fall back, including metadata absent from MathML", (t) => {
  const renderer = make(t);
  for (const source of [
    String.raw`\mathbb{R}`,
    String.raw`\mathbf{x}`,
    String.raw`\mathit{xy}`,
    String.raw`\mathnormal{x}`,
    String.raw`\mathrm{x}`,
    String.raw`\boldsymbol{\alpha}`,
    String.raw`\mathcal{F}`,
    String.raw`\textbf{hi}`,
    String.raw`\color{red}{x}`,
    String.raw`\textcolor{red}{x}`,
    String.raw`\Huge x`,
    String.raw`\rule{2em}{1pt}`,
    String.raw`\overline{x}`,
    "\\underline{x}",
    String.raw`\hat{x}`,
    String.raw`\vec{x}`,
    String.raw`\cancel{x}`,
    String.raw`\sout{x}`,
    String.raw`\boxed{x}`,
    String.raw`\fbox{x}`,
    "\\underbrace{x+y}_{n}",
    String.raw`\overset{!}{=}`,
    String.raw`\phantom{x}`,
    String.raw`\hphantom{x}`,
    String.raw`\smash{x}`,
    String.raw`\llap{x}`,
    String.raw`\raisebox{1em}{x}`,
    String.raw`x\tag{1}`,
    String.raw`x\notag`,
    String.raw`x\nonumber`,
    String.raw`\begin{array}{c|c}1&2\\3&4\end{array}`,
    String.raw`\begin{array}{cc}1&2\\\hline3&4\end{array}`,
    String.raw`\begin{array}{cc}1&2\\\hdashline3&4\end{array}`,
    String.raw`\begin{array}{cc}\hline1&2\\3&4\end{array}`,
    String.raw`\begin{array}{cc}1&2\\[2em]3&4\end{array}`,
    String.raw`\def\br{\\}\begin{matrix}1\br[4ex]2\end{matrix}`,
    String.raw`\let\br=\\\begin{matrix}1\br[4ex]2\end{matrix}`,
    String.raw`\renewcommand{\arraystretch}{2}\begin{matrix}1\\2\end{matrix}`,
    String.raw`\genfrac{}{}{2pt}{}{a}{b}`,
    String.raw`x\!y`,
    String.raw`\kern{-1em}x`,
    String.raw`\left\langle\frac{x}{y}\right\rangle`,
    String.raw`\bigl(x\bigr)`,
    String.raw`\not\approx`,
    String.raw`\text{á}`,
    String.raw`\text{é}`,
  ])
    assert.equal(renderer.render(source, 256), undefined, source);
});

test("malformed, executable, URL-bearing and adversarial source is silent and safe", (t) => {
  const renderer = make(t);
  const logged = [];
  for (const name of ["log", "warn", "error"]) t.mock.method(console, name, (...args) => logged.push(args));
  const fetched = t.mock.method(globalThis, "fetch", () => {
    throw new Error("unexpected network");
  });
  for (const source of [
    "",
    " ",
    "x".repeat(2049),
    String.raw`\frac{1}{`,
    "}",
    "\\unknowncommand{x}",
    String.raw`\def\loop{\loop}\loop`,
    String.raw`\edef\loop{\loop}\loop`,
    String.raw`\def\a{\a\a}\a`,
    String.raw`\require{html}`,
    String.raw`\href{https://example.invalid}{x}`,
    "\\url{https://example.invalid}",
    String.raw`\includegraphics{file:///etc/passwd}`,
    String.raw`\htmlStyle{color:red}{x}`,
    String.raw`\text{https://example.invalid}`,
    String.raw`\text{www.example.invalid}`,
    String.raw`\text{mailto:person@example.invalid}`,
    String.raw`\text{javascript:alert(1)}`,
    String.raw`\text{vscode:open}`,
    String.raw`\text{custom-action:payload}`,
    String.raw`\char"1B`,
    String.raw`\message{secret}`,
    String.raw`\html@mathml{x}{y}`,
    "\x1b[31mx",
    "\x1b]8;;https://example.invalid\x07x",
    "\x00x",
    "\x85x",
    "\u202ex",
    "\u2066x",
    "\u200bx",
    "\ud800",
    "\ue000",
    "\u2028",
    "{".repeat(25) + "x" + "}".repeat(25),
    "\\sqrt".repeat(25) + "{x}",
    String.raw`\alpha `.repeat(129),
    String.raw`\frac{1}{2}+`.repeat(33) + "x",
    "x % unsupported comments\ny",
    String.raw`\hspace{100000em}x`,
  ])
    assert.equal(renderer.render(source, 256), undefined, JSON.stringify(source));
  assert.deepEqual(logged, []);
  assert.equal(fetched.mock.callCount(), 0);
});

test("macro definitions cannot hide directives or leak state into subsequent formulas", (t) => {
  const renderer = make(t);
  assert.equal(renderer.render(String.raw`\privatefoo`, 80), undefined);
  assert.equal(renderer.render(String.raw`\gdef\privatefoo{x}\privatefoo`, 80), undefined);
  assert.equal(renderer.render(String.raw`\privatefoo`, 80), undefined);
  assert.equal(renderer.render(String.raw`\newcommand{\otherfoo}{y}\otherfoo`, 80), undefined);
  assert.equal(renderer.render(String.raw`\otherfoo`, 80), undefined);
  assert.equal(renderer.render(String.raw`\gdef\alpha{z}\alpha`, 80), undefined);
  assert.deepEqual(renderer.render(String.raw`\alpha`, 80)?.lines, ["α"]);
  assert.equal(renderer.render(String.raw`\gdef\frac#1#2{x}\frac{a}{b}`, 80), undefined);
  assert.deepEqual(renderer.render(String.raw`\frac{a}{b}`, 80)?.lines, [" a ", "───", " b "]);
});

test("the public KaTeX options are bounded; successes and failures are cached independently of width", (t) => {
  const original = katex.renderToString.bind(katex);
  const calls = [];
  t.mock.method(katex, "renderToString", (source, options) => {
    calls.push({ source, options });
    assert.equal(options.macros.leaked, undefined);
    options.macros.leaked = "x";
    return original(source, options);
  });
  const renderer = make(t);
  const source = String.raw`\frac{a}{b}`;
  assert.equal(renderer.render(source, 1), undefined);
  invariant(renderer.render(source, 80), 80);
  assert.equal(renderer.render(String.raw`\badcommand`, 80), undefined);
  assert.equal(renderer.render(String.raw`\badcommand`, 20), undefined);
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0].options.macros, calls[1].options.macros);
  for (const { options } of calls) {
    assert.deepEqual(
      { ...options, macros: null },
      {
        output: "mathml",
        displayMode: true,
        trust: false,
        throwOnError: true,
        strict: "error",
        macros: null,
        maxExpand: 256,
        maxSize: 4,
      },
    );
  }
});

test("returned rows are defensive copies and dispose is terminal and idempotent", (t) => {
  const renderer = make(t);
  const source = String.raw`\sqrt{x}`;
  const first = renderer.render(source, 80);
  first.lines[0] = "corrupted";
  first.lines.push("extra");
  first.width = 1000;
  first.baseline = 100;
  assert.deepEqual(renderer.render(source, 80), { lines: ["┌─", "√x"], width: 2, baseline: 1 });
  renderer.dispose();
  renderer.dispose();
  assert.equal(renderer.render(source, 80), undefined);
  assert.equal(renderer.render("new", 80), undefined);
});

test("invalid viewports and width metrics never produce malformed rectangles", (t) => {
  const renderer = make(t);
  for (const columns of [0, -1, NaN, Infinity, -Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1, "80", null]) {
    assert.equal(renderer.render("x", columns), undefined);
  }
  invariant(renderer.render("x", 1), 1);
  for (const visibleWidth of [
    () => -1,
    () => NaN,
    () => Infinity,
    () => 0.5,
    (text) => (text === "─" ? 2 : tui.visibleWidth(text)),
    (text) => (text === "x" ? 0 : tui.visibleWidth(text)),
    (text) => (text === "x" ? 257 : tui.visibleWidth(text)),
    () => {
      throw new Error("host failure");
    },
  ]) {
    const broken = createTextMathRenderer(visibleWidth);
    assert.equal(broken.render("x", 256), undefined);
    broken.dispose();
  }
  const nonadditive = createTextMathRenderer((text) => (text === "xx" ? 1 : tui.visibleWidth(text)));
  assert.equal(nonadditive.render("xx", 80), undefined, "context-sensitive widths cannot shift structural columns");
  nonadditive.dispose();
});

test("layout dimensions and table cardinality are bounded rather than shrunk", (t) => {
  const renderer = make(t);
  invariant(renderer.render("x".repeat(256), 256), 256);
  for (const source of [
    "x".repeat(257),
    String.raw`\begin{matrix}` + Array(17).fill("x").join(" & ") + String.raw`\end{matrix}`,
    String.raw`\begin{matrix}` +
      Array(17)
        .fill("x")
        .join(String.raw`\\`) +
      String.raw`\end{matrix}`,
    String.raw`\begin{matrix}` +
      Array(16)
        .fill(String.raw`\frac{\frac{1}{2}}{3}`)
        .join(String.raw`\\`) +
      String.raw`\end{matrix}`,
  ])
    assert.equal(renderer.render(source, 1000), undefined, source);
});

// Synthetic public MathML fixtures exercise schema drift and otherwise hard to
// reach budgets. Production only accepts markup obtained from renderToString.
const xml = (body, source = "fixture") =>
  `<math xmlns="http://www.w3.org/1998/Math/MathML" display="block"><semantics>${body}<annotation encoding="application/x-tex">${source}</annotation></semantics></math>`;

test("public MathML schema compatibility fails closed on unknown nodes, attributes and parser repairs", (t) => {
  let markup;
  t.mock.method(katex, "renderToString", () => markup);
  const logged = [];
  for (const name of ["log", "warn", "error"]) t.mock.method(console, name, (...args) => logged.push(args));
  for (markup of [xml("<mi>x</mi>"), `<span class="katex">${xml("<mi>x</mi>")}</span>`]) {
    const renderer = make(t);
    assert.deepEqual(renderer.render("fixture", 80)?.lines, ["x"]);
  }
  const invalid = [
    xml("<maction><mi>x</mi></maction>"),
    xml("<mphantom><mi>x</mi></mphantom>"),
    xml('<menclose notation="box"><mi>x</mi></menclose>'),
    xml('<mi href="https://example.invalid">x</mi>'),
    xml('<mi onclick="x">x</mi>'),
    xml('<mi style="color:red">x</mi>'),
    xml('<mi mathvariant="bold">x</mi>'),
    xml("<mi>Γ</mi>"), // Default italic must not collapse into ordinary upright Gamma.
    xml('<mi mathvariant="normal" data-new="meaningful">x</mi>'),
    xml('<mstyle mathcolor="red"><mi>x</mi></mstyle>'),
    xml('<mover accent="true"><mi>x</mi><mo>^</mo></mover>'),
    xml("<munder><mi>x</mi><mi>n</mi></munder>"),
    xml('<mfrac linethickness="2px"><mn>1</mn><mn>2</mn></mfrac>'),
    xml("<mfrac><mn>1</mn></mfrac>"),
    xml("<msqrt><mi>x</mi><mi>y</mi></msqrt>"),
    xml("<mo><mi>x</mi></mo>"),
    xml('<mspace width="-1em"/>'),
    xml("<mspace/>"),
    xml('<mtable width="100%"><mtr><mtd><mi>x</mi></mtd></mtr></mtable>'),
    xml('<mtable rowlines="solid"><mtr><mtd><mi>x</mi></mtd></mtr></mtable>'),
    xml("<mtable><mtr><mtd><mi>x</mi></mtd></mtr><mtr/></mtable>"),
    xml("<mtable><mlabeledtr><mtd><mi>x</mi></mtd></mlabeledtr></mtable>"),
    xml('<mtable><mtr><mtd columnspan="2"><mi>x</mi></mtd></mtr></mtable>'),
    xml('<mrow aria-label="new semantics"><mi>x</mi></mrow>'),
    xml('<mi xmlns="urn:other">x</mi>'),
    xml("<mi>x</mi>", "not fixture"),
    xml("<mi>x</mi>").replace('encoding="application/x-tex"', 'encoding="text/html"'),
    xml("<mi>x</mi>").replace('display="block"', 'display="inline"'),
    xml("<mi>x</mi>").replace("</semantics>", "<annotation-xml/></semantics>"),
    `<span class="unknown">${xml("<mi>x</mi>")}</span>`,
    `unexpected${xml("<mi>x</mi>")}`,
    `${xml("<mi>x</mi>")}unexpected`,
    "<math><mi>&broken;</mi></math>",
    xml("<mi>x</mo>"),
    xml("<mi>x&y</mi>"),
    `<!DOCTYPE math [<!ENTITY x SYSTEM "file:///etc/passwd">]>${xml("<mi>&x;</mi>")}`,
    `<?xml-stylesheet href="https://example.invalid"?>${xml("<mi>x</mi>")}`,
    xml("<mi><!-- comment -->x</mi>"),
    xml("<mtext>https://example.invalid</mtext>"),
    xml("<mtext>custom-action:payload</mtext>"),
    xml("<mrow><mi>https</mi><mi>://</mi><mi>example.invalid</mi></mrow>"),
    xml("<mtext>&#27;[31mx</mtext>"),
    xml("<mtext>&#x202e;x</mtext>"),
    xml("<mtext>&#x2061;</mtext>"),
    xml("<mi>&#x338;</mi>"),
  ];
  for (markup of invalid) {
    const renderer = make(t);
    assert.equal(renderer.render("fixture", 256), undefined, markup);
  }
  assert.deepEqual(logged, []);
});

test("generated markup, parsed nodes/depth, dimensions/area and cumulative work have independent limits", (t) => {
  let markup;
  t.mock.method(katex, "renderToString", () => markup);
  const table = (width, rows) =>
    `<mtable>${Array(rows)
      .fill(`<mtr><mtd><mtext>${"x".repeat(width)}</mtext></mtd></mtr>`)
      .join("")}</mtable>`;
  const wrap = (body, levels) => "<mrow>".repeat(levels) + body + "</mrow>".repeat(levels);
  const fixtures = [
    [xml("<mi>x</mi>"), true],
    [xml(`<mtext>${"x".repeat(65_537)}</mtext>`), false],
    [xml(`<mrow>${"<mrow/>".repeat(1025)}</mrow>`), false],
    [xml(wrap("<mi>x</mi>", 49)), false],
    [xml("<mtext>" + "x".repeat(257) + "</mtext>"), false],
    [xml(table(100, 16)), true],
    [xml(table(256, 16)), true], // 256 × 31 fits the area budget.
    [xml(`<msup>${table(256, 16)}<mi>q</mi></msup>`), false], // Width, not just source length.
    [xml(`<mfrac>${table(132, 16)}${table(132, 16)}</mfrac>`), false], // 134 × 63 > area budget.
    [xml(`<mfrac>${table(2, 16)}<msqrt>${table(2, 16)}</msqrt></mfrac>`), true], // Exactly 64 rows.
    [xml(`<msqrt><mfrac>${table(2, 16)}<msqrt>${table(2, 16)}</msqrt></mfrac></msqrt>`), false],
    [xml(wrap(table(130, 16), 36)), false], // Legal depth and area, excessive intermediate allocations.
  ];
  for (const [value, supported] of fixtures) {
    markup = value;
    const renderer = make(t);
    const result = renderer.render("fixture", 1000);
    if (supported) invariant(result, 1000);
    else assert.equal(result, undefined, `markup length ${value.length}`);
  }
});

test("cache entry count is bounded, LRU hits are stable, and failures occupy entries too", (t) => {
  const original = katex.renderToString.bind(katex);
  const calls = t.mock.method(katex, "renderToString", original);
  const renderer = make(t);
  const source = String.raw`\sqrt{x}`;
  const reference = renderer.render(source, 80);
  for (let i = 0; i < 127; i++) renderer.render(`x+${i}`, 80);
  assert.equal(calls.mock.callCount(), 128);
  assert.deepEqual(renderer.render(source, 80), reference);
  renderer.render(String.raw`\badcommand`, 80);
  assert.deepEqual(renderer.render(source, 80), reference, "recent success survives eviction");
  assert.equal(calls.mock.callCount(), 129);
  assert.equal(renderer.render("x+0", 80), undefined, "evicted formulas select caller fallback until reload");
  assert.equal(calls.mock.callCount(), 129, "eviction cannot trigger synchronous retypesetting");
  renderer.render(String.raw`\badcommand`, 80);
  assert.equal(calls.mock.callCount(), 129, "failures are cached");
});

test("cache byte budget evicts large results before the entry limit", (t) => {
  const original = katex.renderToString.bind(katex);
  const calls = t.mock.method(katex, "renderToString", original);
  const renderer = make(t);
  const large = (i) =>
    String.raw`\begin{matrix}` +
    Array(16)
      .fill(`\\text{${"x".repeat(80)}${i}}`)
      .join(String.raw`\\`) +
    String.raw`\end{matrix}`;
  const reference = renderer.render(large(0), 160);
  invariant(reference, 160);
  for (let i = 1; i < 90; i++) invariant(renderer.render(large(i), 160), 160);
  assert.equal(calls.mock.callCount(), 90);
  assert.equal(renderer.render(large(0), 160), undefined);
  assert.equal(calls.mock.callCount(), 90, "byte-budget eviction also keeps a request tombstone");
});

test("adjacent fractions and named operators do not merge mathematical groups", (t) => {
  const renderer = make(t);
  const product = renderer.render(String.raw`\frac{a+b}{c}\frac{d}{e}`, 80);
  invariant(product, 80);
  assert.deepEqual(
    product.lines.map((line) => line.trimEnd()),
    [" a + b   d", "─────── ───", "   c     e"],
  );
  for (const source of [String.raw`a\sin x`, String.raw`a\sin^2 x`, String.raw`a\operatorname{rank} A`]) {
    assert.match(renderer.render(source, 80).lines.join("\n"), /^a (?:sin|rank)/);
  }
  assert.match(renderer.render(String.raw`a\frac{1}{b}c`, 80).lines[1], /^a ─── c$/);
});

test("font aliases and internal macros cannot bypass meaningful-metadata rejection", (t) => {
  const renderer = make(t);
  for (const source of [
    String.raw`\Gamma+\varGamma`,
    String.raw`\varTheta`,
    String.raw`\begin{matrix}1\@firstoftwo{\\}{}[4ex]2\end{matrix}`,
    String.raw`\begin{matrix}1\@firstoftwo{\\}{}[-4ex]2\end{matrix}`,
    String.raw`\expandafter\sqrt\relax{x}`,
  ])
    assert.equal(renderer.render(source, 80), undefined);
  assert.deepEqual(renderer.render(String.raw`\Gamma`, 80)?.lines, ["Γ"]);
});

test("ignored line breaks and conditional row-size expansion do not silently disappear", (t) => {
  const renderer = make(t);
  for (const source of [
    String.raw`1\\2`,
    String.raw`\begin{matrix}1\TextOrMath{}{\\}[4ex]2\end{matrix}`,
    String.raw`\begin{matrix}1\TextOrMath{}{\\}[-4ex]2\end{matrix}`,
  ])
    assert.equal(renderer.render(source, 80), undefined);
  assert.deepEqual(renderer.render(String.raw`\begin{matrix}1\\2\end{matrix}`, 80)?.lines, ["1", " ", "2"]);
});

test("transcripts beyond the LRU settle without synchronous parse/eviction cycles", (t) => {
  const calls = t.mock.method(katex, "renderToString", katex.renderToString.bind(katex));
  const renderer = make(t);
  for (let pass = 0; pass < 4; pass++) {
    for (let i = 0; i < 129; i++) renderer.render(`x+${i}`, 80);
    assert.equal(calls.mock.callCount(), 129);
  }
});

test("new display formulas still render after the bounded attempt history fills", (t) => {
  const calls = t.mock.method(katex, "renderToString", katex.renderToString.bind(katex));
  const renderer = make(t);
  for (let i = 0; i < 4095; i++) assert.equal(renderer.render(`\x00${i}`, 80), undefined);
  assert.deepEqual(renderer.render("x", 80)?.lines, ["x"]);
  assert.deepEqual(renderer.render("y", 80)?.lines, ["y"]);
  assert.deepEqual(renderer.render("x", 80)?.lines, ["x"]);
  assert.equal(calls.mock.callCount(), 2);
});

test("resizing a long transcript reuses each live formula after the bounded history fills", (t) => {
  const calls = t.mock.method(katex, "renderToString", katex.renderToString.bind(katex));
  const renderer = make(t);
  const entries = Array.from({ length: 4097 }, (_, i) => ({ source: "\\frac{x}{" + i + "}" }));
  const pass = (width) => entries.map((entry) => renderer.render(entry.source, width, entry));
  const first = pass(80);
  assert.deepEqual(pass(100), first);
  assert.equal(calls.mock.callCount(), entries.length);
  assert.ok(renderer.render("y", 80, {}));
});

test("deterministic combinations preserve rectangularity, exact fit and baseline under redraw", (t) => {
  const renderer = make(t);
  const atoms = ["x", String.raw`\alpha`, String.raw`\text{中文}`, "x_i", "x^{q+1}", String.raw`\sqrt{y}`];
  for (const [i, a] of atoms.entries())
    for (const [j, b] of atoms.entries()) {
      const source = i % 2 ? `\\frac{${a}+${b}}{${j + 1}}` : `\\sqrt[${j + 2}]{${a}+${b}}`;
      const result = renderer.render(source, 256);
      invariant(result, 256);
      assert.equal(renderer.render(source, result.width - 1), undefined);
      assert.deepEqual(renderer.render(source, result.width), result);
    }
});
