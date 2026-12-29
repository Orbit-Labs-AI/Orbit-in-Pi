import assert from "node:assert/strict";
import { test } from "node:test";
import { answered } from "../support/chat.mjs";
import { tui } from "../support/host.mjs";
import { randomly } from "../support/random.mjs";

/** A chat with one answer that can be exchanged, and what a drag from one cell to another copies of it. */
function chat(t, frames, margin = 1) {
  const { drag, messages, rows, screen, terminal } = answered(t, "…", { frames, margin });
  terminal.rows = 400;
  const [answer] = messages;
  const show = (text, columns) => {
    terminal.columns = columns;
    answer.updateContent({ ...answer.lastMessage, content: [{ type: "text", text }] });
    screen.renderNow(true);
  };
  const copy = (from, to) => {
    drag(from, to);
    return screen.getActiveSelectionText() ?? "";
  };
  const all = () => copy([0, 0], [terminal.columns - 1, rows().length - 1]);
  return { all, copy, rows, show };
}

const WORDS = ["a", "漢", "abc", "👨‍👦", "🇯🇵", "🙂", "é", "⌘", "λ", "(", "שלום", "书", "0.5", "اَلْعَرَبِيَّةُ", "👩🏿‍🚀", "return"];
const GAPS = ["", " ", "  ", "\t", "\t\t", " \t "];
const CELLS = ["a", "b", "123", "中", "👍🏽", "سلام", "two words", "", "", ""];
/** What a block can stand in: what comes before its first line and before all others, and its own rows above the block. */
const PLACES = [
  { first: "", rest: "", rows: 0 },
  { first: "> ", rest: "> ", rows: 0 },
  { first: "> > ", rest: "> > ", rows: 0 },
  { first: "- i\n\n  ", rest: "  ", rows: 2 },
  { first: "10. i\n\n    ", rest: "    ", rows: 2 },
  { first: "> - i\n>\n>   ", rest: ">   ", rows: 2 },
];
const html = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

/** Blocks of code and tables, each as Markdown or HTML and with what a copy of it has to be. */
function blocks({ below, pick, some }) {
  const line = () => (below(5) ? pick(GAPS) + some(6, () => pick(WORDS) + pick(GAPS), "") : "");
  const row = (count) => Array.from({ length: count }, () => pick(CELLS));
  const drawn = [];
  const code = () => {
    // Pi draws a tab as three spaces, and blocks that look equal only once.
    const known = drawn.length && !below(3) ? pick(drawn) : undefined;
    const lines = known
      ? known.map((text) => text.replaceAll("\t", "   "))
      : Array.from({ length: 1 + below(4) }, line);
    drawn.push(lines);
    const markdown = below(4)
      ? ["~~~txt", ...lines, "~~~"]
      : ["<pre>" + html("x" + lines[0]), ...lines.slice(1).map(html), "</pre>"];
    return { markdown, copy: markdown[0] === "~~~txt" ? lines : ["x" + lines[0], ...lines.slice(1)], columns: 0 };
  };
  const table = () => {
    const count = 1 + below(4);
    const rows = [row(count), ...Array.from({ length: below(4) }, () => row(count))];
    const cells = (tag, values) =>
      "<tr>" + values.map((text) => "<" + tag + ">" + text + "</" + tag + ">").join("") + "</tr>";
    const markdown = below(4)
      ? [rows[0], row(count).fill("---"), ...rows.slice(1)].map((values) => "| " + values.join(" | ") + " |")
      : [
          "<table>" +
            cells("th", rows[0]) +
            rows
              .slice(1)
              .map((values) => cells("td", values))
              .join("") +
            "</table>",
        ];
    return { markdown, copy: rows.map((values) => values.join("\t")), columns: 5 * count + 1 };
  };
  return () => (below(2) ? code() : table());
}

for (const frames of ["open", "boxed"])
  test(
    "a copy has every tab, column and row as it was written, wherever a block stands: " + frames + " frames",
    (t) => {
      const { all, show } = chat(t, frames, 0);
      const random = randomly(frames === "open" ? 11 : 12);
      const { below, pick } = random;
      for (let n = 0; n < 250; n++) {
        const next = blocks(random);
        const parts = Array.from({ length: 1 + below(4) }, () => ({ ...next(), place: pick(PLACES) }));
        const source = parts
          .map(({ markdown, place }) => "§\n\n" + place.first + markdown.join("\n" + place.rest) + "\n\n")
          .concat("§")
          .join("");
        // A table that has no room for its columns is drawn as records.
        const columns =
          Math.max(1, ...parts.map(({ columns, place }) => columns && place.rest.length + columns)) + below(40);
        show(source, columns);
        const copied = all().split("\n");
        const marks = copied.flatMap((line, index) => (line === "§" ? [index] : []));
        const between = parts.map((part, index) =>
          copied.slice(marks[index] + 2 + part.place.rows, marks[index + 1] - 1),
        );
        assert.deepEqual(
          between,
          parts.map(({ copy }) => copy),
          columns + " columns: " + JSON.stringify(source),
        );
      }
    },
  );

