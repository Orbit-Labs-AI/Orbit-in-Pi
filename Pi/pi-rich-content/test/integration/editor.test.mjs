import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { sentPrompts } from "../../src/attachments/sent.ts";
import { installRichInput } from "../../src/input/editor.ts";
import { attach } from "../support/attachments.mjs";
import { editorTheme, fixture, KeybindingsManager, methods, Terminal, text } from "../support/field.mjs";
import { plainTheme, sdk, styledTheme, tui } from "../support/host.mjs";
import { noisePng } from "../support/visual-fixtures.mjs";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const placeholder = "\u{10eeee}";
const uploads = (terminal) => terminal.writes.join("").match(/\x1b_Ga=T,/g)?.length ?? 0;

test("marks show only while the cursor is on what they belong to, and no line moves for them", (t) => {
  const f = fixture(t);
  for (const [source, cursor, rendered, open] of [
    ["a **bold** word", [0, 5], ["a bold word"], ["a **bold** word"]],
    ["a **bold** and _more_", [0, 17], ["a bold and more"], ["a bold and _more_"]],
    ["see [docs](http://a.b) now", [0, 6], ["see docs now"], ["see [docs](http://a.b) now"]],
    ["`code` and \\*", [0, 11], ["code and *"], ["code and \\*"]],
    ["a $x_i$ b", [0, 3], ["a xᵢ b"], ["a $x_i$ b"]],
    ["## Title", [0, 5], ["Title"], ["## Title"]],
    ["## A **b** c", [0, 7], ["A b c"], ["A **b** c"]],
    ["### Sub", [0, 4], ["▌ Sub"], ["### Sub"]],
    ["Title\n---", [0, 2], ["Title", "─".repeat(79)], ["Title", "---"]],
    ["- one\n- two", [1, 4], ["• one", "• two"], ["• one", "• two"]],
    ["- one\n- two", [1, 0], ["• one", "• two"], ["• one", "- two"]],
    ["- a\n  - [x] b", [1, 4], ["• a", "  ☑ b"], ["• a", "  - [x] b"]],
    ["1. [ ] c", [0, 7], ["1. ☐ c"], ["1. ☐ c"]],
    ["> said **so**", [0, 9], ["│ said so"], ["│ said **so**"]],
    ["> said", [0, 0], ["│ said"], ["> said"]],
    ["---", [0, 1], ["─".repeat(79)], ["---"]],
    [
      "| A | B |\n|---|--:|\n| x | **yy** |",
      [2, 9],
      ["│ A │      B │", "├───┼────────┤", "│ x │     yy │"],
      ["│ A │      B │", "├───┼────────┤", "│ x │ **yy** │"],
    ],
    [
      "| A | B |\n|---|--:|\n| x | yy |",
      [1, 2],
      ["│ A │  B │", "├───┼────┤", "│ x │ yy │"],
      ["│ A │  B │", "|---|--:|", "│ x │ yy │"],
    ],
  ]) {
    f.editor.setText(`${source}\n\nEnd`);
    assert.deepEqual(f.shown(), [...rendered, "", "End"], source);
    f.place(...cursor);
    assert.deepEqual(f.shown(), [...open, "", "End"], `${source} at ${cursor}`);
    assert.equal(f.editor.getText(), `${source}\n\nEnd`, "nothing of this is in the text");
  }
});

test("code and formulas show their source in the rows they have", (t) => {
  const f = fixture(t);
  f.editor.setText("```js\nconst x = 1;\n```\n$$\n\\frac{a}{b}\n$$\nEnd");
  const [top, code, bottom, ...formula] = f.shown();
  assert.match(top, /^── js ─+$/);
  assert.equal(code, "const x = 1;");
  assert.match(bottom, /^─+$/);
  assert.deepEqual(
    formula.map((row) => row.trim()),
    ["a", "───", "b", "End"],
  );
  f.place(1, 3);
  assert.deepEqual(f.shown().slice(0, 3), ["```js", "const x = 1;", "```"]);
  f.place(4, 2);
  assert.deepEqual(f.shown().slice(3), ["$$", "\\frac{a}{b}", "$$", "End"]);
});

test("code, rules, tables and formulas show inside items and quotes as well", (t) => {
  const f = fixture(t);
  for (const [source, rendered] of [
    ["- run\n  ```sh\n  ls -l\n  ```", ["• run", `  ── sh ${"─".repeat(31)}`, "  ls -l", `  ${"─".repeat(37)}`]],
    ["> ```js\n> a;\n> ```", [`│ ── js ${"─".repeat(31)}`, "│ a;", `│ ${"─".repeat(37)}`]],
    ["```js  the words behind it \na;\n```", [`── js  the words behind it ${"─".repeat(12)}`, "a;", "─".repeat(39)]],
    ["1. a\n   ---", ["1. a", `   ${"─".repeat(36)}`]],
    ["> | a | b |\n> |---|---|\n> | 1 | 2 |", ["│ │ a │ b │", "│ ├───┼───┤", "│ │ 1 │ 2 │"]],
    ["> $$x^2$$", ["│                  x²"]],
  ]) {
    f.editor.setText(`${source}\n\nEnd`);
    assert.deepEqual(f.shown(40), [...rendered, "", "End"], source);
    f.place(1, 3);
    assert.equal(f.shown(40).length, rendered.length + 2, source);
  }
});

test("a row whose marks are too long goes on beyond its edge, around the cursor", (t) => {
  const f = fixture(t);
  const address = `https://example.com/${"path/".repeat(20)}end`;
  f.editor.setText(`Read [the guide](${address}) before you go on with the work that is left\nEnd`);
  const rows = f.shown(40);
  assert.deepEqual(rows, ["Read the guide before you go on with", "the work that is left", "End"]);
  f.place(0, 8);
  assert.deepEqual(f.shown(40), ["Read [the guide](https://example.com/p…", ...rows.slice(1)]);
  f.place(0, 17 + address.length);
  const [first, ...others] = f.shown(40);
  assert.match(first, /^….*path\/end\) bef.*…$/, "the end of the address, and more on both sides");
  assert.deepEqual(others, rows.slice(1));
});

test("later rows of a list item or quote begin under its text", (t) => {
  const f = fixture(t);
  f.editor.setText("- one two three four\n10. one two three four\n> - one two three four\nEnd");
  assert.deepEqual(f.shown(15), [
    "• one two",
    "  three four",
    "10. one two",
    "    three four",
    "│ • one two",
    "│   three four",
    "End",
  ]);
});

test("Enter, Tab, Shift+Tab and Backspace work on the list in the middle of a text", (t) => {
  const f = fixture(t);
  f.editor.setText("Do this:\n1. first thing\n2. second\n\nThanks");
  f.place(1, 8);
  f.press("Newline");
  assert.equal(f.editor.getText(), "Do this:\n1. first\n2. thing\n3. second\n\nThanks");
  assert.deepEqual(f.editor.getCursor(), { line: 2, col: 3 });
  f.press("Tab");
  assert.equal(f.editor.getText(), "Do this:\n1. first\n   1. thing\n2. second\n\nThanks");
  f.press("Shift+Tab");
  assert.equal(f.editor.getText(), "Do this:\n1. first\n2. thing\n3. second\n\nThanks");
  f.press("Backspace");
  assert.equal(f.editor.getText(), "Do this:\n1. first\nthing\n2. second\n\nThanks");
  for (const before of ["2. thing\n3. second", "   1. thing\n2. second", "2. thing\n3. second"]) {
    f.press("Undo");
    assert.equal(f.editor.getText(), `Do this:\n1. first\n${before}\n\nThanks`, "each key is one step");
  }
  f.press("Undo");
  assert.equal(f.editor.getText(), "Do this:\n1. first thing\n2. second\n\nThanks");
  assert.deepEqual(f.editor.getCursor(), { line: 1, col: 8 });
});

