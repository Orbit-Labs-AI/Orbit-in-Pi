import assert from "node:assert/strict";
import { test } from "node:test";
import { copyTargets, pickTarget } from "../../src/answers/copy.ts";

test("copy targets list the whole answer, then code, tables and display math in order", () => {
  const answer = [
    "Intro",
    "",
    "```ts",
    "const a = 1;",
    "```",
    "",
    "| A | B |",
    "| - | - |",
    "| 1 | 2 |",
    "",
    "- item",
    "",
    "  ```sh",
    "  npm test",
    "  ```",
    "",
    "$$",
    "E = mc^2",
    "$$",
  ].join("\n");
  const targets = copyTargets(answer);
  assert.deepEqual(
    targets.map((target) => target.label.split(" · ")[0]),
    ["Whole answer", "Code 1", "Table 1", "Code 2", "Math 1"],
  );
  assert.equal(targets[1].text, "const a = 1;", "code is copied without fences");
  assert.equal(targets[2].text, "| A | B |\n| - | - |\n| 1 | 2 |");
  assert.equal(targets[3].text, "npm test", "nested code loses its list indentation");
  assert.equal(targets[4].text, "E = mc^2");
  assert.equal(pickTarget(targets, "all"), targets[0]);
  assert.equal(pickTarget(targets, "last"), targets[3]);
  assert.equal(pickTarget(targets, "2"), targets[2]);
  assert.equal(pickTarget(targets, ""), undefined, "no selector asks");
  assert.equal(pickTarget(targets, "99"), undefined);
  assert.deepEqual(copyTargets("   "), []);
});

test("display math in \\[…\\] and math fences is offered, while $$ inside code is not", () => {
  const answer = [
    "Intro",
    "",
    "\\[",
    "\\int_0^1 x\\,dx",
    "\\]",
    "",
    "```bash",
    "$$",
    "echo pid",
    "$$",
    "```",
    "",
    "> Quoted $$a^2$$",
    "",
    "$$",
    "E=mc^2",
    "$$",
    "",
    "```math",
    "\\frac{1}{2}",
    "```",
  ].join("\n");
  const targets = copyTargets(answer);
  assert.deepEqual(
    targets.map((target) => target.label),
    [
      "Whole answer · Markdown",
      "Math 1 · \\int_0^1 x\\,dx",
      "Code 1 · bash · $$",
      "Math 2 · E=mc^2",
      "Math 3 · \\frac{1}{2}",
    ],
  );
  assert.equal(targets[1].text, "\\int_0^1 x\\,dx");
  assert.equal(targets[2].text, "$$\necho pid\n$$", "code keeps its dollar signs");
  assert.equal(pickTarget(targets, "last"), targets[2]);
});
