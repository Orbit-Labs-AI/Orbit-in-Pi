import assert from "node:assert/strict";
import { test } from "node:test";
import { MarkdownAssist } from "../../src/input/editor-assist.ts";

function apply(source, edit) {
  assert.deepEqual(Object.keys(edit).sort(), ["cursor", "end", "insert", "start"]);
  for (const name of ["start", "end", "cursor"]) assert.ok(Number.isInteger(edit[name]), name);
  assert.ok(edit.start >= 0 && edit.start <= edit.end && edit.end <= source.length);
  const result = source.slice(0, edit.start) + edit.insert + source.slice(edit.end);
  assert.ok(edit.cursor >= 0 && edit.cursor <= result.length);
  assert.ok(result.length <= 16_384);
  assert.ok(result.isWellFormed());
  return result;
}

function editor(source = "") {
  const assist = new MarkdownAssist();
  return {
    source,
    cursor: source.length,
    key(key) {
      const plan = assist.plan(this.source, this.cursor, key, 200);
      if (plan) {
        this.source = apply(this.source, plan);
        this.cursor = plan.cursor;
      } else if (key === "backspace") {
        const len = Array.from(this.source.slice(0, this.cursor)).at(-1)?.length ?? 0;
        this.source = this.source.slice(0, this.cursor - len) + this.source.slice(this.cursor);
        this.cursor -= len;
      } else if (key === "newline" || [...key].length === 1) {
        const next = key === "newline" ? "\n" : key;
        this.source = this.source.slice(0, this.cursor) + next + this.source.slice(this.cursor);
        this.cursor += next.length;
      }
      return plan;
    },
    type(text) {
      for (const key of text) this.key(key === "\n" ? "newline" : key);
      return this;
    },
    hint() {
      return assist.hint(this.source)?.text;
    },
  };
}
function expectNewline(source, expected) {
  const f = editor(source);
  f.key("newline");
  assert.equal(f.source, source + "\n");
  assert.equal(f.source + f.hint(), expected);
}
test("continues unordered/ordered lists, exact marker spacing, padding and nested indentation", () => {
  for (const [source, expected] of [
    ["- first", "- first\n- "],
    ["+ first", "+ first\n+ "],
    ["* first", "* first\n* "],
    ["8. item", "8. item\n9. "],
    ["9) item", "9) item\n10) "],
    ["009. item", "009. item\n010. "],
    ["- parent\n  - child", "- parent\n  - child\n  - "],
    ["    + child", "    + child\n    + "],
    ["\t2)\tchild", "\t2)\tchild\n\t3)\t"],
    ["3.   item", "3.   item\n4.   "],
    ["0. first", "0. first\n1. "],
  ])
    expectNewline(source, expected);
});

test("task continuation resets checked boxes while preserving container, marker and whitespace", () => {
  for (const [source, expected] of [
    ["- [x] done", "- [x] done\n- [ ] "],
    ["+ [X] done", "+ [X] done\n+ [ ] "],
    ["* [ ] pending", "* [ ] pending\n* [ ] "],
    ["9. [x]\tdone", "9. [x]\tdone\n10. [ ]\t"],
    ["  > >   - [x] done", "  > >   - [x] done\n  > >   - [ ] "],
  ])
    expectNewline(source, expected);
});

test("continues blockquotes, and mixed nesting", () => {
  expectNewline("> text", "> text\n> ");
  expectNewline(">>text", ">>text\n>>");
  expectNewline("  > >  text", "  > >  text\n  > >  ");
  expectNewline("> - outer\n>   2. inner", "> - outer\n>   2. inner\n>   3. ");
});