test("a key that has nothing to do with the structure does what it does in Pi", async (t) => {
  const f = fixture(t);
  let cycled = 0;
  f.editor.onAction("app.thinking.cycle", () => cycled++);
  const asked = [];
  f.editor.setAutocompleteProvider({
    getSuggestions: async (lines, line, col) => void asked.push(lines[line].slice(0, col)),
    applyCompletion: () => assert.fail("nothing to apply"),
  });
  f.editor.setText("text");
  f.press("Shift+Tab");
  f.editor.setText("- a\n- top");
  f.press("Shift+Tab");
  assert.equal(cycled, 2, "outside a nested item Shift+Tab changes how long the model thinks");
  f.editor.setText("- a\n  - b");
  f.press("Shift+Tab");
  assert.equal(cycled, 2);
  assert.equal(f.editor.getText(), "- a\n- b");
  for (const draft of ["- see src/ma", "- only item", "see ma"]) {
    f.editor.setText(draft);
    f.press("Tab");
    await wait(5);
  }
  assert.deepEqual(asked, ["- see src/ma", "see ma"], "Tab completes a path, also in an item");
});

test("an added marker or quote sign goes when nothing follows it or the line is begun by hand", (t) => {
  const f = fixture(t);
  let sent;
  f.editor.onSubmit = (value) => (sent = value);
  for (const [typed, expected] of [
    ["- a\n\nNext", "- a\n\nNext"],
    ["> > a\n\nNext", "> > a\n\nNext"],
    ["- a\n- b", "- a\n- b"],
    ["1. a\n2. b\n3. c", "1. a\n2. b\n3. c"],
    ["- a\n  - b\n- c", "- a\n  - b\n- c"],
    ["- [x] a\n- [ ] b", "- [x] a\n- [ ] b"],
    ["> a\n> b", "> a\n> b"],
    ["> - a\n> - b", "> - a\n> - b"],
    ["> a\n>\n> b", "> a\n>\n> b"],
    ["- a\n  more\n  text", "- a\n  more\n  text"],
    ["- a\n# Title", "- a\n# Title"],
    ["- a\n---", "- a\n---"],
    ["- a\n```js", "- a\n```js"],
    // Code goes on where the line above began, and its fence closes it from there.
    ["```py\ndef f():\n    return 1\n```\n1. b", "```py\ndef f():\n    return 1\n```\n1. b"],
    ["- a\n  ```sh\nrun\n  more\n```\n- b", "- a\n  ```sh\n  run\n    more\n  ```\n- b"],
    // Text goes on from the marker, which stays.
    ["- a\nb", "- a\n- b"],
    ["- a\n--flag", "- a\n- --flag"],
    ["1. a\n2 apples", "1. a\n2. 2 apples"],
    ["> a\nb", "> a\n> b"],
  ]) {
    f.type(typed);
    assert.equal(f.editor.getText(), expected, JSON.stringify(typed));
    f.press("Enter");
    assert.equal(sent, expected);
  }
  // What is pasted may bring its own marker, or be the text of the item. A long one stands there as a label.
  const long = Array.from({ length: 11 }, (_, index) => `- item ${index}`).join("\n");
  for (const [pasted, expected, before] of [
    ["- b\n- c", "- a\n- b\n- c", "- a\n"],
    ["## Next", "- a\n## Next", "- a\n"],
    [long, `- a\n${long}`, "- a\n"],
    ["word", "- a\n- word", "- a\n- "],
    [long.replaceAll("- ", ""), `- a\n- ${long.replaceAll("- ", "")}`, "- a\n- "],
  ]) {
    f.editor.setText("- a");
    f.press("Newline", `\x1b[200~${pasted}\x1b[201~`);
    assert.equal(f.editor.getExpandedText(), expected);
    f.press("Undo");
    assert.equal(f.editor.getText(), before, "a paste is one step");
  }
  f.editor.setText("- a\n- cut");
  f.press("\x17", "Backspace", "Backspace", "Newline", "\x19");
  assert.equal(f.editor.getText(), "- a\n- cut", "what comes back from the kill ring is written behind it as well");
});

