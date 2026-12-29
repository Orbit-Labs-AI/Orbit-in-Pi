import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { until } from "../../../../scripts/pi/testkit/wait.mjs";
import { documents } from "../support/documents.mjs";
import { database } from "../support/formats.mjs";
import { workbook } from "../support/ooxml.mjs";
import { answer, answerTo, mark, passageOf } from "../support/passages.mjs";

const cell = (name, text = name) => `<c r="${name}" t="inlineStr"><is><t>${text}</t></is></c>`;
/** A sheet that has a value only in these cells; no row stands for the others. */
const sheetWith = (...names) => {
  const rows = Map.groupBy(names, (name) => Number(/\d+/.exec(name)[0]));
  return workbook(
    [...rows].map(([row, cells]) => `<row r="${row}">${cells.map((name) => cell(name)).join("")}</row>`).join(""),
  );
};
const drawn = (f) =>
  until(
    () => f.evaluate("globalThis.documentView?.().rects?.({ sheet: 0, top: 1, left: 1, bottom: 1, right: 1 }).length"),
    "the sheet is drawn",
  );
const middleOf = (f, row, column) =>
  f.evaluate(`(() => {
    const [box] = documentView().rects({ sheet: 0, top: ${row}, left: ${column}, bottom: ${row}, right: ${column} });
    return [box.left + box.width / 2, box.top + box.height / 2];
  })()`);
/** What is quoted of the cells with this name, as if somebody had selected them. */
const cellsOf = (f, page, name) => answerTo(f, page, `documentView().cell("${name}")`);

test("a sheet names the cells that are selected, with blank ones and rows that are missing in the file", async (t) => {
  const f = documents(t);
  const page = await f.open(
    "orders.xlsx",
    sheetWith("A1", "B1", "C1", "B2", "C2", "B3", "C3", "A4", "B4", "C4", "B6", "C6"),
  );
  await drawn(f);
  await f.drag(page, await middleOf(f, 2, 1), await middleOf(f, 3, 3));
  const dragged = await answer(f, page);
  assert.deepEqual([dragged.source.place, dragged.text], ["Orders!A2:C3", "\tB2\tC2\n\tB3\tC3"]);
  for (const [name, text, place = `Orders!${name}`] of [
    ["B2", "B2"],
    ["A1:C6", "A1\tB1\tC1\n\tB2\tC2\n\tB3\tC3\nA4\tB4\tC4\n\t\t\n\tB6\tC6"],
    ["B5:B6", "\nB6"],
    ["C3:D4", "C3\t\nC4\t"],
    ["2:3", "\tB2\tC2\n\tB3\tC3"],
    ["B:B", "B1\nB2\nB3\nB4\n\nB6"],
    ["A1:Z60000", "A1\tB1\tC1\n\tB2\tC2\n\tB3\tC3\nA4\tB4\tC4\n\t\t\n\tB6\tC6"],
  ]) {
    const quote = await cellsOf(f, page, name);
    assert.deepEqual([quote.source.place, quote.text], [place, text], name);
    await f.evaluate('documentView().cell("E9")');
    await page.replies.reveal(passageOf(quote));
    await until(async () => (await f.evaluate("documentView().chosen()?.place")) === place, `back at ${name}`);
  }
  await f.evaluate('documentView().cell("E9:F10")');
  assert.equal(await page.replies.act("reply"), false, "blank cells say nothing");
});

