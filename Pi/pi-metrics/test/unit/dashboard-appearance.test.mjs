import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { paleWords } from "../support/contrast.mjs";
import { makeRichSnapshot } from "../support/dashboard-fixture.mjs";
import { display } from "../support/dashboard-host.mjs";

const open = (theme, truecolor = true) => display(makeRichSnapshot(), { look: { theme, truecolor } });
const follow = ({ view }, appearance) => {
  const { session } = makeRichSnapshot();
  view.receive({ type: "patch", version: 2, session: { ...session, appearance } });
};

for (const theme of ["light", "dark"])
  test(`every word of a ${theme} dashboard can be read: on each tab, in the selected row, in the details and the help`, () => {
    const { keys, lines } = open(theme);
    for (const [columns, rows] of [
      [110, 32],
      [40, 45],
      [160, 45],
    ]) {
      const check = (what) => assert.deepEqual(paleWords(lines(columns, rows).join("\n"), theme), {}, what);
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
      keys("escape");
    }
  });

test("the dashboard follows Pi's theme, and keeps the one picked with t until Pi's changes", () => {
  const d = open("dark");
  const shows = (theme, what) => {
    const frame = d.lines().join("\n");
    const readable = ["light", "dark"].filter((on) => !Object.keys(paleWords(frame, on)).length);
    assert.deepEqual(readable, [theme], what);
    assert.match(plain(frame), new RegExp(`t ${theme === "dark" ? "light" : "dark"}`), "the key says what it leads to");
  };
  shows("dark", "as it opens");
  d.keys("t");
  shows("light", "the user picked it");
  follow(d, "dark");
  shows("light", "Pi's theme is still the same");
  follow(d, "light");
  follow(d, "dark");
  shows("dark", "Pi has another theme");
});

test("a basic-color terminal also follows the host without losing the selected row", () => {
  const d = open("dark", false);
  d.keys("2", "down");
  const row = () => d.lines().find((line) => line.includes("perf-architect"));
  const dark = row();
  assert.ok(d.selected().includes("perf-architect"));
  follow(d, "light");
  const light = row();
  assert.equal(plain(dark), plain(light));
  assert.notEqual(dark, light);
  assert.doesNotMatch(light, /\x1b\[38;2;/);
});
