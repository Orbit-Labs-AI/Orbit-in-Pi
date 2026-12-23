import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { CellSize } from "../../src/terminal/cell-size.ts";

/** Pi's side: a screen that records what is asked and what of the answers it hears. */
function fixture(t, { images = "kitty" } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const output = new EventEmitter(),
    cell = { widthPx: 8, heightPx: 16 };
  const screen = () => {
    const listeners = new Set(),
      asked = [],
      heard = [];
    return {
      asked,
      heard,
      listeners,
      terminal: {
        write: (text) => {
          asked.push(text);
        },
      },
      addInputListener(listener) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      answer(data) {
        if (![...listeners].some((listener) => listener(data)?.consume)) heard.push(data);
      },
    };
  };
  const size = new CellSize({ getCapabilities: () => ({ images }), getCellDimensions: () => cell }, output);
  return { output, cell, screen, size, tick: (ms) => t.mock.timers.tick(ms) };
}

test("the terminal is asked once more after it has got a new size, not at every step of it", (t) => {
  const f = fixture(t),
    screen = f.screen();
  f.size.follow(screen);
  f.size.follow(screen);
  assert.equal(screen.listeners.size, 1);
  for (let step = 0; step < 10; step++) {
    f.output.emit("resize");
    f.tick(30);
  }
  assert.deepEqual(screen.asked, []);
  f.tick(200);
  assert.deepEqual(screen.asked, ["\x1b[16t"]);
});

test("Pi hears only an answer with news, and everything else as before", (t) => {
  const f = fixture(t),
    screen = f.screen();
  f.size.follow(screen);
  for (const data of ["\x1b[6;16;8t", "\x1b[6;32;14t", "a", "\x1b[6~", "\x1b[6;16;8t extra"]) screen.answer(data);
  assert.deepEqual(screen.heard, ["\x1b[6;32;14t", "a", "\x1b[6~", "\x1b[6;16;8t extra"]);
  Object.assign(f.cell, { widthPx: 14, heightPx: 32 });
  screen.answer("\x1b[6;32;14t");
  assert.equal(screen.heard.length, 4);
});

test("it follows Pi to its other screen mode and leaves nothing behind", (t) => {
  const f = fixture(t),
    first = f.screen(),
    second = f.screen();
  f.size.follow(first);
  f.size.follow(second);
  assert.deepEqual([first.listeners.size, second.listeners.size], [0, 1]);
  f.size.ask();
  assert.deepEqual([first.asked.length, second.asked.length], [0, 1]);
  f.output.emit("resize");
  f.size.dispose();
  f.tick(500);
  assert.deepEqual([second.asked.length, second.listeners.size, f.output.listenerCount("resize")], [1, 0, 0]);
});

test("a terminal without pictures is never asked", (t) => {
  const f = fixture(t, { images: null }),
    screen = f.screen();
  f.size.follow(screen);
  f.size.ask();
  assert.deepEqual(screen.asked, []);
});