test("copying a wrapped line recovers its tabs without expanding the whole line for every row", (t) => {
  const { all, show } = chat(t, "open", 0);
  const line = "join(\talpha,\tbeta); ".repeat(80) + "end";
  show("~~~txt\n" + line + "\n~~~", 32);
  let expanded = 0;
  const replace = String.prototype.replaceAll;
  String.prototype.replaceAll = function (what, ...args) {
    if (what === "\t") expanded += this.length;
    return replace.call(this, what, ...args);
  };
  try {
    assert.equal(all().trim(), line);
  } finally {
    String.prototype.replaceAll = replace;
  }
  assert.ok(expanded <= 4 * line.length, expanded + " characters passed to tab expansion for " + line.length);
});

for (const frames of ["open", "boxed"])
  test("any part of code is copied as it was written, also over the ends of rows: " + frames + " frames", (t) => {
    const { copy, show } = chat(t, frames, 0);
    const { below, pick, some } = randomly(5);
    const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    for (let n = 0; n < 150; n++) {
      const code = Array.from({ length: 1 + below(4) }, () => some(5, () => pick(WORDS) + pick(GAPS), ""));
      const columns = 2 + below(40);
      show("~~~txt\n" + code.join("\n") + "\n~~~", columns);
      // Where every character stands on the screen, below an empty row and the top of the frame if there is room for one.
      const [side, top] = columns < 8 ? [0, 1] : [frames === "boxed" ? 2 : 0, 2];
      const cells = [];
      let [x, y] = [0, top];
      for (const [line, text] of code.entries()) {
        for (const { segment } of segments.segment(text)) {
          const tab = segment === "\t";
          const width = tab ? 1 : tui.visibleWidth(segment);
          for (let part = 0; part < (tab ? 3 : 1); part++) {
            if (x + width > columns - 2 * side) [x, y] = [0, y + 1];
            if (!part) cells.push({ line, segment, from: [side + x, y] });
            cells.at(-1).to = [side + x + width - 1, y];
            x += width;
          }
        }
        [x, y] = [0, y + 1];
      }
      const [first, last] = [below(cells.length), below(cells.length)].sort((a, b) => a - b);
      const selected = cells.slice(first, last + 1);
      const expected = selected
        .map(({ line, segment }, index) => "\n".repeat(line - (selected[index - 1] ?? selected[0]).line) + segment)
        .join("");
      // Pi copies nothing of blanks alone, and one cell is a click.
      const [from, to] = [selected[0].from, selected.at(-1).to];
      if (!expected.trim() || String(from) === String(to)) continue;
      assert.equal(copy(from, to), expected, JSON.stringify({ code, columns, first, last }));
    }
  });

for (const frames of ["open", "boxed"])
  test(
    "of a table one gets the columns and rows one selects, with the empty ones among them: " + frames + " frames",
    (t) => {
      const { copy, rows, show } = chat(t, frames);
      show("| | Q1 | Q2 | Q3 |\n|---|---|---|---|\n| North | 1 | | |\n| | | | |\n| South | | | 4 |", 60);
      const place = (text) => {
        const y = rows().findIndex((row) => row.includes(text));
        return [tui.visibleWidth(rows()[y].slice(0, rows()[y].indexOf(text))), y];
      };
      const [north, q1, q3, four] = ["North", "Q1", "Q3", "4"].map(place);
      const whole = "\tQ1\tQ2\tQ3\nNorth\t1\t\t\n\t\t\t\nSouth\t\t\t4";
      assert.equal(copy([north[0], q1[1]], four), whole);
      assert.equal(copy([north[0] + 2, q1[1]], four), whole, "from the middle of an empty cell");
      assert.equal(
        copy(q1, [q1[0] + 1, north[1]]),
        "Q1\tQ2\tQ3\nNorth\t1",
        "a cell in front of the selection is not in it",
      );
      assert.equal(copy(north, [q3[0], north[1]]), "North\t1\t\t", "up to an empty cell");
    },
  );
