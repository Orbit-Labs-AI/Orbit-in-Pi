import assert from "node:assert/strict";
import test from "node:test";
import { cellWidth } from "../../src/layout/cells.ts";
import { Line } from "../../src/layout/line.ts";
import { List } from "../../src/layout/list.ts";
import { Panel } from "../../src/layout/panel.ts";
import { Reader } from "../../src/layout/reader.ts";
import { NAME, panelOf, plainLook, SIZES } from "../support/layout.mjs";

const TEXT = Array.from({ length: 60 }, (_, i) => `line ${i} ${"word ".repeat(i % 40)}end${i}.`).join("\n");
const squeezed = (rows) => rows.join("").replace(/\s/g, "");

/** What a list of tasks could be: names that differ at their end, numbers, an ID that only fits a wide screen. */
function taskList(overrides = {}) {
  const ran = [];
  const items = Array.from({ length: 30 }, (_, i) => ({
    id: `task-${i}`,
    name: `${NAME} batch-${i}`,
    time: `${i * 977}ms`,
  }));
  const options = {
    title: "Background tasks",
    items: () => items,
    id: (item) => item.id,
    columns: [
      { head: "Task", min: 16, cell: (item) => item.name },
      { head: "Time", align: "right", cell: (item) => item.time },
      { head: "ID", rank: 1, cell: (item) => item.id },
    ],
    empty: "No tasks yet.",
    actions: (item) => [
      { key: "r", label: "refresh", run: () => ran.push("refresh") },
      { key: "c", label: "copy the command", rank: 2, run: () => ran.push(`copy ${item?.id}`) },
      { key: "o", label: "open its folder", rank: 3, run: () => ran.push(`folder ${item?.id}`) },
    ],
    ...overrides,
  };
  const made = panelOf((panel) => new List(panel, options));
  return { ...made, list: made.view, items, ran };
}

test("at every size a panel fits, keeps the selected item whole, and has a way out and to every action", () => {
  for (const [columns, rows] of SIZES) {
    const at = `${columns}x${rows}`;
    const { panel, press, clickOn, ran } = taskList();
    for (let step = 0; step < 29; step++) press("down");
    const frame = panel.draw(columns, rows);
    assert.ok(frame.length <= rows, `${at}: ${frame.length} rows`);
    for (const row of frame) assert.equal(cellWidth(row), columns, `${at}: ${row}`);
    const text = frame.join("\n");
    assert.match(text, /›[\s\S]*batch-29/, `${at}: the end of the name tells the tasks apart`);
    assert.match(text, /28333ms/, `${at}: a number is never cut`);
    assert.match(text, /30\/30/, at);
    assert.match(text, /Esc close/, at);
    press("c");
    assert.deepEqual(ran.splice(0), ["copy task-29"], `${at}: a key works also where its name has no room`);
    if (!text.includes("open its folder")) {
      clickOn("More", columns, rows);
      clickOn("open its folder", columns, rows);
      assert.deepEqual(ran.splice(0), ["folder task-29"], `${at}: and what has no room is behind More`);
    }
  }
});

test("a click, a key and the list behind More do the same", () => {
  const { panel, clickOn, press, ran } = taskList();
  press("down");
  clickOn("refresh", 80, 24);
  press("r");
  clickOn("More", 32, 10);
  assert.match(panel.draw(32, 10).join("\n"), /open its folder/);
  clickOn("open its folder", 32, 10);
  assert.deepEqual(ran, ["refresh", "refresh", "folder task-1"]);
  assert.match(panel.draw(32, 10)[0], /Background tasks/, "and the list is there again");
});