test("several areas of a sheet are quoted each under its own name, and marked where they are", async (t) => {
  const f = documents(t);
  const page = await f.open("orders.xlsx", sheetWith("A1", "B1", "A2", "B2", "C2", "D4", "D5"));
  await drawn(f);
  // In a busy page what the first drag left to be done comes only when the second has begun.
  await f.evaluate(`(() => {
    const [later, cancel] = [setTimeout, clearTimeout].map((native) => native.bind(globalThis));
    let waiting;
    const run = () => { const { task } = waiting ?? {}; waiting = undefined; task?.(); };
    globalThis.setTimeout = (task, ms, ...rest) => {
      if (ms) return later(task, ms, ...rest);
      waiting = { task, id: later(run, 300) };
      return waiting.id;
    };
    globalThis.clearTimeout = (id) => { if (id === waiting?.id) waiting = undefined; cancel(id); };
    addEventListener("mousedown", run);
  })()`);
  await f.drag(page, await middleOf(f, 1, 1), await middleOf(f, 2, 2));
  const [from, to] = [await middleOf(f, 4, 4), await middleOf(f, 5, 4)];
  const add = ([x, y]) => ({ x, y, modifiers: 2 });
  await page.controls.press(add(from), { width: 8, height: 20 }, 1);
  await page.controls.move(add(to), 1);
  await page.controls.release(add(to), 1, true);
  const quote = await answer(f, page);
  assert.deepEqual([quote.source.place, quote.text], ["Orders!A1:B2,D4:D5", "A1:B2\nA1\tB1\nA2\tB2\n\nD4:D5\nD4\nD5"]);
  await mark(f, page, quote);
  assert.equal((await f.replies()).cells, 2);
  await f.evaluate('documentView().cell("C2")');
  await page.replies.reveal(passageOf(quote));
  await until(async () => (await f.evaluate("documentView().chosen()?.place")) === quote.source.place, "both areas");
});

test("a selection too large to be read says where it was cut, and one of far cells names each of them", async (t) => {
  const f = documents(t);
  const names = Array.from({ length: 4000 }, (_, row) => ["A", "B", "C"].map((column) => column + (row + 1))).flat();
  const large = await f.open("large.xlsx", sheetWith(...names));
  await drawn(f);
  await f.evaluate('documentView().cell("A1:C4000")');
  // Its first rows are there before the others.
  const { place, text } = await until(() => f.evaluate("documentView().chosen()"), "all of the sheet");
  assert.equal(place, "Orders!A1:C4000");
  assert.match(text, /\nA3333\tB3333\tC3333\nA3334\t\t\n\[… everything after A3334 is left out …\]$/);
  const quote = await answerTo(f, large, 'documentView().cell("A1:C4000")');
  assert.match(quote.text, /is left out …\]$/, "also when its middle is left out");
  const far = await f.open("far.xlsx", sheetWith("A1", "C7", "Z20000"));
  await drawn(f);
  assert.equal((await cellsOf(f, far, "A1:Z30000")).text, "A1: A1\nC7: C7\nZ20000: Z20000");
});

test("a sheet that is sorted and filtered keeps its row numbers, and a label leads from one view to the other", async (t) => {
  const f = documents(t);
  const page = await f.open("orders.xlsx", sheetWith("A2", "B2", "A3", "B3", "A6", "B6", "A9", "B9"));
  await drawn(f);
  const front = (layer) => until(async () => (await f.evaluate("documentView().layer ?? 'sheet'")) === layer, layer);
  const grid = await cellsOf(f, page, "A6:B6");
  await f.evaluate("documentView().parts()[0].go()");
  await front("table Orders");
  await mark(f, page, grid);
  assert.equal((await f.replies()).cells, 0);
  const row = await cellsOf(f, page, "B6");
  assert.deepEqual([row.text, row.source.place], ["B6", "Orders, row 6, column B2"]);
  const names = await cellsOf(f, page, "A2");
  assert.deepEqual([names.text, names.source.place], ["A2", "Orders, row 2, column A2"]);
  await f.click(page, 'input[aria-label="Filter rows"]');
  await f.type(page, "A9");
  await f.waitFor(".tools span", 'e.textContent.endsWith("1 row")');
  assert.equal((await cellsOf(f, page, "A9")).source.place, "Orders, row 9, column A2");
  assert.equal((await cellsOf(f, page, "A3")).source.place, "Orders, row 3, column A2", "a filter gives way");
  for (const [quote, layer] of [
    [grid, "sheet"],
    [row, "table Orders"],
    [grid, "sheet"],
  ]) {
    await page.replies.reveal(passageOf(quote));
    await front(layer);
    await until(async () => (await f.evaluate("documentView().chosen()?.text")) === quote.text, quote.source.place);
  }
  assert.deepEqual(await f.said("notice", 0), []);
});

