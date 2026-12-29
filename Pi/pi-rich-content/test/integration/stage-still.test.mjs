import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { toChat, toViewer } from "../../src/pane/protocol.ts";
import { createVisualPainter } from "../../src/pictures/visual-painter.ts";
import { RenderedVisual } from "../../src/viewer/rendered-visual.ts";
import { StillStage } from "../../src/viewer/stage-still.ts";
import { TerminalPicture } from "../../src/viewer/terminal-picture.ts";
import { tui } from "../support/host.mjs";
import {
  capabilities,
  dark,
  deletions,
  frame,
  light,
  mouse,
  PLACEHOLDER,
  Terminal,
  uploads,
} from "../support/viewer.mjs";
import { noisePng } from "../support/visual-fixtures.mjs";

const AREA = { columns: 80, rows: 21 };
const info = { title: "Picture", waiting: () => [], identity: () => assert.fail("not asked for until needed") };
const SOURCE = Object.freeze({ kind: "mermaid", source: "graph TD; SYNTHETIC_SOURCE_NEVER_DISPLAY-->B" });
const text = (rows) => rows.map(strip).join("\n");
const keyOf = (request) => JSON.stringify(request);
const ready = (request) => ({ state: "ready", key: keyOf(request), frame: frame(request) });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

/** A stage for a drawn visual, with a painter that records and an answer the test sets. */
function drawn(t, { painter, answer = ready } = {}) {
  let changes = 0,
    theme = dark;
  const requests = [];
  const recorder = painter ?? {
    path: "kitty",
    paints: 0,
    disposed: 0,
    mode() {
      return this.path;
    },
    dispose() {
      this.disposed++;
    },
    paint(_frame, _key, columns, rows) {
      this.paints++;
      return Array.from({ length: rows }, () => "·".repeat(columns));
    },
  };
  const host = {
    tui,
    theme: () => theme,
    changed() {
      changes++;
    },
  };
  const f = {
    answer,
    requests,
    painter: recorder,
    get last() {
      return requests.at(-1);
    },
    get changes() {
      return changes;
    },
    set theme(value) {
      theme = value;
    },
  };
  const visual = new RenderedVisual(
    host,
    SOURCE,
    {
      painter: recorder,
      disposed() {
        f.disposed = true;
      },
      request(request) {
        requests.push(request);
        return f.answer(request);
      },
    },
    "Mermaid",
  );
  const stage = new StillStage(host, visual, info);
  t.after(() => stage.dispose());
  return Object.assign(f, { stage, visual, render: (area = AREA) => stage.render(area) });
}

test("a drawing is asked for once per view, however often Pi draws the viewer", (t) => {
  capabilities(t);
  const f = drawn(t);
  f.render();
  f.render();
  f.render();
  assert.equal(f.requests.length, 1);
  assert.equal(f.painter.paints, 1);
  assert.deepEqual([f.last.columns, f.last.rows, f.last.widthPx, f.last.heightPx, f.last.zoom], [80, 21, 640, 336, 1]);
  assert.ok(f.stage.key("+"));
  f.render();
  assert.equal(f.last.zoom, 1.25);
  f.visual.refresh();
  f.render();
  assert.equal(f.requests.length, 3, "finished work is looked at once");
});