test("an item opens in full at every size, and back leads to the same item at the same place", () => {
  for (const [columns, rows] of SIZES) {
    const { record, press, rows: shown, clickOn, items } = taskList();
    shown(columns, rows);
    for (let step = 0; step < 17; step++) press("down");
    for (let step = 0; step < 3; step++) press("up");
    const before = shown(columns, rows);
    clickOn("batch-14", columns, rows);
    let read = shown(columns, rows);
    for (let page = 0; page < 20; page++) {
      press("pageDown");
      read = [...read, ...shown(columns, rows)];
    }
    for (const value of [items[14].name, items[14].time, items[14].id])
      assert.ok(squeezed(read).includes(value.replace(/\s/g, "")), `${columns}x${rows}: ${value}`);
    press("escape");
    assert.deepEqual(shown(columns, rows), before);
    press("escape");
    assert.equal(record.closed.length, 1, "the last view is left by closing the panel");
  }
});

test("a list shows whole names while all of its items fit, and one row an item from then on", () => {
  const { items, rows } = taskList();
  const batches = (frame) => frame.filter((row) => /batch-\d/.test(row)).length;
  items.length = 5;
  assert.equal(squeezed(rows(40, 24)).split(NAME.replaceAll(" ", "")).length, 6, "five whole names");
  items.push(...Array.from({ length: 11 }, (_, i) => ({ id: `more-${i}`, name: `${NAME} batch-9${i}`, time: "1ms" })));
  assert.equal(batches(rows(40, 24)), 16, "nothing is hidden for the sake of long names");
});

test("the selection follows its item when the list changes, and the row under the finger stays where it is", () => {
  const { list, items, press, rows } = taskList();
  rows(80, 24);
  for (let step = 0; step < 25; step++) press("down");
  rows(80, 24);
  for (let step = 0; step < 5; step++) press("up");
  const rowOf = (frame) => frame.findIndex((row) => row.startsWith("›"));
  const before = rowOf(rows(80, 24));
  items.unshift({ id: "new", name: "a new one", time: "1ms" }, { id: "newer", name: "a newer one", time: "1ms" });
  const after = rows(80, 24);
  assert.match(after[rowOf(after)], /batch-20/);
  assert.equal(rowOf(after), before);
  items.splice(items.indexOf(list.selected), 1);
  assert.match(rows(80, 24)[before], /› .*batch-21/, "a task that is gone gives way to the next one");
  items.length = 0;
  assert.match(rows(80, 24).join("\n"), /No tasks yet\./);
  press("down", "enter");
});

test("a long text can be read to its end by keys and by taps, and none of it is lost at any size", () => {
  for (const [columns, rows] of SIZES) {
    const { rows: shown, press, clickOn, panel } = panelOf(() => new Reader(() => ({ title: "Log", body: TEXT })));
    const seen = new Set();
    let last;
    for (let page = 0; page < 400; page++) {
      const frame = shown(columns, rows);
      for (const [, end] of frame.join("\n").matchAll(/end(\d+)\./g)) seen.add(end);
      if (frame.join() === last) break;
      last = frame.join();
      if (!frame.join().includes("PgDn")) press("pageDown");
      else clickOn("PgDn", columns, rows);
    }
    assert.equal(seen.size, 60, `${columns}x${rows}`);
    assert.match(panel.draw(columns, rows).join("\n"), rows < 80 || columns < 60 ? /100%/ : /./);
    press("home");
    assert.match(shown(columns, rows).join("\n"), /line 0 end0/);
    press("end");
    assert.match(shown(columns, rows).join("\n"), /end59/);
  }
});

test("an answer waits until the end of the text has been on the screen, also when it is only a row away", () => {
  for (const [columns, rows] of SIZES)
    for (const lines of [1, rows - 6, rows - 5, rows - 4, rows - 3, rows - 2, rows, 200]) {
      const at = `${lines} lines at ${columns}x${rows}`;
      const ran = [];
      const answer = (key, label) => ({ key, label, afterReading: true, run: () => ran.push(label) });
      const body = Array.from({ length: Math.max(1, lines) }, (_, i) => `${i}`).join("\n");
      const {
        rows: shown,
        press,
        clickOn,
      } = panelOf(
        () =>
          new Reader(() => ({
            title: "Permission",
            body: `${body}\nlast`,
            actions: [
              answer("1", "Allow this command once"),
              answer("2", "Allow it always"),
              { key: "3", label: "Reject", run: () => ran.push("Reject") },
            ],
          })),
      );
      let isRead = false;
      for (let page = 0; page < 300 && !isRead; page++) {
        isRead = shown(columns, rows).some((row) => row.trim() === "last");
        press("1");
        clickOn("Allow this", columns, rows);
        assert.equal(ran.length > 0, isRead, at);
        if (!isRead) {
          assert.match(shown(columns, rows).join("\n"), /read on first/, at);
          press("enter");
        }
      }
      assert.ok(isRead, at);
      press("3");
      assert.equal(ran.at(-1), "Reject", at);
    }
});

