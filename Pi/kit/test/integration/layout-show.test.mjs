import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { setKeybindings, getKeybindings, KeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { Screen } from "../../../../scripts/pi/testkit/screen.mjs";
import { List } from "../../src/layout/list.ts";
import { Reader } from "../../src/layout/reader.ts";
import { showPanel } from "../../src/layout/show.ts";
import { SIZES } from "../support/layout.mjs";

/** A panel that never answers fails its test instead of holding up the run. */
const LIMIT = { timeout: 10_000 };
const names = Array.from({ length: 40 }, (_, i) => `item ${i}.`);
const listOf = (picked) => (panel) =>
  new List(panel, {
    title: "Items",
    items: () => names,
    id: (name) => name,
    columns: [{ head: "", min: 8, cell: (name) => name }],
    empty: "",
    ...(picked ? { choose: { label: "take", run: (name) => panel.close(name) } } : {}),
  });

test(
  "a panel takes a low screen whole, and leaves the rows below the input field free on a high one",
  LIMIT,
  async (t) => {
    const screen = new Screen(t, { columns: 80, rows: 24 });
    const answer = showPanel(screen.ui, listOf());
    await Promise.resolve();
    for (const [columns, rows] of SIZES) {
      screen.resize(columns, rows);
      const shown = await screen.settled();
      assert.equal(shown.length, rows);
      const last = shown.findLastIndex((row) => /Esc close|PgDn/.test(row));
      assert.deepEqual(shown.slice(last + 1), rows < 20 ? [] : ["footer"], `${columns}x${rows}`);
      assert.match(shown.join("\n"), /› item 0\./, `${columns}x${rows}`);
      assert.match(shown[0], rows < 80 ? /^─ Items/ : /^chat/, "the chat stays in view where there is room");
    }
    screen.press("escape");
    assert.equal(await answer, undefined);
    assert.match(screen.text, /^chat/);
  },
);

test(
  "what stands below the input field can be clicked while a panel is open, also when it comes later",
  LIMIT,
  async (t) => {
    const screen = new Screen(t, { columns: 60, rows: 30 });
    const clicked = [];
    void showPanel(screen.ui, listOf());
    await Promise.resolve();
    await screen.settled();
    screen.belowInput.addChild({
      render: () => ["● build  ✓ test"],
      invalidate() {},
      handleMouse: ({ type, x }) => (type === "click" && clicked.push(x), { handled: true }),
    });
    const rows = await screen.settled();
    assert.match(rows.at(-3), /Esc close/);
    screen.clickOn("test");
    assert.deepEqual(clicked, [11]);
    screen.press("down");
    assert.match(screen.text, /› item 1\./, "and the panel keeps the keys");
  },
);

test("the text takes the row of an action that is gone at once, without another key", LIMIT, async (t) => {
  const screen = new Screen(t, { columns: 48, rows: 12 });
  const body = Array.from({ length: 30 }, (_, line) => `line ${line}`).join("\n");
  const actions = ["1", "2"].map((key) => ({ key, label: `Answer ${key}`, afterReading: true, run() {} }));
  void showPanel(screen.ui, () => new Reader(() => ({ title: "Asks", body, actions, leave: "decline" })));
  const linesOf = (rows) => rows.filter((row) => /^ {2}line \d/.test(row)).length;
  assert.equal(linesOf(await screen.settled()), 9);
  screen.press("end");
  const rows = await screen.settled();
  assert.match(rows.at(-1), /Esc decline {2}1 Answer 1 {2}2 Answer 2 {2}More 2/);
  assert.equal(linesOf(rows), 10);
});

test("beside a side pane a panel stays in the column of the chat", LIMIT, async (t) => {
  const screen = new Screen(t, { columns: 100, rows: 30, beside: { width: 40, lines: ["artifact"] } });
  void showPanel(screen.ui, listOf());
  await Promise.resolve();
  const rows = await screen.settled();
  assert.equal(rows[0].indexOf("artifact"), 60);
  assert.match(rows[0].slice(0, 60), /^─ Items .*─$/);
  for (const row of rows.slice(1)) assert.ok(row.length <= 60, row);
});

test(
  "a tap, the wheel and the keys reach the same things through Pi, and the answer is the item itself",
  LIMIT,
  async (t) => {
    const screen = new Screen(t, { columns: 40, rows: 15 });
    const answer = showPanel(screen.ui, listOf(true));
    await Promise.resolve();
    assert.match(screen.text, /item 0\./);
    screen.press("pageDown", "down");
    screen.wheel(1);
    screen.wheel(-1);
    const at = /› (item \d+\.)/.exec(screen.text)[1];
    assert.equal(at, "item 14.");
    screen.clickOn("item 12.");
    assert.equal(await answer, "item 12.");
  },
);

test("a press that has nothing under it leaves the text to Pi, which selects and copies it", LIMIT, async (t) => {
  const screen = new Screen(t, { columns: 60, rows: 15 });
  let clicked = 0;
  void showPanel(
    screen.ui,
    () =>
      new Reader(() => ({
        title: "Text",
        body: "to be copied",
        actions: [{ key: "a", label: "act", run: () => clicked++ }],
      })),
  );
  await Promise.resolve();
  screen.clickOn("to be copied");
  assert.equal(clicked, 0);
  screen.clickOn("act");
  assert.equal(clicked, 1);
});

test("what the finger went down on counts, not what moved there meanwhile", LIMIT, async (t) => {
  const items = ["first", "second"];
  const screen = new Screen(t, { columns: 60, rows: 15 });
  const answer = showPanel(
    screen.ui,
    (panel) =>
      new List(panel, {
        title: "Items",
        items: () => items,
        id: (name) => name,
        columns: [{ head: "", min: 8, cell: (name) => name }],
        empty: "",
        choose: { label: "take", run: (name) => panel.close(name) },
      }),
  );
  await Promise.resolve();
  const row = screen.rows.findIndex((line) => line.includes("second"));
  screen.type(`\x1b[<0;4;${row + 1}M`);
  items.unshift("new");
  assert.ok(screen.rows[row].includes("second") || screen.text.includes("second"));
  screen.type(`\x1b[<0;4;${row + 1}m`);
  assert.equal(await answer, "second");
});

test("the shortcut that opened a panel, a turn that ends, and Escape close it without an answer", LIMIT, async (t) => {
  const screen = new Screen(t);
  const byKey = showPanel(screen.ui, listOf(true), { closeKey: "ctrl+shift+t" });
  await Promise.resolve();
  screen.type("\x1b[116;6u");
  assert.equal(await byKey, undefined);
  const turn = new AbortController();
  const byTurn = showPanel(screen.ui, listOf(true), { signal: turn.signal });
  await Promise.resolve();
  turn.abort();
  assert.equal(await byTurn, undefined);
  assert.equal(await showPanel(screen.ui, listOf(true), { signal: turn.signal }), undefined, "it doesn't even open");
  assert.match(screen.text, /^chat/);
});

test("Escape never confirms, whatever the user's keys are, and a held Enter answers once", LIMIT, async (t) => {
  const saved = getKeybindings();
  t.after(() => setKeybindings(saved));
  setKeybindings(
    new KeybindingsManager(TUI_KEYBINDINGS, { "tui.select.confirm": ["escape", "enter"], "tui.select.cancel": "f9" }),
  );
  const screen = new Screen(t);
  const answer = showPanel(screen.ui, listOf(true));
  await Promise.resolve();
  await screen.settled();
  screen.type("\x1b[13;1:2u");
  screen.press("escape");
  assert.equal(await answer, undefined);
});

test("nothing that is pasted or held down answers a question", LIMIT, async (t) => {
  const screen = new Screen(t, { columns: 60, rows: 20 });
  const ran = [];
  const actions = [{ key: "1", label: "Allow", run: () => ran.push("allow") }];
  void showPanel(screen.ui, (panel) => {
    const list = new List(panel, {
      title: "Asks",
      items: () => ["yes", "no"],
      id: (name) => name,
      columns: [{ head: "", min: 8, cell: (name) => name }],
      empty: "",
      choose: { label: "answer", run: (name) => ran.push(name) },
    });
    panel.open(list);
    panel.open(new Reader(() => ({ title: "Permission", body: "rm -rf build", actions })));
    return list;
  });
  await screen.settled();
  screen.type("\x1b[200~1\x1b[201~");
  screen.type("\x1b[49;1:2u");
  assert.deepEqual(ran, []);
  screen.type("\x1b[49;1:1u");
  assert.deepEqual(ran.splice(0), ["allow"]);
  screen.press("escape");
  await screen.settled();
  for (const held of ["\x1b[200~2\x1b[201~", "\x1b[50;1:2u", "\x1b[13;1:2u"]) screen.type(held);
  assert.deepEqual(ran, []);
  screen.press("2");
  assert.deepEqual(ran, ["no"]);
});

test("a view that cannot be made is reported once, to who asked for it", LIMIT, async (t) => {
  const screen = new Screen(t);
  const turn = new AbortController();
  const failing = () => {
    throw new Error("no view");
  };
  await assert.rejects(showPanel(screen.ui, failing, { signal: turn.signal }), /no view/);
  turn.abort();
});

test("what a view holds is let go and the caller hears of it, however the panel ends", LIMIT, async (t) => {
  const screen = new Screen(t);
  const ends = {
    "the turn ends": (_panel, turn) => turn.abort(),
    "the session is replaced": () => screen.replaceSession(),
    "the user leaves": () => screen.press("escape", "escape"),
    "it closes itself": (panel) => panel.close(),
  };
  for (const [how, end] of Object.entries(ends)) {
    const closed = [];
    const turn = new AbortController();
    let shown;
    const answer = showPanel(
      screen.ui,
      (panel) => {
        shown = panel;
        const reader = (name) =>
          new Reader(
            () => ({ title: name, body: "" }),
            () => closed.push(name),
          );
        const first = reader("first");
        panel.open(first);
        panel.open(reader("second"));
        return first;
      },
      { signal: turn.signal },
    );
    await screen.settled();
    assert.match(screen.text, /second/, "a view opened at once is the one on the screen");
    end(shown, turn);
    assert.equal(await answer, undefined, how);
    assert.deepEqual(closed.sort(), ["first", "second"], how);
  }
  const closed = [];
  const early = showPanel(screen.ui, (panel) => {
    panel.close("done");
    return new Reader(
      () => ({ title: "1", body: "" }),
      () => closed.push(1),
    );
  });
  assert.equal(await early, "done", "also one that is over before Pi shows it");
  assert.deepEqual(closed, [1]);
});

test("a search takes what is pasted and Chinese as an input method sends it", LIMIT, async (t) => {
  const items = ["构建 build", "测试 test", "42 answers"];
  const screen = new Screen(t, { columns: 60, rows: 20 });
  void showPanel(
    screen.ui,
    (panel) =>
      new List(panel, {
        title: "Items",
        items: () => items,
        id: (name) => name,
        columns: [{ head: "", min: 8, cell: (name) => name }],
        empty: "",
        find: true,
      }),
  );
  await screen.settled();
  screen.type("测试");
  assert.match(screen.text, /\/ 测试▏[\s\S]*› 测试 test/);
  assert.doesNotMatch(screen.text, /build/);
  screen.press("backspace", "backspace", "backspace");
  screen.type("\x1b[200~42 ans\nwers\x1b[201~");
  assert.match(screen.text, /\/ 42 ans wers▏/, "a line break is not Enter");
  screen.press("\x1bj", "\x1b[120;5u", "enter");
  assert.match(screen.text, /─ 42 answers ─/, "Enter opens what was found, and no other key is typed");
  screen.press("escape", "escape");
  assert.match(screen.text, /3\/3/, "what was found stays selected");
  screen.press("home");
  assert.match(screen.text, /1\/3/);
  screen.press("end");
  assert.match(screen.text, /3\/3/);
});

test("everything but the adapter for Pi runs in plain Node, as the pane of Pi Metrics does", () => {
  const part = (name) => JSON.stringify(new URL(`../../src/layout/${name}.ts`, import.meta.url).href);
  const program = `
    import { Panel } from ${part("panel")};
    import { List } from ${part("list")};
    const look = { fg: (color, text) => text, bg: (color, text) => text, bold: (text) => text };
    const panel = new Panel({ look, close() {}, redraw() {} });
    const columns = [{ head: "", min: 8, cell: String }];
    panel.open(new List(panel, { title: "Plain", items: () => ["one"], id: String, columns, empty: "" }));
    console.log(panel.draw(40, 10).join("\\n"));`;
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", program], { encoding: "utf8" });
  assert.match(output, /─ Plain ─+ 1\/1 ──\n› one/);
});

test(
  "a screen to stay in has its own colors and its own key to close it, and Escape leaves it open",
  LIMIT,
  async (t) => {
    const screen = new Screen(t);
    const look = {
      fg: (_color, text) => `\x1b[38;2;1;2;3m${text}\x1b[39m`,
      bg: (_color, text) => text,
      bold: (text) => text,
    };
    let isOpen = true;
    void showPanel(screen.ui, listOf(), { quit: "q", look }).then(() => (isOpen = false));
    await Promise.resolve();
    assert.match(screen.text, /q close/);
    assert.match(screen.ansi.join("\n"), /38;2;1;2;3/);
    screen.press("escape");
    await Promise.resolve();
    assert.equal(isOpen, true);
    assert.match(screen.text, /› item 0\./);
    screen.press("q");
    await Promise.resolve();
    assert.equal(isOpen, false);
  },
);
