import assert from "node:assert/strict";
import { test } from "node:test";
import { backspace, closeFence, indent, newline, outdent } from "../../src/input/edits.ts";
import { edited } from "../support/drafts.mjs";

/** Each case: the draft before the key, and after it. Undefined is a key that Pi's editor handles as always. */
function table(name, edit, cases) {
  test(name, () => {
    for (const [before, after] of cases) assert.equal(edited(edit, before), after, JSON.stringify(before));
  });
}

table("Enter goes on with a list, from any place in an item", newline, [
  ["- one‸", "- one\n- ‸"],
  ["- one‸ two", "- one\n- ‸two"],
  ["- o‸ne\n- two", "- o\n- ‸ne\n- two"],
  ["- ‸one", "- \n- ‸one"],
  ["-‸ one", "- \n- ‸one"],
  ["* a‸", "* a\n* ‸"],
  ["+ a‸", "+ a\n+ ‸"],
  ["-   wide‸", "-   wide\n-   ‸"],
  ["- a\n  - b‸\n- c", "- a\n  - b\n  - ‸\n- c"],
  ["- - a‸", "- - a\n  - ‸"],
  ["- ‸\n  - child", "- \n- ‸\n  - child"],
  ["- **bo‸ld**", "- **bo\n- ‸ld**"],
  ["- 中‸文", "- 中\n- ‸文"],
]);

table("Enter numbers the new item and those that count on from it", newline, [
  ["1. a‸\n2. b\n3. c", "1. a\n2. ‸\n3. b\n4. c"],
  ["1. a‸b\n2. c", "1. a\n2. ‸b\n3. c"],
  ["1) a‸", "1) a\n2) ‸"],
  ["0. a‸", "0. a\n1. ‸"],
  ["009. a‸", "009. a\n010. ‸"],
  ["1. a‸\n5. b", "1. a\n2. ‸\n5. b"],
  ["1. a\n1. b‸\n1. c", "1. a\n1. b\n1. ‸\n1. c"],
  // A number with one digit more moves what is in its item.
  ["8. a‸\n9. b\n   - in b", "8. a\n9. ‸\n10. b\n    - in b"],
  ["9. a‸\n   - now in 10", "9. a\n10. ‸\n    - now in 10"],
  ["1. a‸\n\n2. b", "1. a\n2. ‸\n\n3. b"],
]);

table("Enter goes on with a task that is not done, and with a quote", newline, [
  ["- [x] done‸", "- [x] done\n- [ ] ‸"],
  ["- [ ] a‸ b", "- [ ] a\n- [ ] ‸b"],
  ["1. [X] a‸", "1. [X] a\n2. [ ] ‸"],
  // Behind a checkbox no list begins, neither here nor in the chat.
  ["- [ ] - [ ] a‸", "- [ ] - [ ] a\n- [ ] ‸"],
  ["> a‸ b", "> a\n> ‸ b"],
  [">>tight‸", ">>tight\n>>‸"],
  ["> - a‸", "> - a\n> - ‸"],
  ["> # Head‸", "> # Head\n> ‸"],
  // A quote sign typed as an empty line of the quote does not end it.
  ["> a\n>‸", "> a\n>\n> ‸"],
]);