test("one line of a megabyte is drawn at once, and no character of it is torn or lost", () => {
  const body = `${"👩‍💻".repeat(3000)}${"0123456789abcdef".repeat(60_000)}`;
  const { rows, press } = panelOf(() => new Reader(() => ({ title: "One line", body })));
  const started = performance.now();
  let read = "";
  for (let page = 0; page < 12; page++) {
    const frame = rows(100, 45).slice(2, -2);
    assert.ok(frame.every((row) => row.isWellFormed() && !row.includes("\ufffd")));
    read += squeezed(page ? frame.slice(1) : frame);
    press("pageDown");
  }
  assert.ok(body.startsWith(read) && read.length > 20_000, "the pages follow each other");
  assert.ok(performance.now() - started < 1000);
});

test("who has read to the end keeps the end in view when the actions or the head take another room", () => {
  const answers = ["1", "2", "3"].map((key) => ({ key, label: `Answer ${key}`, afterReading: key !== "3", run() {} }));
  for (const [columns, height] of SIZES)
    for (const lines of [4, 12, 30]) {
      const body = Array.from({ length: lines }, (_, i) => `line ${i}`).join("\n");
      const head = ["Who: planner", "Where: here", "Why: because"];
      const { rows, press } = panelOf(() => new Reader(() => ({ title: "Asks", head, body, actions: answers })));
      rows(columns, height);
      press("end");
      const shows = (line, frame) => frame.some((row) => row.trim() === `line ${line}`);
      for (let frame = 0; frame < 3; frame++)
        assert.ok(shows(lines - 1, rows(columns, height)), `${lines} lines at ${columns}x${height}`);
      if (!shows(0, rows(columns, height)))
        assert.ok(shows(lines - 1, rows(columns, Math.max(8, height - 5))), "also when the screen turns");
    }
});

test("what has no rank keeps its place in the bar of a phone, also beside what is hidden", () => {
  const actions = [
    { key: "1", label: "Allow once", afterReading: true, run() {} },
    { key: "2", label: "Allow in this folder", rank: 1, afterReading: true, run() {} },
    { key: "3", label: "Reject", run() {} },
  ];
  const { rows } = panelOf(() => new Reader(() => ({ title: "Asks", body: TEXT, leave: "decline", actions })));
  assert.deepEqual(rows(32, 10).slice(-2), ["  Esc decline  Enter read on", "  1 Allow once  3 Reject  More 1"]);
});

test("another text has to be read again before it can be answered", () => {
  const ran = [];
  let body = "first";
  const actions = [{ key: "1", label: "Allow", afterReading: true, run: () => ran.push(body.split("\n")[0]) }];
  const { rows, press } = panelOf(() => new Reader(() => ({ title: "Asks", body, actions })));
  rows(80, 24);
  body = `second\n${TEXT}`;
  rows(80, 24);
  press("1");
  assert.deepEqual(ran, []);
  press("end");
  rows(80, 24);
  press("1");
  assert.deepEqual(ran, ["second"]);
});