test("an added marker or quote sign goes when nothing follows it or the line is begun by hand", () => {
  for (const [typed, expected] of [
    ["- a\n", "- a\n"],
    ["- a\n\nNext", "- a\n\nNext"],
    ["> > a\n\nNext", "> > a\n\nNext"],
    ["1. a\n2. b\n", "1. a\n2. b\n"],
    ["- a\n- b", "- a\n- b"],
    ["- a\n  - b\n- c", "- a\n  - b\n- c"],
    ["- [x] a\n- [ ] b", "- [x] a\n- [ ] b"],
    ["> a\n> b", "> a\n> b"],
    ["> - a\n> - b", "> - a\n> - b"],
    ["- a\n# Title", "- a\n# Title"],
    ["- a\n---", "- a\n---"],
    ["- a\n```js", "- a\n```js"],
    // Text goes on from the marker, which stays.
    ["- a\nb", "- a\n- b"],
    ["- a\n--flag", "- a\n- --flag"],
    ["1. a\n2 apples", "1. a\n2. 2 apples"],
    ["> a\nb", "> a\n> b"],
  ])
    assert.equal(editor().type(typed).source, expected, JSON.stringify(typed));
  const f = editor().type("- a\n");
  assert.equal(f.source, "- a\n");
  assert.equal(f.hint(), "- ");
  f.key("backspace");
  assert.equal(f.source, "- a\n", "one Backspace takes the marker back");
  for (const source of ["- ", "9. ", "- [x] ", "> ", "> - "]) {
    assert.equal(
      new MarkdownAssist().plan(source, source.length, "newline"),
      undefined,
      "a marker the user typed is theirs",
    );
  }
});

test("ordered increments never round or overflow, and non-list prose remains native", () => {
  expectNewline("9007199254740990. safe", "9007199254740990. safe\n9007199254740991. ");
  for (const source of [
    "9007199254740991. full",
    "9007199254740992. rounded",
    "9".repeat(100) + ". huge",
    "00000000000000000. padded",
    "3.14",
    "1.no space",
    "-no space",
    String.raw`\- escaped`,
    "plain prose",
    "---",
    "* * *",
    "- - -",
    "___",
    "-\n",
  ])
    assert.equal(new MarkdownAssist().plan(source, source.length, "newline"), undefined, source);
  assert.equal(new MarkdownAssist().plan("- item", 1, "newline"), undefined, "cursor inside prefix");
  assert.equal(new MarkdownAssist().plan("\n- item", 0, "newline"), undefined, "UTF-16 offset zero");
});

test("code fences, inline code, indented code and raw code tags exclude all new assistance", () => {
  for (const source of [
    "```js\n- literal",
    "~~~~\n- literal",
    "````\n```\n- literal",
    "> ```js\n> - literal",
    "- ```js\n  - literal",
    "```math\n- literal",
    "`- literal",
    "``before `\n- literal",
    "    literal ",
    "\tliteral ",
    "<pre>\n- literal",
    "<code>literal ",
    "<script>\n- literal",
  ]) {
    for (const key of ["newline", "(", "[", "{", "*", "_", "$", "`", "tab"]) {
      assert.equal(new MarkdownAssist().plan(source, source.length, key), undefined, `${source}: ${key}`);
    }
  }
  expectNewline("```\n- code\n```\n- prose", "```\n- code\n```\n- prose\n- ");
  expectNewline("~~~\n- code\n~~~\n> prose", "~~~\n- code\n~~~\n> prose\n> ");
  expectNewline("- `closed code`", "- `closed code`\n- ");
  expectNewline("<pre>\n- literal\n</pre>\n- prose", "<pre>\n- literal\n</pre>\n- prose\n- ");
});

test("markers inside display math never continue; an open dollar ends with its line", () => {
  for (const source of ["$$\n- x", "\\[\n> x", "$$\n  1. x", "- $$\n  - x"]) {
    assert.equal(new MarkdownAssist().plan(source, source.length, "newline"), undefined, source);
  }
  expectNewline("- $x$", "- $x$\n- ");
  expectNewline("- \\(x\\)", "- \\(x\\)\n- ");
  expectNewline("$$\nx\n$$\n- prose", "$$\nx\n$$\n- prose\n- ");
  expectNewline("- echo $HOME", "- echo $HOME\n- ");
  expectNewline("use $PATH, kill $$\n- item", "use $PATH, kill $$\n- item\n- ");
});