test("neither the source nor an error's text is ever shown", (t) => {
  capabilities(t);
  const f = drawn(t, {
    answer: (request) => ({ state: "error", key: keyOf(request), message: `${SOURCE.source}\x1b[2J` }),
  });
  const rows = f.render();
  assert.match(text(rows), /This cannot be drawn/);
  assert.doesNotMatch(rows.join(""), /SYNTHETIC_SOURCE_NEVER_DISPLAY|\x1b\[2J/);
});

test("a drawing that arrives late never replaces the current view", (t) => {
  capabilities(t);
  const f = drawn(t);
  f.render();
  f.stage.key("+");
  f.stage.key("+");
  f.render();
  const old = ready(f.last),
    paints = f.painter.paints;
  f.answer = (request) => ({ state: "loading", key: keyOf(request) });
  f.stage.key("0");
  assert.match(text(f.render()), /Drawing…/);
  const current = keyOf(f.last);
  for (const late of [old, { ...old, key: current }]) {
    f.answer = () => late;
    f.visual.refresh();
    assert.match(text(f.render()), /Drawing…/, "also when it claims to be the current one");
  }
  assert.equal(f.painter.paints, paints);
  f.answer = ready;
  f.visual.refresh();
  assert.doesNotMatch(text(f.render()), /Drawing…/);
});

test("a new theme asks for a new drawing", (t) => {
  capabilities(t);
  const f = drawn(t);
  f.render();
  f.theme = light;
  f.render();
  assert.deepEqual(
    f.requests.map((request) => request.theme),
    ["dark", "light"],
  );
});

test("the wheel zooms where the pointer is, dragging moves the picture and a double click switches between fit and full size", (t) => {
  capabilities(t);
  const f = drawn(t);
  f.render();
  for (const delta of [NaN, Infinity, 1e100, -1e100]) f.stage.mouse(mouse({ wheelDelta: delta }));
  f.render();
  assert.ok(
    Object.values(f.last)
      .filter((value) => typeof value === "number")
      .every(Number.isFinite),
  );
  f.stage.key("0");
  f.render();
  f.stage.mouse(mouse({ type: "click", button: "left", clickCount: 2, x: 40, y: 10 }));
  f.render();
  near(frame(f.last).view.scale, 1);
  const before = f.last.centerX;
  assert.equal(f.stage.mouse(mouse({ type: "press", button: "left", screenX: 40, screenY: 10 })).capture, true);
  f.stage.mouse(mouse({ type: "drag", button: "left", screenX: 44, screenY: 10 }));
  f.render();
  assert.ok(f.last.centerX < before);
  f.stage.mouse(mouse({ type: "release", button: "left" }));
  const requests = f.requests.length;
  f.stage.mouse(mouse({ type: "drag", button: "left", screenX: 0, screenY: 0 }));
  f.render();
  assert.equal(f.requests.length, requests, "after letting go nothing is dragged");
  f.stage.mouse(mouse({ type: "click", button: "left", clickCount: 2 }));
  f.render();
  assert.equal(f.last.zoom, 1);
  const zoomed = f.last.zoom;
  f.stage.mouse(mouse({ wheelDelta: -1 }));
  f.render();
  assert.ok(f.last.zoom > zoomed);
});

test("arrow keys move a cropped picture and are left to the viewer while all of it is visible", (t) => {
  capabilities(t);
  const f = drawn(t);
  f.render();
  assert.equal(f.stage.key("\x1b[C"), false);
  f.stage.key("1");
  f.render();
  const before = f.last.centerX;
  assert.equal(f.stage.key("\x1b[C"), true);
  f.render();
  assert.ok(f.last.centerX > before);
  assert.equal(f.stage.key("x"), false);
});

test("a terminal without Kitty graphics gets a small text preview in the middle", (t) => {
  capabilities(t, null);
  const painter = createVisualPainter(tui, { enabled: () => true, images: () => true, fullscreen: () => true });
  const f = drawn(t, { painter });
  const rows = f.render({ columns: 200, rows: 78 });
  assert.deepEqual([f.last.columns, f.last.rows, f.last.widthPx, f.last.heightPx], [64, 20, 64, 40]);
  assert.equal(rows.filter((row) => /[▀▄]/.test(row)).length, 2, "the 4×4 preview is not enlarged");
  assert.ok(rows.findIndex((row) => /[▀▄]/.test(row)) > 30);
});

test("a refused upload becomes that preview, without asking again and again", async (t) => {
  capabilities(t);
  const painter = createVisualPainter(tui, {
    enabled: () => true,
    images: () => true,
    fullscreen: () => true,
    transient: true,
  });
  const f = drawn(t, {
    painter,
    answer: (request) => ({ state: "ready", key: keyOf(request), frame: { ...frame(request), data: "invalid-png" } }),
  });
  f.render();
  const rows = f.render();
  assert.match(rows.join(""), /[▀▄]/);
  assert.doesNotMatch(rows.join(""), new RegExp(PLACEHOLDER, "u"));
  const requests = f.requests.length;
  f.render();
  f.render();
  assert.equal(f.requests.length, requests);
});

/** A 200×100 picture on a stage of 40×10 cells of 8×16 pixels. */
async function scaled(t, png = noisePng(200, 100).toString("base64"), selection = info) {
  capabilities(t);
  const terminal = new Terminal();
  let changes = 0;
  const quotes = [],
    copies = [];
  const host = {
    tui,
    chat: { quote: (reply, aside) => quotes.push({ type: "quote", quote: reply, aside }) },
    copy: (text) => copies.push(text),
    leave: () => {},
    notice: assert.fail,
    theme: () => dark,
    changed() {
      changes++;
    },
  };
  const stage = new StillStage(
    host,
    new TerminalPicture(host, { terminal }, { data: png, mimeType: "image/png" }, (size) => `${size} · plan.png`),
    selection,
  );
  t.after(() => stage.dispose());
  assert.match(text(stage.render({ columns: 40, rows: 10 })), /Opening the picture/);
  await until(() => changes > 0, "the complete upload is ready to place");
  const place = () => {
    const rows = stage.render({ columns: 40, rows: 10 }),
      row = rows.findIndex((line) => line.includes("\x1b_G"));
    const values = Object.fromEntries(
      [...rows[row].matchAll(/[,G]([a-zA-Z])=(\d+)/g)].map((match) => [match[1], Number(match[2])]),
    );
    return { ...values, row, column: rows[row].indexOf("\x1b"), height: rows.length };
  };
  return { stage, terminal, place, quotes, copies };
}

test("the terminal crops and scales a picture that is sent only once", async (t) => {
  const f = await scaled(t);
  const fit = f.place();
  assert.deepEqual([fit.c, fit.r, fit.x, fit.y, fit.w, fit.h, fit.row, fit.column], [40, 10, 0, 0, 200, 100, 0, 0]);
  assert.match(f.stage.status(), /^200×100 · plan\.png · 160%$/);
  f.stage.key("+");
  f.stage.key("+");
  const zoomed = f.place();
  assert.deepEqual([zoomed.c, zoomed.r], [40, 10]);
  assert.ok(zoomed.w === 128 && zoomed.h === 64 && zoomed.x === 36 && zoomed.y === 18, JSON.stringify(zoomed));
  for (let i = 0; i < 40; i++) f.stage.key("+");
  const deep = f.place();
  assert.ok(deep.w >= 1 && deep.h >= 1 && deep.x + deep.w <= 200 && deep.y + deep.h <= 100, JSON.stringify(deep));
  f.stage.key("0");
  f.stage.key("-");
  f.stage.key("-");
  const small = f.place();
  assert.deepEqual([small.w, small.h], [200, 100], "all of it");
  assert.ok(small.c < 40 && small.r < 10 && small.column > 0 && small.row > 0, "smaller, in the middle");
  assert.equal(f.terminal.writes.filter((row) => row.includes("a=t,")).length, 1);
  f.stage.dispose();
  assert.equal(deletions(f.terminal.writes).length, 1);
  assert.equal(uploads(f.terminal.writes).length, 0);
});

test("picture regions are in original pixels, from a drag and two keyboard corners, even after zoom and pan", async (t) => {
  const waiting = [];
  const f = await scaled(t, undefined, {
    title: "Plan.png",
    item: "turn:3",
    identity: () => "a".repeat(43),
    waiting: () => waiting,
    key: (action) => (action === "reply" ? "ctrl+shift+r" : "ctrl+shift+q"),
  });
  const { stage } = f;
  const draw = () => stage.render({ columns: 40, rows: 10 });
  const pointer = (type, x, y, alt = false) => stage.mouse(mouse({ type, button: "left", x, y, alt }));
  f.place();
  pointer("press", 5, 2, true);
  pointer("drag", 14, 5);
  const shown = draw();
  assert.ok(shown.every((row) => tui.visibleWidth(row) <= 40));
  assert.match(strip(shown[2]), /╭1─+╮/);
  pointer("release", 14, 5);
  stage.key("\x03");
  assert.equal(
    f.copies[0],
    "Plan.png, upright picture, 200 by 100 pixels\nRegion in pixels from the top left: x=25, y=20, width=50, height=40.",
  );
  stage.key("\x1b");
  stage.key("+");
  stage.key("+");
  stage.key("\x1b[C");
  const place = f.place();
  assert.deepEqual([place.x, place.y, place.w, place.h], [49, 18, 128, 64]);
  stage.select();
  draw();
  pointer("press", 20, 2);
  pointer("release", 29, 5);
  stage.key("\x1b[114;6u");
  const [sent] = f.quotes;
  assert.equal(sent.aside, false);
  assert.deepEqual(
    sent.quote.passages.map((p) => p.text),
    [
      "Region in pixels from the top left: x=25, y=20, width=50, height=40.",
      "Region in pixels from the top left: x=113, y=30, width=32, height=27.",
    ],
  );
  assert.deepEqual(toChat(sent), sent);
  const altered = structuredClone(sent);
  altered.quote.passages[0].source.anchor = altered.quote.passages[0].source.anchor.replace('"x":25', '"x":290');
  assert.equal(toChat(altered), undefined, "no invalid pathless region can enter the chat");
  waiting.push({ ...sent.quote, id: 9, comment: "Why here?" });
  assert.deepEqual(toViewer({ type: "marks", quotes: waiting }).quotes, waiting);
  stage.key("0");
  assert.match(text(draw()), /╭#9/);
  pointer("press", 7, 3);
  assert.equal(f.quotes.at(-1).quote.id, 9);
  const row = draw()[3];
  const corner = tui.visibleWidth(row.slice(0, row.indexOf("╭#9")));
  assert.equal(corner, 22);
  const before = f.quotes.length;
  pointer("press", corner, 3);
  assert.equal(f.quotes.length, before + 1, "the visible corner of a scaled region opens its reply");
  const other = structuredClone(waiting[0]);
  other.id = 10;
  for (const { source } of other.passages) source.anchor = source.anchor.replace("turn:3", "turn:4");
  waiting.push(other);
  draw();
  pointer("press", 7, 3);
  assert.equal(
    f.quotes.at(-1).quote.id,
    9,
    "a reply on an identical picture in a different answer does not take this click",
  );
  waiting.length = 0;
  stage.revealRegion(sent.quote.passages[1].source.anchor);
  assert.match(text(draw()), /╭1─/, "a click on the sent reply finds the region in a fitted picture");
  const clear = stage.selectionBar(80);
  clear.at(strip(clear.text).indexOf("Clear"))();
  stage.key("\x1b");
  stage.select();
  draw();
  pointer("move", 20, 5);
  for (const key of [" ", "\x1b[C", "\x1b[C", "\x1b[B", " ", "\x1b[113;6u"]) stage.key(key);
  assert.equal(f.quotes.at(-1).aside, true);
  assert.equal(
    f.quotes.at(-1).quote.passages[0].text,
    "Region in pixels from the top left: x=100, y=50, width=15, height=20.",
  );
});

test("a picture keeps its proportions on any screen, however wide or tall", async (t) => {
  const { stage } = await scaled(t, noisePng(200, 200).toString("base64"));
  for (const area of [
    { columns: 160, rows: 60 },
    { columns: 320, rows: 84 },
    { columns: 430, rows: 84 },
    { columns: 190, rows: 110 },
  ]) {
    const [, columns, rows] = /,c=(\d+),r=(\d+),/.exec(stage.render(area).join("")).map(Number);
    assert.ok(Math.abs(columns * 8 - rows * 16) <= 16, `${columns}×${rows} cells of 8×16 for a square`);
    assert.ok(columns === area.columns || rows === area.rows, "as large as the screen allows");
  }
});

test("a picture that cannot be decoded says so", async (t) => {
  capabilities(t);
  for (const data of ["", "bm90IGEgcG5n"]) {
    const terminal = new Terminal(),
      host = { tui, theme: () => dark, changed() {} };
    const stage = new StillStage(
      host,
      new TerminalPicture(host, { terminal }, { data, mimeType: "image/png" }, (size) => size),
      info,
    );
    await until(() => text(stage.render(AREA)).includes("cannot be decoded"), "the failed decode is reported");
    assert.match(text(stage.render(AREA)), /cannot be decoded/);
    assert.deepEqual(terminal.writes, []);
    stage.dispose();
  }
});
