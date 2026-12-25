import assert from "node:assert/strict";
import { test } from "node:test";
import { Screencast } from "../../src/browser/screencast.ts";
import { KittySlot } from "../../src/terminal/kitty-slot.ts";
import { PNG, Terminal, uploads } from "../support/viewer.mjs";

const size = { widthPx: 400, heightPx: 320 };

test("an unchanged picture costs no terminal bytes, including after a screenshot, but a new placement gets pixels", async () => {
  const terminal = new Terminal();
  const slot = new KittySlot(terminal);
  const calls = [];
  const cast = new Screencast(
    {
      async call(method) {
        calls.push(method);
      },
    },
    () => 0,
  );
  const show = () => cast.start(size, (png) => slot.frame(png, 50, 20));
  const frame = () => cast.frame({ data: PNG, sessionId: 1 });
  const bytes = () => Buffer.byteLength(terminal.writes.join(""));
  await show();
  frame();
  const first = bytes();
  assert.ok(first > PNG.length);
  frame();
  await cast.restart();
  frame();
  assert.equal(bytes(), first);
  assert.equal(calls.filter((method) => method === "Page.screencastFrameAck").length, 3);
  await cast.stop();
  frame();
  assert.equal(bytes(), first);
  await show();
  frame();
  assert.equal(bytes(), first * 2);
  assert.deepEqual(uploads(terminal.writes), [slot.id, slot.id]);
  await cast.stop();
  slot.dispose();
});

test("an animation that has filled Chrome's three slots delivers just the newest picture every 60 ms", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const shown = [];
  const cast = new Screencast({ async call() {} }, () => 0);
  await cast.start(size, (data) => {
    shown.push(data);
    return 0;
  });
  for (const data of ["first", "second", "third", "pending", "latest"]) cast.frame({ data, sessionId: 1 });
  now = 59;
  t.mock.timers.tick(59);
  assert.deepEqual(shown, ["first", "second", "third"]);
  now = 60;
  t.mock.timers.tick(1);
  assert.deepEqual(shown, ["first", "second", "third", "latest"]);
  await cast.stop();
});

test("draining the last held receipt cannot postpone a real picture", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const shown = [],
    receipts = [];
  const cast = new Screencast(
    {
      async call(method, args) {
        if (method === "Page.screencastFrameAck") receipts.push(args.sessionId);
      },
    },
    () => 40_000,
  );
  await cast.start(size, (data) => {
    shown.push(data);
    return 0;
  });
  const frame = (n) => cast.frame({ data: String(n), sessionId: n });
  const tick = (ms) => {
    now += ms;
    t.mock.timers.tick(ms);
  };
  [1, 2, 3, 4].forEach(frame);
  tick(160);
  frame(5);
  frame(6);
  tick(160);
  tick(160);
  assert.deepEqual(receipts, [1, 2, 3, 4, 5, 6]);
  tick(1);
  frame(7);
  assert.deepEqual(shown, ["1", "2", "3", "4", "6", "7"]);
  await cast.stop();
});

test("a refused stream can be retried without stopping a nonexistent cast", async () => {
  const calls = [];
  const cast = new Screencast(
    {
      async call(method) {
        calls.push(method);
        if (calls.length === 1) throw new Error("unavailable");
      },
    },
    () => 0,
  );
  await assert.rejects(
    cast.start(size, () => 0),
    /unavailable/,
  );
  assert.equal(cast.running, false);
  await cast.stop();
  await cast.start(size, () => 0);
  await cast.stop();
  assert.deepEqual(calls, ["Page.startScreencast", "Page.startScreencast", "Page.stopScreencast"]);
});

test("a slow writer receives the latest frame, not a backlog, and queued frames never cross a hide", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const shown = [],
    acks = [];
  const cast = new Screencast(
    {
      async call(method, values) {
        if (method === "Page.screencastFrameAck") acks.push(values.sessionId);
      },
    },
    () => 0,
  );
  const show = () =>
    cast.start(size, (data) => {
      shown.push(data);
      return 100;
    });
  const frame = (data) => cast.frame({ data, sessionId: 3 });
  await show();
  frame("first");
  frame("second");
  frame("third");
  assert.deepEqual(acks, [3, 3, 3], "Chrome can send the response to the next key");
  now += 300;
  t.mock.timers.tick(300);
  assert.deepEqual(shown, ["first", "third"]);
  frame("scrolling");
  cast.input();
  frame("typed");
  assert.deepEqual(shown, ["first", "third", "typed"]);
  frame("queued");
  await cast.stop();
  await show();
  now += 300;
  t.mock.timers.tick(300);
  assert.deepEqual(shown, ["first", "third", "typed"]);
  await cast.stop();
});

test("a page that came to rest gets its stream once more, as one begun during its first paint would keep Chrome awake", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const calls = [];
  const cast = new Screencast({ call: async (method) => void calls.push(method.replace("Page.", "")) }, () => 0);
  const starts = () => calls.filter((method) => method === "startScreencast").length;
  const pass = async (ms) => {
    now += ms;
    t.mock.timers.tick(ms);
    await new Promise((resolve) => setImmediate(resolve));
  };
  await cast.start(size, () => 0);
  for (let moving = 0; moving < 5; moving++) {
    await pass(700);
    if (moving % 2) cast.input();
    else cast.frame({ data: String(moving), sessionId: 1 });
  }
  assert.equal(starts(), 1, "not while something moves");
  await pass(1000);
  assert.deepEqual([starts(), calls.at(-2)], [2, "stopScreencast"]);
  cast.frame({ data: "4", sessionId: 1 });
  await pass(5000);
  assert.equal(starts(), 2, "once is enough");
  await cast.start(size, () => 0);
  await cast.stop();
  await pass(5000);
  assert.equal(starts(), 3, "a hidden page stays asleep");
});
