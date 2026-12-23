import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { paleWords } from "../support/contrast.mjs";
import { makeRichSnapshot } from "../support/dashboard-fixture.mjs";
import { display } from "../support/dashboard-host.mjs";

const open = (theme) => display(makeRichSnapshot(), { look: { theme, truecolor: true } });

for (const theme of ["light", "dark"])
  test(`every word of a ${theme} dashboard can be read: on each tab, in the selected row, in the details and the help`, () => {
    const { keys, lines } = open(theme);
    const check = (what) => assert.deepEqual(paleWords(lines().join("\n"), theme), {}, what);
    for (const tab of "123456") {
      keys(tab);
      for (const key of ["down", "down", "enter", "end"]) {
        check(`tab ${tab} before ${key}`);
        keys(key);
      }
      check(`tab ${tab} at its end`);
      keys("escape", "escape");
    }
    keys("?");
    check("the help");
  });

test("the dashboard follows Pi's theme, and keeps the one picked with t until Pi's changes", () => {
  const { keys, view, lines } = open("dark");
  const words = plain(lines().join("\n"));
  const shows = (theme, what) => {
    const frame = lines().join("\n");
    const readable = ["light", "dark"].filter((on) => !Object.keys(paleWords(frame, on)).length);
    assert.deepEqual(readable, [theme], what);
    assert.equal(plain(frame), words, what);
  };
  shows("dark", "as it opens");
  keys("t");
  shows("light", "the user picked it");
  view.appearance("dark");
  shows("light", "Pi's theme is still the same");
  view.appearance("light");
  view.appearance("dark");
  shows("dark", "Pi has another theme");
});

test("a basic-color terminal also follows the host without losing the selected row", () => {
  const { view, selected, keys, lines } = display(makeRichSnapshot(), { look: { theme: "dark", truecolor: false } });
  keys("2", "down");
  const dark = lines().find((line) => line.includes("perf-architect"));
  assert.ok(selected().includes("perf-architect"));
  view.appearance("light");
  const light = lines().find((line) => line.includes("perf-architect"));
  assert.equal(plain(dark), plain(light));
  assert.notEqual(dark, light);
  assert.doesNotMatch(light, /\x1b\[38;2;/);
});