test("a file dropped behind an offered marker belongs to the item", async (t) => {
  const f = fixture(t);
  const { attachments } = attach(tempDir(t), f.editor);
  t.after(() => sentPrompts().clear());
  const report = join(tempDir(t), "report.pdf");
  writeFileSync(report, "%PDF-1.7");
  f.type("- read this:\n");
  f.press(`\x1b[200~${report}\x1b[201~`);
  assert.match(f.editor.getText(), /^- read this:\n- \[PDF #1\] ?$/);
  f.press("Undo");
  assert.equal(f.editor.getText(), "- read this:\n- ");
  await attachments.dispose();
});

test("the next marker is dim and no text until something stands behind it", (t) => {
  const f = fixture(t);
  const { editor } = f;
  const dim = () => /\x1b\[90m(.*?)\x1b\[39m\x1b_pi:c/.exec(editor.render(80).join("\n"))?.[1];
  for (const [draft, marker, row] of [
    ["- a", "- ", "• "],
    ["- [x] a", "- [ ] ", "☐ "],
    ["> - a", "> - ", "│ • "],
    ["- a\n  - b", "  - ", "  ◦ "],
    ["9. a", "10. ", "10. "],
  ]) {
    editor.setText(draft);
    f.press("Newline");
    assert.equal(editor.getText(), `${draft}\n`);
    assert.equal(dim(), row);
    f.rendered = false;
    assert.equal(dim(), marker, "as it would be written");
    f.rendered = true;
    f.type("x");
    assert.equal(editor.getText(), `${draft}\n${marker}x`);
    assert.equal(dim(), undefined);
  }
  // In the middle of a list the others count on from it, unless a line of another kind is typed there.
  editor.setText("1. a\n2. b");
  f.place(0, 4);
  f.press("Newline");
  assert.equal(editor.getText(), "1. a\n\n2. b");
  f.type("#");
  assert.equal(editor.getText(), "1. a\n2. #\n3. b");
  f.type(" T");
  assert.equal(editor.getText(), "1. a\n# T\n2. b");
  editor.setText("- a\n  - b\n    - c");
  f.press("Newline");
  assert.equal(f.shown(6).at(-1), "   ▪", "a narrow field shows its end");
  f.shown();
  f.press("Up");
  assert.deepEqual(editor.getCursor(), { line: 2, col: 6 }, "Up keeps the column behind it");
  f.press("Down");
  for (const typed of ["", "([{"]) {
    f.type(typed);
    for (const padding of [0, 1])
      for (let width = 1; width < 14; width++) {
        editor.setPaddingX(padding);
        const rows = editor.render(width);
        assert.ok(
          rows.every((row) => tui.visibleWidth(row) <= width),
          `${typed} at width ${width}`,
        );
        assert.equal(rows.join("").split(tui.CURSOR_MARKER).length, 2);
      }
  }
});

test("an offered marker belongs to its place: it waits there, moves by levels and ends with any other edit", (t) => {
  const f = fixture(t);
  const { editor } = f;
  const start = () => {
    editor.setText("1. a\n   - b");
    f.press("Newline");
  };
  start();
  f.press("Up", "Down");
  f.type("x");
  assert.equal(editor.getText(), "1. a\n   - b\n   - x", "the cursor went away and came back");
  start();
  f.press("Shift+Tab");
  assert.equal(editor.getText(), "1. a\n   - b\n");
  f.type("x");
  assert.equal(editor.getText(), "1. a\n   - b\n2. x");
  start();
  f.press("Newline", "Newline");
  f.type("x");
  assert.equal(editor.getText(), "1. a\n   - b\n\nx", "out of both lists");
  for (const [count, expected] of [
    [1, "- a\n  - b\n    more\n    x"],
    [2, "- a\n  - b\n    more\n\n  x"],
    [3, "- a\n  - b\n    more\n\nx"],
    [4, "- a\n  - b\n    more\n\n\nx"],
  ]) {
    editor.setText("- a\n  - b\n    more");
    f.press(...Array(count).fill("Newline"));
    f.type("x");
    assert.equal(editor.getText(), expected, `${count} new lines in the text of an item`);
  }
  start();
  f.press("Backspace", "Backspace");
  assert.equal(editor.getText(), "1. a\n   - b", "the marker goes, then the line");
  for (const [edit, line] of [
    ["!", "   - b!"],
    ["\x1b[200~ c\x1b[201~", "   - b c"],
    ["\x17", "   - "],
    ["Backspace", "   - "],
  ]) {
    start();
    f.press("Up", "End", edit, "Down");
    f.type("x");
    assert.equal(editor.getText(), `1. a\n${line}\nx`, `an edit elsewhere ends it: ${JSON.stringify(edit)}`);
  }
});

test("a marker that was not used is not sent, whichever key sends and wherever the cursor is", (t) => {
  const f = fixture(t);
  const sent = [];
  f.editor.onSubmit = (value) => sent.push(value);
  f.editor.onAction("app.message.followUp", () => sent.push(f.editor.getExpandedText().trim()));
  const ways = [
    ["Newline"],
    ["Newline", "Tab"],
    ["Newline", "Newline"],
    ["Newline", "Up"],
    ["Newline", "Left", "Right"],
  ];
  for (const keys of ways) {
    f.editor.setText("- a\n  - b");
    f.press(...keys, "Enter");
    f.editor.setText("- a\n  - b");
    f.press(...keys, "Alt+Enter");
  }
  assert.deepEqual(sent, Array(2 * ways.length).fill("- a\n  - b"));
  f.editor.setText("- a");
  f.press("Newline", "Left", "Right", "Backspace");
  assert.equal(f.editor.getText(), "- a\n", "one Backspace takes the marker back");
});

test("what is written behind a marker is sent, also a number or a sign that could begin another one", (t) => {
  const f = fixture(t);
  let sent;
  f.editor.onSubmit = (value) => (sent = value);
  for (const [draft, marker] of [
    ["- 苹果", "- "],
    ["1. 苹果", "2. "],
    ["> 苹果", "> "],
    ["- [ ] 苹果", "- [ ] "],
  ])
    for (const words of ["123", "7", "#", "-", "**", "`"])
      for (const keys of [[], ["Newline"], ["Up"], ["Newline", "Newline"], ["Left"], ["Undo", "7"]]) {
        f.type(`${draft}\n${words}`);
        f.press(...keys, "Enter");
        const expected = keys[0] === "Undo" ? "7" : words;
        assert.equal(sent, `${draft}\n${marker}${expected}`, JSON.stringify([draft, words, keys]));
      }
  f.type("- 苹果\n123");
  f.press("Tab");
  assert.equal(f.editor.getText(), "- 苹果\n  - 123");
});

test("nothing that was offered in one prompt acts on the next, whatever that says", (t) => {
  const f = fixture(t);
  const { editor } = f;
  let sent;
  editor.onSubmit = (value) => (sent = value);
  const paste = (value) => f.press(`\x1b[200~${value}\x1b[201~`);
  f.type("$\\fra");
  f.press("Tab", "Enter");
  assert.equal(sent, "$\\frac{}{}");
  paste("function() {}{}");
  f.press("Left", "Left", "Left", "Backspace");
  assert.equal(editor.getText(), "function() }{}", "the braces of a completed command go together, others one by one");
  editor.setText("");
  // The same words, but pasted, put there by a program or recalled.
  const ways = [paste, (value) => editor.setText(value), (value) => (editor.addToHistory(value), f.press("Up", "End"))];
  for (const again of ways) {
    editor.setText("");
    f.type("说明 (");
    assert.deepEqual(f.shown(), ["说明 ( )"]);
    f.press("Enter");
    again("说明 (");
    f.press("End", "Right", "Enter");
    assert.equal(sent, "说明 (");
    f.type("- a\n");
    f.press("Enter");
    again("- a\n- ");
    f.press("Enter");
    assert.equal(sent, "- a\n-", "a marker somebody wrote is text");
  }
});

test("closing signs are taken over only where they show, and only by a key that asks for them", (t) => {
  const f = fixture(t);
  const { editor } = f;
  const keys = ["Down", "Right", "End", "\x1b[1;3C"];
  const draft = `${"x".repeat(17)} (`;
  for (const key of keys) {
    editor.setText("");
    f.type(draft);
    assert.deepEqual(f.shown(20), [draft], "no room behind the cursor");
    f.press(key);
    assert.equal(editor.getText(), draft, JSON.stringify(key));
    assert.deepEqual(f.shown(40), [`${draft} )`], "in a wider field it shows");
    f.press(key);
    assert.equal(editor.getText(), key === "Down" ? draft : `${draft})`, JSON.stringify(key));
  }
  editor.setText("");
  f.type("(ab");
  f.press("Backspace");
  assert.deepEqual(f.shown(), ["(a )"], "it goes on while one corrects the words");
  // The last sign ends at the edge, whatever the rows before it hold.
  for (const width of [9, 10, 11, 12]) {
    editor.setText("");
    f.type("one two ([");
    const shows = f.shown(width).join("").endsWith("])");
    f.press("End");
    assert.equal(editor.getText(), shows ? "one two ([])" : "one two ([", `at width ${width}`);
  }
});

test("source mode lasts until it is left, and the keys know the structure there too", (t) => {
  const f = fixture(t);
  f.editor.setText("## Title\n- **a**");
  assert.deepEqual(f.shown(), ["Title", "• **a**"]);
  assert.match(f.border(), /─ ⌃⇧S for source ──$/);
  f.rendered = false;
  for (const keys of [[], ["Up"], ["End", "Left"], ["Down", "End"]]) {
    f.press(...keys);
    assert.deepEqual(f.shown(), ["## Title", "- **a**"], keys.join(" "));
  }
  assert.match(f.border(), /─ source · ⌃⇧S to render ──$/);
  f.press("Newline");
  f.type("b");
  assert.equal(f.editor.getText(), "## Title\n- **a**\n- b");
  f.rendered = true;
  assert.deepEqual(f.shown(), ["Title", "• a", "• b"]);
  f.editor.setText("only words");
  assert.match(f.border(), /^─+$/, "nothing to switch");
  f.editor.setText("## A\n".repeat(60));
  f.place(0, 0);
  assert.match(f.border(), /↓ \d+ more .*⌃⇧S for source/);
});

test("Up and Down keep to the column one sees, and pass what holds no text", async (t) => {
  const f = fixture(t);
  f.editor.setText("0123456789\n**bold** 789\nab\n[link](http://example.com) 6789");
  f.place(0, 6);
  f.shown();
  f.press("Down");
  assert.deepEqual(f.editor.getCursor(), { line: 1, col: 10 }, "the 7 behind the word, whose marks did not show");
  f.shown();
  f.press("Down");
  assert.deepEqual(f.editor.getCursor(), { line: 2, col: 2 });
  f.shown();
  f.press("Down");
  assert.deepEqual(f.editor.getCursor(), { line: 3, col: 28 }, "back at the column before the short line");
  f.shown();
  f.press("Up", "Up", "Up");
  assert.deepEqual(f.editor.getCursor(), { line: 0, col: 6 });
});

test("a click and the arrows reach the line of a formula's source that a row stands for", (t) => {
  const f = fixture(t);
  f.editor.setText("Before\n$$\n\\frac{a}{b}\n$$\nAfter");
  const click = (y) => f.editor.handleMouse({ type: "click", button: "left", x: 35, y, width: 80, height: 7 });
  f.shown();
  click(3);
  assert.deepEqual(f.editor.getCursor(), { line: 2, col: 0 });
  assert.equal(f.shown()[2], "\\frac{a}{b}");
  f.place(4, 0);
  for (const line of [3, 2, 1, 0]) {
    f.shown();
    f.press("Up");
    assert.equal(f.editor.getCursor().line, line);
  }
  // Once the source shows, a place in it is what one sees there.
  f.editor.setText("Before\n$$\nabcdef\nghi123\n$$\nAfter");
  f.place(2, 4);
  assert.equal(f.shown()[2], "abcdef");
  f.press("Down");
  assert.deepEqual(f.editor.getCursor(), { line: 3, col: 4 });
  f.editor.handleMouse({ type: "click", button: "left", x: 2, y: 3, width: 80, height: 8 });
  assert.deepEqual(f.editor.getCursor(), { line: 2, col: 2 });
});

test("the cursor stands on the separator of a table that was clicked, however wide the cell before it is", (t) => {
  const f = fixture(t);
  f.editor.setText("| very long name | b |\n|---|--:|\n| x | y |\n\nEnd");
  const row = f.shown(50)[2];
  assert.equal(row, "│ x              │ y │");
  const click = (x) => f.editor.handleMouse({ type: "click", button: "left", x, y: 3, width: 50, height: 7 });
  const column = () => tui.visibleWidth(f.editor.render(50)[3].split(tui.CURSOR_MARKER)[0]);
  const bar = row.indexOf("│", 1);
  click(bar);
  assert.equal(column(), bar);
  f.press("\x1b[3~");
  assert.equal(f.editor.getText().split("\n")[2], "| x  y |", "and that is what Delete takes");
  f.press("Undo");
  click(bar - 5);
  f.type("z");
  assert.equal(f.editor.getText().split("\n")[2], "| x z| y |", "beside the words of a cell one writes behind them");
});

test("a page up at the top and a page down at the end stay where they are", (t) => {
  const f = fixture(t);
  f.editor.setText("- a\n- b\n\n$$\nx\n$$");
  f.place(0, 2);
  f.press("\x1b[5~");
  assert.deepEqual(f.editor.getCursor(), { line: 0, col: 2 });
  f.press("\x1b[6~");
  assert.equal(f.editor.getCursor().line, 5);
  f.press("\x1b[6~");
  assert.equal(f.editor.getCursor().line, 5);
});

test("reference links and image definitions remain source-backed and resolve across block boundaries", (t) => {
  const { editor } = fixture(t);
  const source = "[Guide][ref]\n\n![one][pic]\n\n[ref]: https://example.invalid/guide\n[pic]: ./my-picture.png";
  editor.setText(source);
  const rendered = text(editor.render(80));
  assert.doesNotMatch(rendered, /\[Guide\]\[ref\]|!\[one\]\[pic\]/);
  assert.match(rendered, /Guide/);
  assert.equal(rendered.match(/Image · my-picture.png/g)?.length, 1, "one compact label, not a duplicated caption");
  assert.equal(editor.getText(), source);
  assert.match(rendered, /\[pic\]: \.\/my-picture.png/, "definition lines themselves remain editable source");
});

test("multiple in-field formula blocks retain independent pixels while dock/transcript layouts remain valid", (t) => {
  const f = fixture(t, { kitty: true });
  const answer = new tui.Markdown("Answer $z_i$", 0, 0, plainTheme);
  answer.render(80);
  const baseline = f.adapter.mathStatus();
  f.editor.setText("$x_i$\n\n$$\\frac{a}{b}$$\n\nTail");
  let rows = f.editor.render(80);
  assert.ok(rows.join("").split(placeholder).length > 2);
  assert.deepEqual(f.adapter.mathStatus(), baseline);
  f.dock = true;
  f.preview.render(80);
  assert.equal(f.editor.render(80).join(""), rows.join(""), "dock rendering cannot invalidate input placements");
  f.rich.invalidate();
  rows = f.editor.render(80);
  assert.ok(rows.join("").includes(placeholder));
  f.editor.handleInput("!");
  f.editor.render(80);
  assert.deepEqual(f.adapter.mathStatus(), baseline);
  assert.ok(answer.render(80).join("").includes(placeholder));
});

test("input math admission is bounded across all blocks, independently of the optional dock", async (t) => {
  const f = fixture(t, { kitty: true });
  f.editor.setText(Array.from({ length: 40 }, (_, index) => `$x_{${index}}$`).join("\n\n") + "\n\nTail");
  f.editor.render(80);
  await Promise.resolve();
  assert.equal(uploads(f.terminal), 32, "one document-wide input allowance, not one per block");
  f.dock = true;
  f.preview.render(80);
  await Promise.resolve();
  assert.equal(uploads(f.terminal), 64, "the dock has its own admissions and placements");
  assert.equal(f.adapter.mathStatus().images, 0, "transcript budget is untouched");
});

test("plain text keeps exact native click coordinates and Unicode source navigation", (t) => {
  const { editor } = fixture(t);
  editor.setText("Plain 界😀 words");
  editor.render(80);
  editor.handleMouse({ type: "click", button: "left", x: 8, y: 1, width: 80, height: 3 });
  assert.equal(editor.getCursor().col, 7, "click chooses the emoji grapheme, not a surrogate interior");
  editor.handleInput("\x1b[C");
  assert.equal(editor.getCursor().col, 9);
  assert.equal(editor.getText(), "Plain 界😀 words");
});

test("a closing bracket shows, but is no text until it is accepted", (t) => {
  const f = fixture(t);
  const changed = [];
  f.editor.onChange = (value) => changed.push(value);
  f.type("ask (abc");
  assert.deepEqual(f.shown(), ["ask (abc )"]);
  const [, under, beside] = /\x1b_pi:fc\x07(.*?)\x1b_pi:\/fc\x07(.*?) *$/.exec(f.editor.render(80)[1]);
  assert.deepEqual(
    [under, beside],
    [" ", "\x1b[90m)\x1b[39m"],
    "the cursor covers nothing, and what is beside it is dim",
  );
  assert.equal(f.editor.getText(), "ask (abc");
  assert.equal(f.editor.getExpandedText(), "ask (abc");
  assert.ok(changed.every((value) => !value.includes(")")));
  f.type(")");
  assert.equal(f.editor.getText(), "ask (abc)");
  f.editor.setText("");
  f.type("([x");
  f.press("Right");
  assert.equal(f.editor.getText(), "([x]");
  assert.deepEqual(f.shown(), ["([x] )"]);
  f.press("End");
  assert.equal(f.editor.getText(), "([x])");
});

test("input formulas keep their pixels across a sequence of resizes without another key", (t) => {
  const { editor } = fixture(t, { kitty: true });
  const source = Array.from({ length: 20 }, (_, i) => "$a_{" + i + "}$").join(" ");
  editor.setText(`${source} end`);
  for (const width of [100, 120, 150, 135, 160]) {
    const rows = editor.render(width);
    assert.equal(rows.join("").match(/\u{10eeee}\p{M}*(?:\u{10eeee}\p{M}*)*/gu)?.length, 20, "width " + width);
    assert.equal(editor.getText(), `${source} end`);
  }
});

/** Ordinary prompts of every kind that a pairing assistant is tempted to change. */
const PROMPTS = [
  // Shell
  "echo $HOME please",
  "why is $PATH empty",
  "set $env:FOO and $1",
  "use $(date) here",
  "echo ${HOME}/bin",
  "kill -9 $$ now",
  "find all *.ts files",
  "rename *_test.go to *_spec.go",
  "cd ~/foo && ls *.md",
  "glob: src/**/*.ts",
  'if [[ -f "$x" ]]; then echo "a (b"; fi',
  "awk '{print $1}' file | sort -u",
  "find . \\( -name a -o -name b \\) -exec rm {} \\;",
  "sed 's/\\(a\\)/\\1/' f",
  "case $x in a) echo 1;; esac",
  'for f in *; do echo "$f"; done',
  "arr=(1 2 3); echo ${arr[0]} $((1+2))",
  "run `date` and ``a`b``",
  "cat <<EOF > out.txt\n$USER (me)\nEOF",
  "- run echo $HOME\n- kill $$\n- done",
  // Code
  "def f(*args, **kwargs):\n    return {k: v for k, v in x.items()}",
  "2 ** 3 and 2*3*4",
  "*ptr = &x; **pp",
  "the _private field",
  "__init__ and __main__",
  "snake_case_name _x_ y_",
  "a * b and c*d",
  "if (a) { b(c[0]) } else { d }",
  '{"a": [1, 2], "b": {"c": null}}',
  '{\n  "a": [1, 2],\n  "b": {"c": 1}\n}',
  "const f = (a, b) => ({ [a]: b });",
  'jQuery: $("#id").on("click", () => {})',
  "PHP: $user->name . $arr['k']",
  "Rust: fn f<'a>(x: &'a [u8]) -> Option<(u8, u8)> { None }",
  "Go: func (s *Server) Run(ctx context.Context) error {",
  "SQL: SELECT COUNT(*) FROM t WHERE a IN (1, 2)",
  "regex ^(a|b)+$ or \\(x\\) or [^)]",
  "call foo(bar) and [x]",
  "(call foo(bar) and baz[0])",
  "unexpected token (",
  "missing ) before {",
  "for (;;) { *p++ = *q++; }",
  "the range [0, 1) or (0, 1]",
  'a[href^="x"] { color: red }',
  // Markdown
  "**bold** and *it* and _em_ and ~~old~~",
  "***both***",
  "[link](https://example.test/a_b) and ![pic](a.png)",
  "- one\n- two\n- three",
  "* a\n* b",
  "+ a\n+ b",
  "1. a\n2. b\n3. c",
  "1) a\n2) b",
  "- [ ] task\n- [x] done",
  "- a\n  - b\n  - c\n- d",
  "> quote\n> more\n\nafter",
  "- a\n\nNext",
  "# Title\n\nText",
  "| a | b |\n|---|---|\n| (x) | [y] |",
  "```js\nconst a = [1, (2)];\nfoo()\n```\nthen",
  "- a\n```\nb\n```",
  "see [1] and [^2]",
  "- a\n---\nc",
  "the ` key",
  "`code` (`x`) and `a(b`",
  // LaTeX
  "$\\frac{a}{b}$",
  "$x_{i}^{2} + y_1$",
  "$$\\begin{pmatrix} a & b \\\\[2pt] c & d \\end{pmatrix}$$",
  "\\(a \\cdot b\\) and \\[c\\]",
  "$f: [0,1) \\to \\mathbb{R}$",
  "$\\left( \\frac{1}{2} \\right]$",
  "$\\{x \\mid x > 0\\}$",
  "$$\n\\int_0^1 f(x)\\,dx\n$$",
  // Chinese
  "看看$x$的值",
  "(你好) 世界",
  "看看(见图)的结果",
  "（全角）「引号」【括号】",
  "用`代码`看看",
  "**重点**：说明（a）",
  "价格是$5，数量(3)",
  "- 第一\n- 第二",
  "1. 一\n2. 二",
  "😀(😀)👍🏽 ok",
  // Prices and smileys
  "it costs $5 or $10",
  "price ($20)",
  "$5-$10",
  "US$3.50 (net)",
  "a $ b",
  "it failed :(",
  "sad :-( and :((",
  "(: hi",
  ";) ok",
  ":[ hmm",
  "¯\\_(ツ)_/¯",
  "(╯°□°)╯︵ ┻━┻",
  ">:( no",
  "<3 ^_^ *_*",
];

test("what is typed key by key is what is sent, whatever the prompt", (t) => {
  const { editor } = fixture(t);
  let sent;
  editor.onSubmit = (value) => {
    sent = value;
  };
  for (const prompt of PROMPTS) {
    // As Pi's input buffer delivers it: one UTF-16 unit at a time, and Shift+Enter or Ctrl+J for a line break.
    for (let index = 0; index < prompt.length; index++) editor.handleInput(prompt[index]);
    assert.equal(editor.getExpandedText(), prompt, "what a queued follow-up or another extension reads");
    editor.handleInput("\r");
    assert.equal(sent, prompt);
  }
});

test("whatever the keys, what is sent is what was typed", (t) => {
  const f = fixture(t);
  // Without list markers and quote signs, whose continuation is text the user goes on from.
  const keys = [..."()[]{}`$_\\ a,:", "😀", "中", "Newline", "Backspace"];
  let seed = 1;
  for (let draft = 0; draft < 60; draft++) {
    f.editor.setText("");
    const typed = [];
    for (let index = 0; index < 40; index++) {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      const key = keys[(seed >>> 8) % keys.length];
      // Backspace joins no lines with a fence, which these keys can make.
      if (key === "Backspace" && typed.at(-1) === "\n") continue;
      f.press(key);
      if (key === "Backspace") typed.pop();
      else typed.push(key === "Newline" ? "\n" : key);
      assert.equal(f.editor.getText(), typed.join(""));
    }
  }
});

test("a bracket nobody typed goes with a paste, an undo, a move, a click, a history search or a completion", async (t) => {
  const { editor } = fixture(t);
  let sent;
  editor.onSubmit = (value) => {
    sent = value;
  };
  const type = (keys) => {
    for (const key of keys) editor.handleInput(key);
  };
  const paste = (value) => editor.handleInput("\x1b[200~" + value + "\x1b[201~");
  const send = () => {
    editor.handleInput("\r");
    return sent;
  };
  type("(see ");
  assert.ok(text(editor.render(80)).includes("(see  )"), "a space, the cursor and the bracket");
  paste("https://example.test/(a)");
  type(") now");
  assert.equal(send(), "(see https://example.test/(a)) now");
  type("(see ");
  paste("a");
  assert.equal(send(), "(see a");
  type("(");
  editor.handleInput("你好");
  type(")");
  assert.equal(send(), "(你好)", "a batch of an input method");
  type("see (ab cd");
  editor.handleInput("\x1f");
  assert.equal(editor.getText(), "see (ab", "undo takes back a word");
  type("e)");
  assert.equal(send(), "see (abe)");
  type("see (ab");
  editor.handleInput("\x1f");
  assert.equal(send(), "see", "the native editor undoes a whole run of typing");
  for (const [name, key, left] of [
    ["Left", "\x1b[D", "see (ab"],
    ["Home", "\x01", "see (ab"],
    ["Ctrl+W", "\x17", "see ("],
    ["Ctrl+K", "\x0b", "see (ab"],
    ["Right", "\x1b[C", "see (ab)"],
    ["End", "\x05", "see (ab)"],
  ]) {
    type("see (ab");
    editor.handleInput(key);
    assert.equal(editor.getText(), left, name);
    assert.equal(send(), left, name);
  }
  editor.addToHistory("Earlier");
  type("see (ab");
  editor.handleInput("\x01");
  editor.handleInput("\x1b[A");
  assert.equal(editor.getText(), "Earlier");
  editor.handleInput("\x1b[B");
  assert.equal(editor.getText(), "see (ab");
  editor.setText("");
  type("see (ab");
  editor.render(80);
  editor.handleMouse({ type: "click", button: "left", x: 1, y: 1, width: 80, height: 3 });
  assert.equal(editor.getText(), "see (ab");
  assert.equal(editor.getCursor().col, 1);
  editor.setText("");
  editor.setAutocompleteProvider({
    triggerCharacters: ["@"],
    getSuggestions: async (rows, line, col) =>
      /@\S*$/.test(rows[line].slice(0, col))
        ? {
            items: [{ value: "@src/main.ts", label: "src/main.ts", trigger: "@" }],
            prefix: /@\S*$/.exec(rows[line].slice(0, col))[0],
          }
        : null,
    applyCompletion: (rows, line, col, item, prefix) => ({
      cursorLine: line,
      cursorCol: col - prefix.length + item.value.length,
      lines: rows.with(line, rows[line].slice(0, col - prefix.length) + item.value + rows[line].slice(col)),
    }),
  });
  type("(see @");
  await wait(40);
  assert.equal(editor.isShowingAutocomplete(), true);
  editor.handleInput("\t");
  type(")");
  assert.equal(send(), "(see src/main.ts)");
});

test("Tab completes LaTeX, whose braces are typed over, and the formula shows once the cursor left it", (t) => {
  const f = fixture(t);
  f.type("$\\sq");
  f.press("Tab");
  assert.equal(f.editor.getText(), "$\\sqrt{}");
  f.type("x}$");
  assert.equal(f.editor.getText(), "$\\sqrt{x}$");
  assert.deepEqual(f.shown(), ["$\\sqrt{x}$"]);
  f.type(" ");
  assert.doesNotMatch(f.shown()[0], /\\sqrt|\$/);
});

test("native history browsing restores the saved unsent draft after traversing rendered blocks", (t) => {
  const { editor } = fixture(t);
  const original = "Unsent draft",
    recalled = "Before\n\n**bold**\n\nAfter";
  editor.addToHistory(recalled);
  editor.setText(original);
  editor.handleInput("\x01");
  editor.render(80);
  editor.handleInput("\x1b[A");
  assert.equal(editor.getText(), recalled);
  for (let step = 0; step < 20 && editor.getText() !== original; step++) {
    editor.render(80);
    editor.handleInput("\x1b[B");
  }
  assert.equal(editor.getText(), original);
});

test("an open completion list keeps rendered blocks and their pixels; custom overlay rendering never deletes them", async (t) => {
  const f = fixture(t, { kitty: true });
  f.editor.setText("$x_i$ is");
  f.editor.render(80);
  await Promise.resolve();
  const first = uploads(f.terminal);
  assert.ok(first > 0);
  class Overlay extends sdk.CustomEditor {}
  const overlay = new Overlay({ terminal: f.terminal, requestRender() {} }, editorTheme, new KeybindingsManager());
  overlay.setText("Unrelated overlay");
  const beforeOverlay = f.terminal.writes.length;
  overlay.render(80);
  assert.equal(f.terminal.writes.length, beforeOverlay, "overlay cannot clear main input images");
  const rows = f.editor.render(80);
  f.editor.isShowingAutocomplete = () => true;
  assert.deepEqual(f.editor.render(80), rows, "the list opens below the field, whose blocks stay rendered");
  f.editor.isShowingAutocomplete = () => false;
  f.editor.render(80);
  await Promise.resolve();
  assert.equal(f.terminal.writes.length, beforeOverlay, "nothing is deleted or sent again");
  assert.equal(uploads(f.terminal), first);
});

test("same-column cell-geometry changes cannot reuse input rows after another component clears graphics", async (t) => {
  const f = fixture(t, { kitty: true });
  f.editor.setText("$x_i$ is");
  f.editor.render(80);
  await Promise.resolve();
  const first = uploads(f.terminal);
  assert.ok(first > 0);
  tui.setCellDimensions({ widthPx: 10, heightPx: 20 });
  new tui.Markdown("Reply", 0, 0, plainTheme).render(80);
  assert.match(f.terminal.writes.join(""), /\x1b_Ga=d,d=I/);
  f.editor.render(80);
  await Promise.resolve();
  assert.ok(uploads(f.terminal) > first, "unchanged source/cursor/column count still needs newly scaled placements");
});

test("a key lays out only the block it changes, however long the draft is", async (t) => {
  const f = fixture(t, { kitty: true });
  const block = (index) =>
    `## Part ${index}\n\n**Words** that go on until the row ends and the next one begins, \`${index}\`\n\n- one\n- two`;
  const cost = async (blocks) => {
    f.editor.setText(`$x_i$ and\n\n${Array.from({ length: blocks }, (_, index) => block(index)).join("\n\n")}\n\nTail`);
    f.shown();
    await Promise.resolve();
    f.measured.count = f.renders.length = f.terminal.writes.length = 0;
    f.type("typed");
    f.shown();
    return f.measured.count;
  };
  const short = await cost(20);
  assert.ok(short > 0);
  assert.equal(await cost(400), short, "a draft of 2,400 lines measures no more text for a key than one of 120");
  assert.deepEqual(f.renders, [], "no formula is drawn again");
  f.measured.count = 0;
  for (let step = 0; step < 30; step++) {
    f.press("Up");
    f.shown();
  }
  await Promise.resolve();
  assert.deepEqual(f.terminal.writes, [], "moving through the draft neither deletes nor sends a formula image");
  f.editor.setText("No formula");
  f.shown();
  await Promise.resolve();
  assert.match(f.terminal.writes.join(""), /\x1b_Ga=d,d=I/, "the image goes once no block shows it");
});

test("a key in the address of a link lays out no other address, however many there are", (t) => {
  const f = fixture(t);
  const cost = (count) => {
    const names = Array.from({ length: count }, (_, index) => `[r${100 + index}]: http://${100 + index}.example`);
    f.editor.setText(`words and more words\n\n${names.join("\n")}`);
    f.shown();
    f.measured.count = 0;
    f.type("typed");
    f.shown();
    return f.measured.count;
  };
  assert.equal(cost(400), cost(20));
});

test("the label of an attachment stays whole, whatever stands around it", (t) => {
  const f = fixture(t);
  for (const line of ["[Image #1]: why?", "[Image #1](left) and [PDF #2][Image #1]", "**[Image #1]**: see [Word #3]"]) {
    f.editor.setText(`${line}\n\nLook at [Image #1] again\n\nEnd`);
    const [first, , again] = f.shown();
    assert.equal(first, line.replaceAll("**", ""));
    assert.equal(again, "Look at [Image #1] again");
  }
});

test("chips and paste markers stay text inside rendered blocks", (t) => {
  const f = fixture(t);
  f.editor.setText("Compare [Image #1] with **the formula** $x^2$\n\nTail");
  const shown = text(f.editor.render(80));
  assert.match(shown, /Compare \[Image #1\] with the formula x²/);
  assert.equal(f.editor.getText(), "Compare [Image #1] with **the formula** $x^2$\n\nTail");
});

test("@ completion inserts the plain path, continues inside a folder and undoes, with other blocks rendered", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "rich-input-at-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const f = fixture(t, { cwd });
  // The list Pi's own provider answers with: values keep the `@` that opened it and name it as their trigger.
  const files = { "@": ["@src/"], "@src/": ["@src/main.ts"] };
  f.editor.setAutocompleteProvider({
    triggerCharacters: ["@"],
    async getSuggestions(rows, line, col) {
      const prefix = /@\S*$/.exec(rows[line].slice(0, col))?.[0];
      const items = files[prefix]?.map((value) => ({ value, label: value.slice(1), trigger: "@" }));
      return items ? { items, prefix } : null;
    },
    applyCompletion(rows, line, col, item, prefix) {
      const next = [...rows],
        end = item.value.endsWith("/") ? "" : " ";
      next[line] = rows[line].slice(0, col - prefix.length) + item.value + end + rows[line].slice(col);
      return { lines: next, cursorLine: line, cursorCol: col - prefix.length + item.value.length + end.length };
    },
  });
  f.editor.setText("**Fix** this\n\nSee ");
  f.editor.render(80);
  f.editor.handleInput("@");
  await wait(40);
  assert.equal(f.editor.isShowingAutocomplete(), true);
  assert.doesNotMatch(text(f.editor.render(80)), /\*\*/, "the block above stays rendered while the list is open");
  f.editor.handleInput("\t");
  assert.equal(f.editor.getText(), "**Fix** this\n\nSee src/", "the @ only opened the search");
  f.editor.handleInput("\t");
  await wait(40);
  if (f.editor.isShowingAutocomplete()) f.editor.handleInput("\t");
  assert.equal(f.editor.getText(), "**Fix** this\n\nSee src/main.ts ", "the search continued inside the folder");
  f.editor.handleInput("\x1f");
  assert.equal(f.editor.getText(), "**Fix** this\n\nSee src/");
});

test("Pi decides what a key means: a user's own bindings come before the structure", (t) => {
  const previous = tui.getKeybindings();
  t.after(() => tui.setKeybindings(previous));
  const f = fixture(t);
  const bind = (bindings) => tui.setKeybindings(new tui.KeybindingsManager(tui.TUI_KEYBINDINGS, bindings));
  bind({ "tui.editor.cursorLeft": ["("], "tui.input.newLine": ["ctrl+j"], "tui.editor.undo": ["ctrl+j"] });
  f.editor.setText("- item");
  f.press("(");
  assert.equal(f.editor.getText(), "- item");
  assert.equal(f.editor.getCursor().col, 5);
  f.editor.setText("");
  f.press("- item", "Newline");
  assert.equal(f.editor.getText(), "", "undo wins the key it shares with the line break");
  bind({ "tui.input.newLine": ["ctrl+enter"] });
  f.editor.setText("- item");
  f.press("\x1b[13;5u", "b");
  assert.equal(f.editor.getText(), "- item\n- b");
  bind({});
  f.editor.setText("- item\\");
  f.press("Enter", "b");
  assert.equal(f.editor.getText(), "- item\n- b", "a backslash before Enter makes a line break in Pi");
});

test("a key that an extension or the user gave a meaning keeps it at an offer and in a nested item", (t) => {
  const f = fixture(t);
  const { editor } = f;
  const pressed = [];
  editor.onAction("app.thinking.cycle", () => pressed.push("thinking"));
  editor.onAction("app.model.select", () => pressed.push("model"));
  editor.onExtensionShortcut = (data) => (data === "\x1b[Z" || data === "\x05") && pressed.push("extension") > 0;
  editor.setText("- a\n  - b");
  f.press("Shift+Tab");
  f.type("\n(");
  f.press("End");
  assert.equal(editor.getText(), "- a\n  - b\n  - (");
  assert.deepEqual(pressed.splice(0), ["extension", "extension"]);
  editor.onExtensionShortcut = undefined;
  editor.keybindings.setUserBindings({ "app.thinking.cycle": ["f5"], "app.model.select": ["shift+tab", "ctrl+e"] });
  editor.setText("- a\n  - b (");
  f.press("Shift+Tab", "End");
  assert.deepEqual(pressed.splice(0), ["model", "model"]);
  editor.keybindings.setUserBindings({ "app.thinking.cycle": ["f5"] });
  f.press("Shift+Tab");
  assert.equal(editor.getText(), "- a\n- b (", "moving the thinking level away leaves the key to the item");
});

for (const when of ["before the search", "while it searches", "once the list is there"])
  test(`Tab completes a file in an item ${when}`, async (t) => {
    const f = fixture(t);
    const { editor } = f;
    const [asked, answer] = [Promise.withResolvers(), Promise.withResolvers()];
    const provider = new tui.CombinedAutocompleteProvider([], tmpdir(), null);
    provider.getFuzzyFileSuggestions = async (_query, { signal }) => {
      asked.resolve();
      await answer.promise;
      return signal.aborted ? [] : [{ label: "docs/", value: "@docs/", trigger: "@" }];
    };
    editor.setAutocompleteProvider(provider);
    editor.setText("1. read it\n2. **measure** it with ");
    f.type("@doc");
    if (when !== "before the search") await asked.promise;
    if (when === "once the list is there") {
      answer.resolve();
      await editor.autocompleteRequestTask;
      assert.equal(editor.isShowingAutocomplete(), true);
    }
    f.press("Tab");
    answer.resolve();
    await editor.autocompleteRequestTask;
    assert.equal(editor.getText(), "1. read it\n2. **measure** it with docs/");
  });

test("an editor that is not as expected is left alone, and nothing stays behind", (t) => {
  const native = methods();
  const options = {
    rendered: () => true,
    assists: () => true,
    nativeEditor: () => true,
    sourceKey: () => "",
    theme: () => plainTheme,
    epoch: () => 0,
    changed() {},
    picture: () => ({ lines: [], provisional: false }),
    image: () => ({ lines: [], provisional: false }),
    retain() {},
    clear() {},
    invalidate() {},
    failed: assert.fail,
  };
  const { getVisualLayout } = tui.Editor.prototype;
  delete tui.Editor.prototype.getVisualLayout;
  assert.equal(installRichInput(sdk.CustomEditor, tui, options).ready, false);
  Object.defineProperty(tui.Editor.prototype, "getVisualLayout", {
    value: getVisualLayout,
    writable: true,
    configurable: true,
  });
  assert.equal(installRichInput(sdk.CustomEditor, { ...tui, sliceByColumn: undefined }, options).ready, false);
  assert.deepEqual(methods(), native);
  const f = fixture(t);
  assert.equal(installRichInput(sdk.CustomEditor, tui, options).ready, false, "one field at a time");
  const held = tui.Editor.prototype.getVisualLayout;
  const later = function (width) {
    return held.call(this, width);
  };
  tui.Editor.prototype.getVisualLayout = later;
  try {
    f.editor.setText("**a** b");
    assert.deepEqual(f.shown(), ["a b"], "another extension may put itself in front");
    f.rich.dispose();
    assert.equal(tui.Editor.prototype.getVisualLayout, later, "and stays when this one goes");
    assert.deepEqual(f.shown(), ["**a** b"]);
  } finally {
    tui.Editor.prototype.getVisualLayout = getVisualLayout;
  }
});

test("native paste payloads survive assisted edits, undo and exact submission without assistance inside paste batches", (t) => {
  const { editor } = fixture(t);
  editor.handleInput("\x1b[200~" + "**literal paste**\n".repeat(25) + "\x1b[201~");
  const original = editor.getExpandedText(),
    marker = editor.getText();
  assert.match(marker, /\[paste #/);
  editor.handleInput("\n");
  assert.equal(editor.getExpandedText(), original + "\n", "pasted text stays as it is, also what looks like a list");
  editor.handleInput("(");
  editor.handleInput(")");
  assert.equal(editor.getExpandedText(), original + "\n()");
  editor.handleInput("\x1f");
  assert.equal(editor.getExpandedText(), original + "\n");
  editor.handleInput("\x1f");
  assert.equal(editor.getExpandedText(), original);
  assert.equal(editor.getText(), marker);
  let submitted;
  editor.onSubmit = (value) => {
    submitted = value;
  };
  editor.handleInput("\r");
  assert.equal(submitted, original.trim());
  editor.handleInput("\x1b[200~");
  editor.handleInput("(");
  editor.handleInput("你好");
  editor.handleInput("\x1b[201~");
  assert.equal(editor.getExpandedText(), "(你好");
});

test("an error gives the draft back to Pi's own editor, with a word about it", (t) => {
  const failures = [];
  const native = methods();
  const f = fixture(t, { failures });
  f.editor.setText("- **a** b");
  assert.deepEqual(f.shown(), ["• a b"]);
  f.preview.picture = () => {
    throw new Error("no formulas");
  };
  f.editor.setText("- **a** $b$ c");
  assert.deepEqual(f.shown(), ["- **a** $b$ c"], "drawn as Pi draws it, in the same frame");
  f.press("Newline");
  f.type("x");
  assert.equal(f.editor.getText(), "- **a** $b$ c\nx");
  assert.deepEqual(f.shown(), ["- **a** $b$ c", "x"]);
  assert.deepEqual(
    failures.map(({ message }) => message),
    ["no formulas"],
    "said once",
  );
  assert.equal(f.rich.ready, false);
  f.rich.dispose();
  assert.deepEqual(methods(), native);
});

test("an error in the middle of drawing begins the frame anew with Pi's own rows", (t) => {
  const failures = [];
  const f = fixture(t, { failures });
  const draft = `**bold** [x](https://example.org/${"z".repeat(250)})\n\nTail`;
  f.editor.setText(draft);
  assert.deepEqual(f.shown(20), ["bold x", "", "Tail"]);
  const { bold } = styledTheme;
  t.after(() => (styledTheme.bold = bold));
  styledTheme.bold = () => {
    throw new Error("no such color");
  };
  const rows = f.editor.render(20);
  assert.equal(failures.length, 1);
  assert.ok(rows.every((row) => tui.visibleWidth(row) <= 20));
  assert.deepEqual(f.editor.render(20), rows, "the frame is what Pi draws from then on");
  assert.equal(f.editor.getText(), draft);
});

test("after an error the hooks go in the order they came, beside those of the attachments", async (t) => {
  const failures = [];
  const native = methods();
  const f = fixture(t, { failures });
  const { attachments } = attach(tempDir(t), f.editor);
  t.after(() => sentPrompts().clear());
  f.preview.picture = () => {
    throw new Error("no formulas");
  };
  f.editor.setText("- $b$ c");
  f.shown();
  assert.equal(failures.length, 1);
  await attachments.dispose();
  f.rich.dispose();
  assert.deepEqual(methods(), native);
});

test("other editors, an open list of suggestions and Pi's shortcuts are respected", (t) => {
  const f = fixture(t);
  const { editor } = f;
  editor.setText("**bold** text");
  f.nativeEditor = false;
  assert.deepEqual(f.shown(), ["**bold** text"], "another extension's editor is in place");
  editor.setText("- a");
  f.press("Newline");
  assert.equal(editor.getText(), "- a\n");
  f.nativeEditor = true;
  f.assist = false;
  editor.setText("- **a**, b");
  assert.deepEqual(f.shown(), ["• a, b"]);
  f.press("Newline");
  f.type("(");
  assert.equal(editor.getText(), "- **a**, b\n(");
  assert.deepEqual(f.shown(), ["• a, b", "("]);
  f.assist = true;
  class ExistingEditor extends sdk.CustomEditor {}
  const custom = new ExistingEditor(
    { terminal: new Terminal(), requestRender() {} },
    editorTheme,
    new KeybindingsManager(),
  );
  custom.setText("**custom** (");
  assert.match(text(custom.render(80)), /\*\*custom\*\* \( /);
  editor.setText("");
  editor.onExtensionShortcut = (value) => value === "(";
  f.press("(");
  assert.equal(editor.getText(), "");
  editor.onExtensionShortcut = undefined;
  let pasted = 0;
  editor.onPasteImage = () => pasted++;
  f.press("\x16");
  assert.equal(pasted, 1);
});

test("tiny widths, CJK/emoji, padding, resize and blurred focus preserve one bounded native cursor", (t) => {
  const { editor } = fixture(t);
  for (const source of ["**你好😀**", "$$\\frac{a}{b}$$", "/synthetic/" + "long/".repeat(25) + "图.png"]) {
    editor.setText(source);
    for (const padding of [0, 1, 3])
      for (const width of [1, 2, 3, 8, 20, 80]) {
        editor.setPaddingX(padding);
        const rows = editor.render(width);
        assert.ok(
          rows.every((row) => tui.visibleWidth(row) <= width),
          `width=${width}, padding=${padding}`,
        );
        assert.equal(rows.join("").split(tui.CURSOR_MARKER).length - 1, 1);
        assert.equal(editor.getText(), source);
      }
  }
  editor.focused = false;
  assert.ok(!editor.render(80).join("").includes(tui.CURSOR_MARKER));
});

test("in-field local image thumbnails are scroll-safe text cells and respect the image switch", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "rich-input-image-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, "picture.png"), noisePng(32, 24));
  const f = fixture(t, { cwd, kitty: true });
  f.showImages = true;
  f.editor.setText("./picture.png\nEnd");
  let rows;
  for (let i = 0; i < 150; i++) {
    rows = f.editor.render(80);
    if (rows.some((row) => row.includes("▀"))) break;
    await wait(20);
  }
  assert.ok(
    rows.some((row) => row.includes("▀")),
    text(rows),
  );
  assert.match(text(rows), /Image · picture.png/);
  assert.equal(f.editor.getText(), "./picture.png\nEnd");
  const above = f.shown().length;
  f.place(0, 3);
  assert.equal(f.shown()[0], "./picture.png");
  assert.equal(f.shown().length, above, "the picture stays while its path is edited");
  f.press("Down");
  assert.equal(f.editor.getCursor().line, 1, "the cursor passes over the picture");
  f.editor.setText("End\n./picture.png");
  assert.equal(f.editor.isOnLastVisualLine(), true, "a picture under the last line is no line of its own");
  assert.ok(f.shown().includes("▀▀"));
  f.imageRows = ["\x1b_Ga=T,f=100;AAAA\x1b\\"];
  assert.deepEqual(f.shown().slice(1), ["./picture.png"], "pixels that only one place can hold are not drawn here");
  f.imageRows = [];
  f.showImages = false;
  assert.ok(!f.editor.render(80).some((row) => row.includes("▀")));
});

for (const fullscreen of [false, true])
  test(`real ${fullscreen ? "fullscreen" : "regular"} TUI redraws rich input, owns the native IME marker and submits source`, async (t) => {
    const terminal = new Terminal();
    const host = fullscreen
      ? new tui.TuiAltScreen(terminal, false, tmpdir())
      : new tui.TuiMainScreen(terminal, false, tmpdir());
    const { editor, preview } = fixture(t, { host });
    const container = new tui.Container();
    container.addChild(preview);
    container.addChild(editor);
    if (fullscreen) host.setLayoutRoot(container);
    else host.addChild(container);
    host.setFocus(editor);
    t.after(() => host.stop());
    host.start();
    terminal.input("**hello** you");
    await wait(40);
    assert.doesNotMatch(text(terminal.writes), /Live draft/);
    assert.doesNotMatch(text(editor.render(80)), /\*\*/);
    assert.equal(editor.getText(), "**hello** you");
    let submitted;
    editor.onSubmit = (value) => {
      submitted = value;
    };
    terminal.input("\r");
    await wait(25);
    assert.equal(submitted, "**hello** you");
    assert.equal(editor.getText(), "");
  });
