import assert from "node:assert/strict";
import test from "node:test";
import { feed } from "../../src/dashboard/terminal-keys.ts";

function takenFrom(data) {
  const taken = [];
  const target = {
    press: (key, text) => taken.push(text && text !== key ? [key, text] : key),
    click: (column, row) => taken.push({ click: [column, row] }),
    scroll: (rows) => taken.push({ scroll: rows }),
  };
  feed(target, data);
  return taken;
}

test("keys have their names in every form a terminal sends them, and characters are themselves", () => {
  assert.deepEqual(takenFrom("\x1b[A\x1bOB\x1b[C\x1bOD"), ["up", "down", "right", "left"]);
  assert.deepEqual(takenFrom("\x1b[H\x1b[1~\x1bOF\x1b[4~\x1b[5~\x1b[6~\x1b[Z\t"), [
    "home",
    "home",
    "end",
    "end",
    "pageUp",
    "pageDown",
    "shift+tab",
    "tab",
  ]);
  assert.deepEqual(takenFrom("\r\n\x7f\b \x03\x04\x15"), [
    "enter",
    "enter",
    "backspace",
    "backspace",
    ["space", " "],
    "ctrl+c",
    "ctrl+d",
    "ctrl+u",
  ]);
  assert.deepEqual(takenFrom("qG中🙂"), ["q", "G", "中", "🙂"]);
  assert.deepEqual(takenFrom("\x1b"), ["escape"]);
});

test("a sequence the dashboard does not know does nothing: none of its letters is a key", () => {
  for (const unknown of [
    "\x1b[1;1:2B",
    "\x1bOq",
    "\x1b]11;rgb:0000/0000/0000\x07",
    "\x1b]0;title\x1b\\",
    "\x1bq",
    "\x01",
  ])
    assert.deepEqual(takenFrom(`${unknown}j`), ["j"], JSON.stringify(unknown));
});

test("a left click and the wheel count from the top left, and everything else the mouse does is left out", () => {
  assert.deepEqual(takenFrom("\x1b[<0;12;2M\x1b[<0;12;2m\x1b[<64;1;1M\x1b[<65;1;3Mq\x1b[<2;1;1M\x1b[<4;1;1M"), [
    { click: [11, 1] },
    { scroll: -1 },
    { scroll: 1 },
    "q",
  ]);
});
