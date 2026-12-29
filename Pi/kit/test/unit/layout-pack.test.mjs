import assert from "node:assert/strict";
import test from "node:test";
import { pack } from "../../src/layout/pack.ts";
import { windowOf } from "../../src/layout/window.ts";

const parts = [
  { name: "Close" },
  { name: "Reload", rank: 1 },
  { name: "Zoom in", rank: 2 },
  { name: "Zoom out", rank: 2 },
  { name: "Save" },
];
const sizes = { width: ({ name }) => name.length, more: (count) => `More ${count}`.length, gap: 1 };
const names = (list) => list.map(({ name }) => name);

test("a bar keeps its order, gives up the highest rank first, and counts what it hides", () => {
  const at = (room, rows) => pack(parts, room, { ...sizes, rows });
  assert.deepEqual(names(at(34).rows[0]), names(parts), "all of them fit exactly");
  assert.deepEqual(
    [names(at(33).rows[0]), names(at(33).hidden)],
    [["Close", "Reload", "Zoom in", "Save"], ["Zoom out"]],
  );
  assert.deepEqual(names(at(26).hidden), ["Zoom in", "Zoom out"]);
  assert.deepEqual(names(at(17).rows[0]), ["Close", "Save"]);
  assert.deepEqual(at(17, 3).rows.map(names), [["Close", "Reload"], ["Zoom in", "Zoom out"], ["Save"]]);
  assert.deepEqual(names(at(3).rows[0]), ["Close"], "the first one stays whatever happens");
  for (let room = 1; room < 40; room++) {
    const { rows, hidden } = at(room, 2);
    assert.deepEqual(new Set([...rows.flat(), ...hidden]), new Set(parts), `nothing gets lost at ${room}`);
  }
});

test("a label too wide even alone goes behind More", () => {
  const long = { name: "A complete description of the action including the destination" };
  const { rows, hidden } = pack([parts[0], long, parts[4]], 16, { ...sizes, rows: 3 });
  assert.deepEqual(hidden, [long]);
  assert.deepEqual(names(rows.flat()), ["Close", "Save"]);
});

test("a repeated action never stalls packing", () => {
  const repeated = [parts[0], parts[1], parts[2], parts[2]];
  let calls = 0;
  const result = pack(repeated, 12, {
    ...sizes,
    more: (count) => {
      assert.ok(++calls <= repeated.length, "giving up an action makes progress");
      return sizes.more(count);
    },
  });
  assert.deepEqual(result.hidden, repeated.slice(1));
});

test("the window of a list shows the selected item whole, moves no more than needed, and looks at few items", () => {
  const heights = Array.from({ length: 5000 }, (_, index) => 1 + ((index * 7) % 3));
  let first = 0;
  for (const selected of [0, 1, 9, 10, 9, 4, 2500, 2501, 4999, 4998, 0]) {
    let asked = 0;
    const height = (index) => (asked++, heights[index]);
    const next = windowOf({ count: heights.length, selected, room: 12, first, height });
    const shown = heights.slice(next.first, next.end).reduce((sum, rows) => sum + rows, 0);
    assert.ok(next.first <= selected && selected < next.end, `${selected} is on show`);
    assert.ok(shown <= 12 && shown > 9, "the room is used");
    if (selected >= first && first + 4 > selected) assert.equal(next.first, first, "nothing jumps when it need not");
    assert.ok(asked < 60);
    ({ first } = next);
  }
  const few = windowOf({ count: 3, selected: 2, room: 12, first: 2, height: () => 1 });
  assert.deepEqual(few, { first: 0, end: 3 }, "a list that got shorter fills its room again");
  assert.deepEqual(windowOf({ count: 0, selected: 0, room: 5, first: 3, height: () => 1 }), { first: 0, end: 0 });
});
