import assert from "node:assert/strict";
import { cpSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { recordingContext } from "../../../../scripts/pi/testkit/extension-api.mjs";
import { tempDir } from "../../../../scripts/pi/testkit/files.mjs";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { Tray } from "../../src/tray/tray.ts";

const group = (label, open, rank = 0) => ({
  rank,
  items: [{ key: label, label, glyph: rank ? "●" : "▣", tone: "accent", open, ...(rank ? { since: 0 } : {}) }],
  list: open,
});

function terminal(t) {
  const { ctx, record } = recordingContext(tempDir(t));
  const keys = new Set();
  const screen = {
    getFocusedComponent: () => ({ getText: () => "" }),
    requestRender() {
      this.requests++;
    },
    requests: 0,
  };
  const calls = [];
  let widget;
  ctx.ui.onTerminalInput = (key) => {
    keys.add(key);
    return () => keys.delete(key);
  };
  ctx.ui.setWidget = (name, factory, options) => {
    calls.push([name, options?.placement]);
    widget?.dispose();
    widget = factory?.(screen, ctx.ui.theme);
  };
  t.after(() => widget?.dispose());
  return {
    ctx,
    record,
    screen,
    keys,
    calls,
    key: (data) => [...keys][0](data),
    press: (x, more) => widget.handleMouse({ type: "press", button: "left", x, ...more }),
    release: (x) => widget.handleMouse({ type: "click", button: "left", x }),
    get widget() {
      return widget;
    },
  };
}

test("independent kits share one row, listener and clock, even when the first plugin leaves", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 0 });
  const copy = join(tempDir(t), "src");
  cpSync(new URL("../../src", import.meta.url), copy, { recursive: true });
  const { Tray: Other } = await import(join(copy, "tray/tray.ts"));
  const ui = terminal(t);
  const a = new Tray("page", ui.ctx);
  const b = new Other("tasks", ui.ctx);
  const calls = [];
  a.show({ items: [] });
  assert.deepEqual([ui.calls, ui.keys.size], [[], 0]);
  a.show(group("Quarterly", () => calls.push("page")));
  await until(() => ui.widget, "the first entry");
  ui.widget.render(50);
  t.mock.timers.tick(60_000);
  assert.equal(ui.screen.requests, 0, "no clock for an artifact");
  b.show(group("tests", () => calls.push("test"), 2));
  assert.deepEqual([ui.calls.length, ui.calls[0][1], ui.keys.size, ui.screen.requests], [1, "belowEditor", 1, 1]);
  const line = ui.widget.render(50);
  assert.match(line[0], /● tests 1m  ▣ Quarterly/);
  assert.equal(ui.widget.render(50), line, "no measuring or painting during an unrelated frame");
  t.mock.timers.tick(60_000);
  assert.equal(ui.screen.requests, 2);
  assert.match(ui.widget.render(50)[0], /tests 2m/);
  assert.deepEqual(ui.press(49), { handled: true, render: false });
  assert.equal(ui.press(49, { shift: true }), undefined);
  ui.release(49);
  a.dispose();
  assert.doesNotMatch(ui.widget.render(50)[0], /Quarterly/);
  ui.press(49);
  ui.release(49);
  assert.deepEqual(calls, ["page", "test"], "the entry's right padding is clickable");
  b.dispose();
  assert.deepEqual([ui.keys.size, ui.widget], [0, undefined]);
  const end = ui.screen.requests;
  t.mock.timers.tick(120_000);
  assert.equal(ui.screen.requests, end);
});

test("what the finger went down on opens, even when the row moves before it comes up", async (t) => {
  const ui = terminal(t);
  const tasks = new Tray("tasks", ui.ctx);
  const opened = [];
  const show = (...names) =>
    tasks.show({
      rank: 2,
      items: names.map((key) => ({ key, label: key, glyph: "●", tone: "accent", open: () => opened.push(key) })),
      list: assert.fail,
    });
  show("worker", "server");
  await until(() => ui.widget, "the row");
  const at = ui.widget.render(40)[0].indexOf("server") + 2;
  ui.press(at);
  show("worker");
  assert.equal(ui.widget.render(40)[0].slice(at - 2, at + 4), "worker", "another task has come under the finger");
  ui.release(at);
  assert.deepEqual(opened, ["server"]);
  ui.release(at);
  ui.press(2);
  ui.release(at);
  assert.deepEqual(opened, ["server"], "a press beside the tasks opens none of them");
  tasks.dispose();
});

test("a broken label or action cannot block another plugin, escape into the terminal, or take a dialog's selection", async (t) => {
  const ui = terminal(t);
  const tasks = new Tray("tasks", ui.ctx);
  const page = new Tray("page", ui.ctx);
  let taps = 0;
  tasks.show(group("tests", () => taps++, 2));
  page.show(
    group("\x1b[32mQuarterly\nreport\x1b[0m", async () => {
      throw Error("gone");
    }),
  );
  await until(() => ui.widget, "the row");
  const down = "\x1b[B";
  const line = ui.widget.render(48)[0];
  assert.match(line, /Quarterly report/);
  assert.doesNotMatch(line, /[\n\x1b]/);
  ui.key(down);
  ui.key("\x1b[C");
  ui.key("\r");
  await until(() => ui.record.notices.length, "an action's error");
  assert.match(ui.record.notices[0].message, /gone/);
  page.show({
    get items() {
      throw Error("drawing failed");
    },
  });
  assert.match(ui.record.notices.at(-1).message, /drawing failed/);
  assert.match(ui.widget.render(48)[0], /● tests/);
  ui.key(down);
  ui.screen.getFocusedComponent = () => ({ handleInput() {} });
  assert.equal(ui.key("\r"), undefined);
  assert.equal(ui.key(down), undefined);
  ui.screen.getFocusedComponent = null;
  assert.equal(ui.key(down), undefined);
  assert.equal(taps, 0);
  tasks.dispose();
  page.dispose();
});

test("when Pi clears widgets before shutdown, a plugin that never stops cannot leave an old action", async (t) => {
  const ui = terminal(t);
  const crashed = new Tray("old-plugin", ui.ctx);
  crashed.show(group("old action", assert.fail));
  await until(() => ui.widget, "the previous session");
  ui.widget.dispose();
  const next = new Tray("new-plugin", ui.ctx);
  next.show(group("new action"));
  await until(() => ui.calls.length === 2, "the next session");
  assert.doesNotMatch(ui.widget.render(80)[0], /old action/);
  next.dispose();
  assert.equal(ui.keys.size, 0);
});

test("late loads and old disposals never resurrect contributions or erase a new session", async (t) => {
  const ui = terminal(t);
  const old = new Tray("page", ui.ctx);
  const fresh = new Tray("page", ui.ctx);
  old.show(group("old"));
  fresh.show(group("new"));
  old.dispose();
  await until(() => ui.widget, "the new session");
  assert.match(ui.widget.render(24)[0], /▣ new/);
  ui.widget.dispose();
  fresh.dispose();
  assert.equal(ui.keys.size, 0);
  const late = new Tray("late", ui.ctx);
  late.show(group("late"));
  late.dispose();
  await new Promise(setImmediate);
  assert.equal(ui.calls.length, 1);
});