test("Tab goes through the actions on the screen, and Enter never runs another one than was marked", () => {
  const look = { ...plainLook, bg: (_color, text) => `[${text}]` };
  const ran = [];
  const action = (key, label) => ({ key, label, run: () => ran.push(label) });
  let actions = [action("1", "Reject"), action("2", "Allow")];
  const { panel, press } = panelOf(() => new Reader(() => ({ title: "Asks", body: "", actions })), look);
  const marked = () => /\[ (.*?) \]/.exec(panel.draw(60, 10).join("\n"))?.[1];
  assert.equal(marked(), undefined);
  press("tab", "tab");
  assert.equal(marked(), "1 Reject");
  actions = [action("2", "Allow"), action("1", "Reject")];
  assert.equal(marked(), "1 Reject", "the mark stays with its action");
  actions = [action("2", "Allow")];
  panel.draw(60, 10);
  press("enter");
  assert.deepEqual(ran, [], "and is gone with it");
  press("shift+tab");
  assert.equal(marked(), "2 Allow");
  press("enter");
  assert.deepEqual(ran, ["Allow"]);
});

test("on a high screen the blank row above the actions belongs to them, for a finger", () => {
  const { panel, ran } = taskList();
  const rows = panel.draw(100, 30);
  const last = rows.length - 1;
  assert.equal(rows[last - 1].trim(), "");
  panel.at(rows[last].indexOf("refresh"), last - 1)();
  assert.deepEqual(ran, ["refresh"]);
});

test("the text stays at its place when the screen turns", () => {
  const { rows, press } = panelOf(() => new Reader(() => ({ title: "Log", body: TEXT })));
  rows(100, 24);
  press("pageDown", "pageDown");
  const top = (frame) => Number(/line (\d+)/.exec(frame.join("\n"))[1]);
  const before = top(rows(100, 24));
  assert.ok(before > 10);
  for (const [columns, height] of [
    [40, 45],
    [32, 10],
    [240, 15],
    [100, 24],
  ])
    assert.ok(Math.abs(top(rows(columns, height)) - before) <= 1, `${columns}x${height}`);
});

test("the head of a text stays in view where there is room for both, and is never lost", () => {
  const head = ["Command: npm run build", "Folder: /work", "Log: /tmp/build.log"];
  const { rows, press } = panelOf(() => new Reader(() => ({ title: "build", head, body: TEXT, live: true })));
  for (const [columns, height] of [
    [80, 24],
    [32, 10],
    [40, 45],
  ]) {
    const end = rows(columns, height).join("\n");
    assert.match(end, /end59\./, "a live text opens at its end");
    assert.equal(end.includes("Command"), height > 10, `${columns}x${height}`);
  }
  press("pageUp", "pageUp");
  const top = (frame) => Number(/line (\d+)/.exec(frame.join("\n"))[1]);
  const before = top(rows(40, 45));
  assert.ok(Math.abs(top(rows(40, 10)) - before) <= 1, "and what is read stays when the head begins to scroll");
  press("home");
  assert.match(rows(40, 10).join("\n"), /Command: npm run build[\s\S]*Log[\s\S]*line 0/);
});

test("a text that grows stays at its end until the user looks at what came before", () => {
  let output = "0";
  const { rows, press } = panelOf(() => new Reader(() => ({ title: "Output", body: output, live: true })));
  const grow = (to) => (output = Array.from({ length: to + 1 }, (_, i) => String(i)).join("\n"));
  const bottom = () =>
    rows(40, 15)
      .findLast((row) => /^ +\d+$/.test(row))
      .trim();
  assert.equal(bottom(), "0");
  grow(50);
  assert.equal(bottom(), "50");
  press("up");
  assert.equal(bottom(), "49");
  grow(90);
  assert.equal(bottom(), "49", "what is being read stays where it is");
  press("end");
  assert.equal(bottom(), "90");
  grow(120);
  assert.equal(bottom(), "120");
});