test("a table counts its rows as its file does, and tells columns of the same name apart", async (t) => {
  const f = documents(t);
  database(
    join(f.directory, "shop.sqlite"),
    "CREATE TABLE goods (name TEXT, price INTEGER); INSERT INTO goods VALUES ('Book', 10), ('Pen', 3);",
  );
  for (const [name, source, from, to, place] of [
    ["body.csv", "Name,Value,Value,\nApple,123,456,7\nPear,8,9,10\n", "123", "123", "row 2, column Value (B)"],
    ["body.csv", undefined, "456", "456", "row 2, column Value (C)"],
    ["body.csv", undefined, "Apple", "7", "row 2, columns Name–D (no name)"],
    ["body.csv", undefined, "Name", "Pear", "rows 1–3, column Name"],
    ["shop.sqlite", undefined, "Book", "3", "goods, rows 1–2, columns name–price"],
    ["shop.sqlite", undefined, "name", "Book", "goods, column names and row 1, column name"],
  ]) {
    const page = await f.open(name, source);
    await f.waitFor('.row-list [data-col="0"]');
    await f.dragText(page, from, to, ".rows");
    assert.equal((await answer(f, page)).source.place, place);
  }
});

/** Numbers below a limit, the same ones for the same seed. */
const random = (state) => (limit) => Math.floor(((state = (state * 16807) % 2147483647) / 2147483647) * limit);
const letterOf = (column) =>
  column > 0 ? letterOf(Math.floor((column - 1) / 26)) + String.fromCharCode(65 + ((column - 1) % 26)) : "";