test("brackets and backticks are drawn without entering the text, even when nested", () => {
  for (const [input, hint] of [
    ["A ([{x", "}])"],
    ["A (x", ")"],
    ["(0,1]", undefined],
    ["call(x", undefined],
    ["echo $HOME", undefined],
    ["A \u0060x", "\u0060"],
    ["literal \\(", undefined],
    ["/command (", undefined],
    ["!echo (", undefined],
  ]) {
    const view = editor().type(input);
    assert.equal(view.source, input);
    assert.equal(view.hint(), hint, input);
  }
});
test("only a key that crosses a visible suggestion accepts it", () => {
  const f = editor().type("([x");
  f.key("right");
  assert.equal(f.source, "([x]");
  f.key("end");
  assert.equal(f.source, "([x])");
  assert.equal(editor().type("(abc)").source, "(abc)");
});
test("Tab completes only unambiguous local LaTeX prefixes inside recognized math", () => {
  for (const [source, expected, cursor] of [
    ["$\\fra", "$\\frac{}{}", 7],
    ["$\\sq", "$\\sqrt{}", 7],
    ["$\\frac", "$\\frac{}{}", 7],
    ["$\\alp", "$\\alpha", 7],
    ["$\\bet", "$\\beta", 6],
    ["$\\Gam", "$\\Gamma", 7],
    ["$$\n\\sq", "$$\n\\sqrt{}", 9],
    ["\\(\\fra", "\\(\\frac{}{}", 8],
    ["\\[\n\\the", "\\[\n\\theta", 9],
  ]) {
    const edit = new MarkdownAssist().plan(source, source.length, "tab");
    assert.ok(edit, source);
    assert.equal(apply(source, edit), expected);
    assert.equal(edit.cursor, cursor);
  }
  const f = editor().type("$\\fra");
  assert.equal(f.key("tab").insert, "\\frac{}{}");
  assert.equal(f.type("x").source, "$\\frac{x}{}", "braces asked for stay");
  const both = editor().type("$\\fra");
  both.key("tab");
  assert.equal(both.type("x}{y}$").source, "$\\frac{x}{y}$", "both arguments are typed over");
  const empty = editor("$\\sq");
  empty.key("tab");
  assert.ok(empty.key("backspace"), "an empty argument goes at once");
  assert.equal(empty.source, "$\\sqrt");
});

test("Tab leaves normal indentation, ambiguous/unknown commands, literals and existing arguments native", () => {
  for (const [source, cursor] of [
    ["", 0],
    ["plain", 5],
    ["\\fra", 4],
    ["$\\p", 3],
    ["$\\om", 4],
    ["$\\unknown", 9],
    ["$\\alpha", 7],
    ["$\\", 2],
    ["$\\".concat("a".repeat(33)), 35],
    ["`$\\fra", 6],
    ["```math\n\\fra", 12],
    ["$50 \\fra", 8],
    [String.raw`$x \\fra`, 8],
    ["$\\fraction", 5],
    ["$\\frac{}", 6],
    ["$\\sq[2]", 4],
  ])
    assert.equal(new MarkdownAssist().plan(source, cursor, "tab"), undefined, source);
});

test("whatever the keys, what is sent is what was typed", () => {
  // Without list markers and quote signs, whose continuation is text the user goes on from.
  const keys = [..."()[]{}`$_\\ a,:", "😀", "中", "newline", "backspace"];
  let seed = 1;
  for (let draft = 0; draft < 500; draft++) {
    const f = editor(),
      typed = [];
    for (let i = 0; i < 40; i++) {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      const key = keys[(seed >>> 8) % keys.length];
      f.key(key);
      if (key === "backspace") typed.pop();
      else typed.push(key === "newline" ? "\n" : key);
      assert.equal(f.source, typed.join(""));
    }
    assert.equal(f.source, typed.join(""));
  }
});