test("a list to pick from takes at once what can be read whole, and shows the rest first", () => {
  const picked = [];
  const options = ["Yes", `No, ${"because ".repeat(60)}of this.`];
  for (const [columns, rows] of [
    [32, 10],
    [80, 24],
  ]) {
    const {
      panel,
      press,
      rows: shown,
    } = panelOf(
      (views) =>
        new List(views, {
          title: "Question",
          intro: "Shall it go on? ".repeat(20),
          items: () => options,
          id: (option) => option,
          columns: [{ head: "", min: 10, lines: Infinity, cell: (option) => option }],
          empty: "",
          choose: { label: "answer", run: (option) => picked.push(option) },
        }),
    );
    shown(columns, rows);
    press("enter");
    assert.deepEqual(picked.splice(0), ["Yes"]);
    press("down");
    shown(columns, rows);
    press("enter");
    if (rows === 10) {
      assert.deepEqual(picked, [], "its end has not been on the screen");
      for (let page = 0; page < 60 && !picked.length; page++) {
        shown(columns, rows);
        press("enter");
      }
    }
    assert.deepEqual(picked.splice(0), [options[1]], "the item itself comes back, not what was drawn of it");
    assert.equal(panel.view.title, "Question");
    if (rows === 10) {
      press("?");
      assert.match(shown(columns, rows).join("\n"), /Shall it go on/);
    }
  }
});

test("a digit picks what stands behind it, and what is not on the screen whole is shown before it counts", () => {
  const picked = [];
  const options = ["Yes", "No, and say why", `Later, ${"when it suits ".repeat(40)}you`];
  const { press, rows, panel } = panelOf(
    (views) =>
      new List(views, {
        title: "Question",
        items: () => options,
        id: (option) => option,
        columns: [{ head: "", min: 10, cell: (option) => option }],
        empty: "",
        leave: "decline",
        choose: { label: "answer", run: (option) => picked.push(option) },
      }),
  );
  assert.deepEqual(rows(40, 10).slice(1, 3), ["›1 Yes", " 2 No, and say why"]);
  assert.match(rows(40, 10).at(-1), /Esc decline {2}Enter answer/);
  press("2");
  assert.deepEqual(picked.splice(0), ["No, and say why"]);
  press("9");
  press("3");
  assert.deepEqual(picked, []);
  assert.match(rows(40, 10).at(-1), /Enter read on/, "it opens in the reader");
  assert.match(rows(40, 10).at(-1), /Esc back/);
  press("escape");
  assert.equal(panel.view.title, "Question");
});

test("a single value wider than the screen cannot be picked before its end has been shown", () => {
  const value = "1234567890".repeat(6) + "42";
  const { rows, press, record } = panelOf(
    (panel) =>
      new List(panel, {
        title: "Choose a number",
        items: () => [value],
        id: (item) => item,
        columns: [{ head: "Number", cell: (item) => item }],
        empty: "",
        choose: { label: "take", run: (item) => panel.close(item) },
      }),
  );
  assert.doesNotMatch(rows(32, 10).join("\n"), /42/);
  press("1");
  assert.deepEqual(record.closed, []);
  assert.ok(squeezed(rows(32, 10)).includes(value));
  press("enter");
  assert.deepEqual(record.closed, [value]);
});

test("a digit picks the item that wore it, but not a new value under the same ID", () => {
  const items = [
    { id: "a", value: "Yes" },
    { id: "b", value: "No" },
  ];
  const picked = [];
  const { rows, press } = panelOf(
    (panel) =>
      new List(panel, {
        title: "Question",
        items: () => items,
        id: (item) => item.id,
        columns: [{ head: "", min: 8, cell: (item) => item.value }],
        empty: "",
        choose: { label: "pick", run: (item) => picked.push(item.value) },
      }),
  );
  assert.match(rows(32, 10).join("\n"), /2 No/);
  items.reverse();
  press("2");
  assert.deepEqual(picked.splice(0), ["No"]);
  assert.match(rows(32, 10).join("\n"), /1 No/);
  items[0].value = "Yes, every time";
  press("enter");
  assert.deepEqual(picked, []);
  assert.match(rows(32, 10).join("\n"), /Yes, every time/);
});