const written = (rows) =>
  rows
    .map((row) => row.map((text) => (/["\t]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text)).join("\t"))
    .join("\n");

test("whatever is selected of a sheet, its address read in the file gives the quoted text", async (t) => {
  const f = documents(t);
  const below = random(42);
  const names = Array.from({ length: 70 }, () => letterOf(1 + below(9)) + (1 + below(20)));
  const inOrder = [...new Set(names)].sort((one, other) => one.localeCompare(other, "en", { numeric: true }));
  await f.open("random.xlsx", sheetWith(...inOrder.sort((one, other) => /\d+/.exec(one)[0] - /\d+/.exec(other)[0])));
  await drawn(f);
  const areas = Array.from({ length: 200 }, () => {
    const [[left, right], [top, bottom]] = [10, 22].map((limit) =>
      [1 + below(limit), 1 + below(limit)].sort((one, other) => one - other),
    );
    return { top, left, bottom, right };
  });
  const nameOf = ({ top, left, bottom, right }) => `${letterOf(left)}${top}:${letterOf(right)}${bottom}`;
  const said = await f.evaluate(
    `${JSON.stringify(areas.map(nameOf))}.map((name) => (documentView().cell(name), documentView().chosen()))`,
  );
  for (const [i, area] of areas.entries()) {
    const { top, left, bottom, right } = area;
    const rows = Array.from({ length: bottom - top + 1 }, (_, row) =>
      Array.from({ length: right - left + 1 }, (_, column) => {
        const name = letterOf(left + column) + (top + row);
        return names.includes(name) ? name : "";
      }),
    );
    const [from, to] = nameOf(area).split(":");
    const place = `Orders!${from === to ? from : nameOf(area)}`;
    if (rows.flat().some(Boolean)) assert.deepEqual([said[i]?.place, said[i]?.text], [place, written(rows)]);
    else assert.equal(said[i], null);
  }
});

test("whatever is selected of a sorted and filtered table, the rows and columns it names have the quoted text", async (t) => {
  const f = documents(t);
  const below = random(7);
  const head = ["Name", "Value", "Value", "", "Rate", "Rate "];
  const rows = Array.from({ length: 25 }, () =>
    head.map(() => ["a" + below(4), String(below(30)), 'say "x"', ""][below(4)]),
  );
  const lines = [head, ...rows];
  const csv = lines.map((row) => row.map((text) => `"${text.replaceAll('"', '""')}"`).join(",")).join("\n");
  await f.open("random.csv", csv);
  await f.waitFor(".row-list > [data-index]");
  const wanted = Array.from({ length: 200 }, () => ({
    columns: [below(6), below(6)].sort((one, other) => one - other),
    filter: below(3) ? "" : "a" + below(4),
    sort: below(2) ? { i: below(6), direction: below(2) ? 1 : -1 } : undefined,
    from: below(26),
    count: 1 + below(8),
  }));
  const said =
    await f.evaluate(`${JSON.stringify(wanted)}.map(({ columns: [left, right], filter, sort, from, count }) => {
    const view = documentView();
    const choose = (ids) => view.choose({ table: "", ids, left, right, filter, sort });
    // No row has the first one, so the view is sorted and filtered as it is said.
    choose([-2]);
    const ids = [-1, ...view.rows.map(({ index }) => index)].slice(from, from + count);
    if (ids.length) choose(ids);
    return ids.length ? view.chosen() : null;
  })`);
  const columnOf = (name) => {
    const letter = /\(([A-Z])\)$|^([A-Z]) \(no name\)$/.exec(name)?.slice(1).find(Boolean);
    return letter ? letter.charCodeAt(0) - 65 : head.indexOf(name);
  };
  let compared = 0;
  for (const chosen of said.filter(Boolean)) {
    const [, numbers, names] = /^rows? (.*?), columns? (.*)$/.exec(chosen.place);
    const [first, last] = numbers.split("–").map(Number);
    const wantedLines = last
      ? Array.from({ length: last - first + 1 }, (_, i) => first + i)
      : numbers.split(", ").map(Number);
    const [left, right = left] = names.split("–").map(columnOf);
    assert.equal(chosen.text, written(wantedLines.map((line) => lines[line - 1].slice(left, right + 1))), chosen.place);
    compared++;
  }
  assert.ok(compared > 100, String(compared));
});

test("an entry of a tree has a path that leads to it and to no other", async (t) => {
  const f = documents(t);
  const json = {
    "a.b": "dotted",
    a: { b: "nested", "my key": "spaced", "": "blank" },
    list: ["first", { 0: "zero" }],
    'say "hi"': "quoted",
    名: "wide",
  };
  const xml = "<shop><book><title>One</title></book><book><title>Two</title></book><pen>Three</pen></shop>";
  for (const [name, source, entries] of [
    [
      "keys.json",
      JSON.stringify(json),
      [
        ["dotted", '$["a.b"]'],
        ["nested", "$.a.b"],
        ["spaced", '$.a["my key"]'],
        ["blank", '$.a[""]'],
        ["first", "$.list[0]"],
        ["zero", '$.list[1]["0"]'],
        ["quoted", '$["say \\"hi\\""]'],
        ["wide", "$.名"],
      ],
    ],
    [
      "shop.xml",
      xml,
      [
        ["One", "/shop/book[1]/title"],
        ["Two", "/shop/book[2]/title"],
        ["Three", "/shop/pen"],
      ],
    ],
    [
      "conf.yaml",
      "server:\n  port: 8080\n  hosts:\n    - alpha\n    - beta\n",
      [
        ["8080", "$.server.port"],
        ["beta", "$.server.hosts[1]"],
      ],
    ],
  ]) {
    const page = await f.open(name, source);
    await f.waitFor(".row-list .value");
    for (const [words, place] of entries) {
      await f.dragText(page, words);
      assert.equal((await answer(f, page)).source.place, place);
    }
    const [[from, first], [to, last]] = entries.slice(-2);
    await f.dragText(page, from, to);
    assert.equal((await answer(f, page)).source.place, `${first} to ${last}`);
  }
});