table("Enter on an empty item or quote leaves it, one level of a list at a time", newline, [
  ["- a\n- ‸", "- a\n\n‸"],
  ["- a\n  - ‸", "- a\n- ‸"],
  ["- a\n  - b\n    - ‸", "- a\n  - b\n  - ‸"],
  ["1. a\n   - ‸\n2. b", "1. a\n2. ‸\n3. b"],
  ["1. a\n2. ‸\n3. c", "1. a\n\n‸\n2. c"],
  ["- [ ] a\n- [ ] ‸", "- [ ] a\n\n‸"],
  ["- ‸", "‸"],
  ["- a\n\n- ‸", "- a\n\n‸"],
  ["text\n- ‸", "text\n\n‸"],
  ["> a\n> ‸", "> a\n\n‸"],
  ["> > a\n> > ‸", "> > a\n\n‸"],
  ["> - a\n> - ‸", "> - a\n>\n> ‸"],
  ["- > ‸", "- ‸"],
  ["- a\n  more\n  ‸", "- a\n  more\n\n‸"],
  ["- a\n  - b\n    ‸", "- a\n  - b\n\n  ‸"],
  // Such an empty line is in the item it is indented for, and leaves that one next.
  ["- a\n  - b\n\n  ‸", "- a\n  - b\n\n‸"],
  ["- [ ] a\n  - [ ] b\n    - c\n\n    ‸", "- [ ] a\n  - [ ] b\n    - c\n\n  ‸"],
  ["1. a\n   - b\n\n   ‸\n2. c", "1. a\n   - b\n\n‸\n2. c"],
  ["- a\n  - b\n\n‸", undefined],
  // Before the indentation the cursor is in no item.
  ["- a\n  more\n‸  ", undefined],
]);

table("Enter in a heading goes on with a paragraph; at its start a line opens above", newline, [
  ["# Title‸", undefined],
  ["## Ti‸tle", undefined],
  ["## ‸Title", "\n## ‸Title"],
  ["‸## Title", "\n‸## Title"],
  ["> ## ‸Title", ">\n> ## ‸Title"],
]);

table("Enter keeps the indentation of code, and of what else belongs to an item", newline, [
  ["```js\n  a‸b\n```", "```js\n  a\n  ‸b\n```"],
  ["```js\n  if (a) {‸", "```js\n  if (a) {\n  ‸"],
  ["```js\n ‸   a", "```js\n \n ‸   a"],
  ["- ```js‸", "- ```js\n  ‸"],
  ["> ```\n>   a‸", "> ```\n>   a\n>   ‸"],
  ["    code‸", "    code\n    ‸"],
  ["- a\n  more‸ text", "- a\n  more\n  ‸ text"],
  ["```\n- not an item‸", undefined],
  ["$$\n- x‸", undefined],
  ["<pre>\n- x‸", undefined],
]);

table("Enter is a plain line break everywhere else", newline, [
  ["text‸ more", undefined],
  ["‸- a", undefined],
  ["‸> a", undefined],
  ["3.14‸", undefined],
  ["-no item‸", undefined],
  ["\\- escaped‸", undefined],
  ["---‸", undefined],
  ["* * *‸", undefined],
  ["1234567890. too long for a number‸", undefined],
  ["in 2024 there were\n12. of them‸", undefined],
  ["| a | b |\n|---|---|\n| 1 | 2 |‸", undefined],
  ["/command\n- a‸", undefined],
  ["!ls\n- a‸", undefined],
]);

table("Tab moves an item with everything in it below the one before", indent, [
  ["- a\n- b‸", "- a\n  - b‸"],
  ["- a\n- ‸b", "- a\n  - ‸b"],
  ["‸- a", undefined],
  ["- a\n- b‸\n  - c\n\n    text of c\n- d", "- a\n  - b‸\n    - c\n\n      text of c\n- d"],
  ["1. a\n2. b‸\n   - c\n3. d", "1. a\n   1. b‸\n      - c\n2. d"],
  // It joins the list that is there.
  ["- a\n  1. x\n- b‸", "- a\n  1. x\n  2. b‸"],
  ["- a\n  - x\n1. b\n2. c‸", "- a\n  - x\n1. b\n   1. c‸"],
  ["- [ ] a\n- [x] b‸", "- [ ] a\n  - [x] b‸"],
  ["> - a\n> - b‸", "> - a\n>   - b‸"],
  ["- a\n- b\n  mo‸re", "- a\n  - b\n    mo‸re"],
  ["- a\n- ‸", "- a\n  - ‸"],
  ["text‸", undefined],
  ["- a\n- b\n\n‸", undefined],
  ["```\n- a\n- b‸\n```", undefined],
]);

