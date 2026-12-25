import assert from "node:assert/strict";
import { test } from "node:test";
import katex from "katex";
import { equationsIn } from "../../src/markdown/equation-numbers.ts";
import { latexCommands } from "../../src/pictures/latex-commands.mjs";

/** The numbers KaTeX itself gives a formula. */
const drawn = (tex) =>
  katex
    .renderToString(tex, { displayMode: true, strict: false, trust: true, output: "html", macros: latexCommands() })
    .split("eqn-num").length - 1;

test("a formula has as many numbers as KaTeX draws", () => {
  for (const [tex, numbers] of [
    ["x \\\\ y", 0],
    ["\\begin{align*}a\\\\b\\end{align*}", 0],
    ["\\begin{aligned}a\\\\b\\end{aligned}\\tag{1}", 0],
    ["\\begin{align}a&=b\\\\c&=d\\end{align}", 2],
    ["\\begin {align}a\\\\b\\end {align}", 2],
    ["\\begin{align}a\\cr b\\newline c\\end{align}", 3],
    ["\\begin{align}a\\nonumber\\\\b\\tag{*}\\\\c\\notag\\\\d\\end{align}", 1],
    ["\\begin{align}a\\\\b\\\\\\end{align}", 3],
    ["\\begin{align}a\\\\[1em]b\\\\\\\\c\\end{align}", 4],
    ["\\begin{align}a&=5\\% % \\notag \\\\\n\\\\b\\end{align}", 2],
    ["\\begin{align}\\end{align}", 1],
    ["\\begin{align}\\begin{cases}a\\\\b\\end{cases}\\\\c\\end{align}", 2],
    ["\\begin{align}\\sum_{\\substack{i\\\\j}}x\\\\{a\\\\b}\\left(c\\\\d\\right)\\end{align}", 2],
    ["\\begin{align}a\\\\\\intertext{and}b\\end{align}", 2],
    ["\\begin{equation}a\\\\b\\end{equation}", 1],
    ["\\begin{equation}\\begin{split}a\\\\b\\end{split}\\end{equation}", 1],
    ["\\begin{equation}x\\tag{A}\\end{equation}", 0],
    ["\\begin{gather}a\\\\b\\end{gather}\\begin{alignat}{1}c\\end{alignat}", 3],
    [
      "\\begin{flalign}a\\\\b\\end{flalign}\\begin{xalignat}{1}c\\end{xalignat}\\begin{xxalignat}{1}d\\end{xxalignat}",
      3,
    ],
    ["\\begin{eqnarray}a&=&b\\\\c&\\le&d\\nonumber\\\\e&=&f\\end{eqnarray}", 2],
    ["\\begin{eqnarray*}a&=&b\\end{eqnarray*}", 0],
    ["\\begin{multline}a\\\\b\\\\[1em]c\\end{multline}", 1],
    ["\\begin{multline}a\\notag\\\\b\\end{multline}", 0],
    ["\\begin{multline*}a\\\\b\\end{multline*}", 0],
  ]) {
    assert.equal(drawn(tex), numbers, `KaTeX: ${tex}`);
    assert.equal(equationsIn(tex), numbers, tex);
  }
});