test("a tap released after Escape cannot answer a question that has gone away", () => {
  const { panel, rows, press, record } = panelOf(() => new Reader(() => ({ title: "Below", body: "" })));
  rows(32, 10);
  panel.open(
    new Reader(() => ({
      title: "Question",
      body: "Do it?",
      actions: [{ key: "1", label: "Yes", afterReading: true, run: () => panel.close(true) }],
    })),
  );
  const shown = rows(32, 10);
  const pressDown = panel.at(shown.at(-1).indexOf("Yes"), shown.length - 1);
  press("escape");
  pressDown();
  assert.deepEqual(record.closed, []);
  assert.match(rows(32, 10).join("\n"), /Below/);
});

test("typing searches in all columns, and Escape first ends the search", () => {
  const { rows, press, record } = taskList({ find: true, actions: undefined });
  press("end", "h", "-", "7");
  assert.match(rows(60, 15).join("\n"), /\/ h-7▏/);
  assert.deepEqual(rows(60, 15).filter((row) => /\d+ms/.test(row)).length, 1);
  press("backspace");
  rows(60, 15);
  press("end", "2");
  assert.match(rows(60, 15)[0], /1\/11/, "the first match");
  press("enter");
  assert.match(rows(60, 15).join("\n"), /1954ms/);
  press("escape", "escape");
  assert.match(rows(60, 15)[0], /3\/30/, "what was found stays selected");
  press("x");
  assert.match(rows(60, 15).join("\n"), /Nothing matches x\./);
  press("escape", "escape");
  assert.equal(record.closed.length, 1);
});

test("the cursor of an input method stands where the search is typed, and takes no cell", () => {
  const cursor = "\x1b_pi:c\x07";
  const options = { title: "Items", items: () => [], id: String, columns: [], empty: "", find: true };
  const { panel, press } = panelOf((views) => new List(views, options), { ...plainLook, cursor });
  press("测");
  const row = panel.draw(40, 10)[1];
  assert.ok(row.startsWith(`  / 测${cursor}▏`));
  assert.equal(cellWidth(row), 40);
});

test("a view that was opened from outside takes the place of the one that is open there", () => {
  const { panel, list, rows, press } = taskList();
  list.open("task-3");
  assert.equal(list.reading, "task-3");
  list.open("task-5");
  assert.match(rows(80, 24).join("\n"), /batch-5/);
  press("escape");
  assert.equal(panel.view, list);
  assert.equal(list.reading, undefined);
  assert.match(
    rows(80, 24).find((row) => row.startsWith("›")),
    /batch-5/,
  );
  list.open("unknown");
  assert.equal(panel.view, list);
});

test("fitting the footer after a search does not scan the same list again for each row of buttons", () => {
  const notes = Array.from({ length: 5000 }, (_, index) => `文档 ${index}`);
  let scans = 0;
  const { rows, press } = taskList({
    items: () => (scans++, notes),
    id: (note) => note,
    columns: [{ head: "Note", min: 8, cell: (note) => note }],
    find: true,
  });
  press("文", "档");
  scans = 0;
  const shown = rows(32, 10).join("\n");
  assert.match(shown, /1\/5000[^]*文档 0/);
  assert.ok(scans <= 3, `${scans} scans; at most the list and the actions before and after it`);
});

test("on a phone the pager stays a tap away before secondary actions", () => {
  const actions = [
    { key: "i", label: "info", rank: 2, run() {} },
    { key: "r", label: "refresh", rank: 5, run() {} },
  ];
  const reader = panelOf(() => new Reader(() => ({ title: "Log", body: TEXT, actions })));
  const list = taskList({ actions: () => [...actions, { key: "s", label: "stop", run() {} }] });
  for (const view of [reader, list]) {
    const first = view.rows(32, 10).join("\n");
    assert.match(first, /PgUp[^]*PgDn/);
    view.clickOn("PgDn", 32, 10);
    assert.notEqual(view.rows(32, 10).join("\n"), first);
  }
});