table("Shift+Tab moves an item out, and what followed it goes into it", outdent, [
  ["- a\n  - b‸", "- a\n- b‸"],
  ["- a‸", undefined],
  ["1. a\n   1. b‸\n   2. c\n2. d", "1. a\n2. b‸\n   1. c\n3. d"],
  ["1. a\n   - b‸\n     - x\n2. d", "1. a\n2. b‸\n   - x\n3. d"],
  ["1. a\n   1. b‸\n      1. x\n   2. c", "1. a\n2. b‸\n   1. x\n   2. c"],
  ["9. a\n   - b‸\n   - c", "9. a\n10. b‸\n    - c"],
  ["> - a\n>   - ‸b", "> - a\n> - ‸b"],
  ["- a\n  - b\n    m‸ore", "- a\n- b\n  m‸ore"],
  ["- - a‸", undefined],
  ["- > - a‸", undefined],
]);

table("Backspace takes the mark at the start of a line before it joins lines", backspace, [
  ["- a\n- ‸b", "- a\n‸b"],
  ["1. a\n2. ‸b\n3. c", "1. a\n‸b\n2. c"],
  ["- [ ] ‸x", "‸x"],
  ["- a\n  - ‸b", "- a\n  ‸b"],
  ["- a\n  ‸b", "- a‸b"],
  ["> ‸a", "‸a"],
  ["> - ‸a", "> ‸a"],
  ["## ‸Title", "‸Title"],
  ["- a\n- ‸", "- a\n‸"],
  ["- ab‸", undefined],
  ["a\n‸b", undefined],
  ["‸- a", undefined],
]);

table("Backspace never pulls text into code, a table or a formula", backspace, [
  ["```\na\n```\n‸b", "```\na\n```‸\nb"],
  ["```\n‸a\n```", "```‸\na\n```"],
  ["```\na\n‸```", "```\na‸\n```"],
  ["$$x$$\n‸b", "$$x$$‸\nb"],
  ["| a | b |\n|---|---|\n| 1 | 2 |\n‸# Head", "| a | b |\n|---|---|\n| 1 | 2 |‸\n# Head"],
  // An empty line may go.
  ["```\na\n```\n‸", undefined],
  ["```\n\n‸a\n```", undefined],
]);

table("Backspace takes back one level of the indentation of code", backspace, [
  ["```\nif (a) {\n  b();\n  ‸", "```\nif (a) {\n  b();\n‸"],
  ["```\na:\n  b:\n    c\n    ‸", "```\na:\n  b:\n    c\n  ‸"],
  ["```\n    a\n     ‸b", "```\n    a\n    ‸b"],
  ["- ```\n  a\n    b\n    ‸", "- ```\n  a\n    b\n  ‸"],
  ["- ```\n  a\n  ‸", "- ```\n  a‸"],
  ["```\n  a b‸", undefined],
]);

test("a closing fence lines up with the one that opened the block", () => {
  for (const [before, after] of [
    ["```py\ndef f():\n    return 1\n    ``‸", "```py\ndef f():\n    return 1\n```‸"],
    ["- ```sh\n  run\n    more\n    ``‸", "- ```sh\n  run\n    more\n  ```‸"],
    ["> ```\n>   a\n>   ``‸", "> ```\n>   a\n> ```‸"],
    // It is in its place already, is not whole yet, or is code.
    ["```\na\n``‸", undefined],
    ["````\n  a\n  ``‸", undefined],
    ["```\n  a\n  x``‸", undefined],
    ["```\n  a\n  ``‸ x", undefined],
    ["    code\n    ``‸", undefined],
  ])
    assert.equal(
      edited((document, at) => closeFence(document, at, "`"), before),
      after,
      before,
    );
});

test("an edit and its opposite give the draft back", () => {
  for (const draft of ["1. a\n2. b‸\n   - c\n3. d", "- a\n- b‸\n  - c\n- d", "> - a\n> - [ ] b‸"])
    assert.equal(edited(outdent, edited(indent, draft)), draft);
});
