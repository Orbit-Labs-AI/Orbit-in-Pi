import assert from "node:assert/strict";
import { test } from "node:test";
import { closingSigns, completion } from "../../src/input/closers.ts";
import { Document } from "../../src/input/document.ts";
import { draftOf } from "../support/drafts.mjs";

test("open brackets and backticks have closing signs, also inside each other", () => {
  for (const [text, signs] of [
    ["A ([{x", "}])"],
    ["A (x", ")"],
    ["A (x)", ""],
    ["A `x", "`"],
    ["- (x", ")"],
    ["$f(x", ")"],
    ["$(x", ")"],
    ["函数$f(x", ")"],
    ["$\\frac{a", "}"],
    // A sign inside a word, a command, code or math of another kind is no bracket to close.
    ["call(x", ""],
    ["$x$ call(x", ""],
    ["(0,1]", ""],
    ["echo $HOME", ""],
    ["literal \\(", ""],
    ["`a (b", "`"],
    ["```\nf (x", ""],
    ["    f (x", ""],
    ["<pre>\n (x", ""],
    ["/command (", ""],
    ["!echo (", ""],
  ]) {
    const lines = text.split("\n");
    assert.equal(closingSigns(new Document(lines), lines.length - 1), signs, text);
  }
});

test("Tab completes a LaTeX command that can be only one, anywhere in a formula", () => {
  for (const [before, after] of [
    ["$\\fra‸", "$\\frac{‸}{}"],
    ["$\\sq‸", "$\\sqrt{‸}"],
    ["$\\frac‸", "$\\frac{‸}{}"],
    ["$\\alp‸", "$\\alpha‸"],
    ["$\\Gam‸ + 1$ and more", "$\\Gamma‸ + 1$ and more"],
    ["$$\n\\sq‸\n$$", "$$\n\\sqrt{‸}\n$$"],
    ["\\(\\fra‸", "\\(\\frac{‸}{}"],
    ["\\[\n\\the‸", "\\[\n\\theta‸"],
    ["- a $\\bet‸", "- a $\\beta‸"],
    ["$a$ and $\\bet‸", "$a$ and $\\beta‸"],
    // A formula is one wherever the draft shows one, whatever stands before it.
    ["- 中文$\\alp‸$ + end", "- 中文$\\alpha‸$ + end"],
    ["公式：$\\alp‸", "公式：$\\alpha‸"],
    // Ambiguous, unknown or complete, outside a formula, or with arguments already.
    ["$\\p‸", undefined],
    ["$\\om‸", undefined],
    ["$\\unknown‸", undefined],
    ["$\\alpha‸", undefined],
    ["$\\‸", undefined],
    ["$\\frac‸{}", undefined],
    ["$\\sq‸[2]", undefined],
    ["$x \\\\fra‸", undefined],
    ["\\fra‸", undefined],
    ["$a$ \\fra‸", undefined],
    ["`$\\fra‸", undefined],
    ["`$\\fra‸`", undefined],
    ["```math\n\\fra‸", undefined],
    ["plain‸", undefined],
  ]) {
    const draft = draftOf(before);
    const found = completion(new Document(draft.lines), draft);
    // The cursor goes into the first of the braces.
    const written = found && before.replace("‸", `${found.rest}${found.braces.replace("{", "{‸") || "‸"}`);
    assert.equal(written, after, before);
  }
});