test("a long list can be gone through by taps alone, and an item can be selected without opening it", () => {
  for (const [columns, height] of [
    [32, 10],
    [40, 24],
    [120, 15],
  ]) {
    const { rows, clickOn, list, panel } = taskList();
    const seen = new Set();
    for (let page = 0; page < 30; page++) {
      const frame = rows(columns, height).join("\n");
      for (const [, item] of frame.matchAll(/batch-(\d+)/g)) seen.add(item);
      if (!frame.includes("PgDn")) clickOn("More", columns, height);
      clickOn("PgDn", columns, height);
    }
    assert.equal(seen.size, 30, `${columns}x${height}`);
    list.select("task-4");
    assert.match(rows(columns, height).join("\n"), /› .*batch-4\b/);
    assert.equal(panel.view, list);
    assert.equal(list.select("unknown"), undefined);
    assert.equal(list.selected.id, "task-4");
  }
});

test("a view with a use for Tab gets it once, and the focus stays where it is", () => {
  const pressed = [];
  const { panel, press } = panelOf(() => ({
    title: "Tabs",
    place: "",
    actions: [{ key: "x", label: "act", run: () => pressed.push("run") }],
    draw: () => [],
    press: (key) => pressed.push(key) > 0,
    scroll() {},
  }));
  panel.draw(40, 10);
  press("tab", "enter");
  assert.deepEqual(pressed, ["tab", "enter"]);
});

test("a view can have rows of its own in place of the title, of which a low screen gets one", () => {
  const clicked = [];
  const tabs = (rows) => Array.from({ length: rows }, (_, i) => new Line(" ").add(`tab ${i}`, () => clicked.push(i)));
  const { rows, clickOn } = panelOf(() => ({
    title: "Tabs",
    place: "",
    actions: [],
    bar: (_width, most) => tabs(most),
    draw: (_width, height) => Array.from({ length: height }, () => new Line("text")),
    press: () => false,
    scroll() {},
  }));
  assert.deepEqual(rows(60, 10).slice(0, 2), [" tab 0", "text"]);
  assert.deepEqual(rows(60, 24).slice(0, 5), [" tab 0", " tab 1", " tab 2", "", "text"]);
  assert.equal(rows(60, 24).length, 24);
  clickOn("tab 2", 60, 24);
  assert.deepEqual(clicked, [2]);
});

test("a screen to stay in is left by its own key, and Escape only leads back to it", () => {
  const record = { closed: 0 };
  const panel = new Panel({ look: plainLook, quit: "q", close: () => record.closed++, redraw() {} });
  const page = (title) => new Reader(() => ({ title, body: title }));
  panel.open(page("first"));
  assert.match(panel.draw(40, 10).at(-1), /q close/);
  panel.press("escape");
  panel.open(page("second"));
  assert.match(panel.draw(40, 10).at(-1), /Esc back/);
  panel.press("escape");
  panel.press("escape");
  assert.deepEqual([panel.view.title, record.closed], ["first", 0]);
  panel.press("q", "q");
  assert.equal(record.closed, 1);
});

test("rows side by side keep what can be clicked in each, and a section of a text can be folded by a tap", () => {
  const clicked = [];
  const act = (name) => () => clicked.push(name);
  const left = new Line("", act("left")).add("ab").add("cd", act("cd"));
  const line = new Line()
    .add(left)
    .add("  ")
    .add(new Line("right", act("right")));
  for (let column = 0; column < 12; column++) line.at(column)?.();
  assert.equal(line.text, "abcd  right");
  assert.deepEqual(clicked, ["left", "left", "cd", "cd", "right", "right", "right", "right", "right"]);

  let isOpen = false;
  const section = () => [new Line("Thinking", () => (isOpen = !isOpen)), ...(isOpen ? ["a thought"] : [])];
  const { rows, clickOn } = panelOf(() => new Reader(() => ({ title: "Turn", body: [section] })));
  clickOn("Thinking", 40, 10);
  assert.match(rows(40, 10).join("\n"), /Thinking\n {2}a thought/);
});
