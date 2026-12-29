import assert from "node:assert/strict";
import test from "node:test";
import { cellWidth } from "../../src/layout/cells.ts";
import { fields, record, table } from "../../src/layout/columns.ts";
import { NAME, plainLook, WIDTHS } from "../support/layout.mjs";

const tasks = Array.from({ length: 12 }, (_, i) => ({
  name: i ? `${NAME} batch-task-${i}` : "build",
  time: ["22ms", "9s", "220h 26m"][i % 3],
  cost: `$${(i * 37.5).toFixed(2)}`,
  id: `bg_${String(i).padStart(3, "0")}ba008ec6922123456789`,
}));
const columns = [
  { head: "", cell: () => "●" },
  { head: "Task", min: 16, cell: (task) => task.name },
  { head: "Time", align: "right", cell: (task) => task.time },
  { head: "Cost", align: "right", cell: (task) => task.cost },
  { head: "ID", rank: 1, cell: (task) => task.id },
];
const endOf = (row, text) => cellWidth(row.slice(0, row.indexOf(text) + text.length));

test("numbers stay whole and end below each other and below their heads at every width", () => {
  for (const dense of [true, false])
    for (const width of [...WIDTHS, 24, 28, 36]) {
      const plan = table(columns, tasks, width, plainLook, dense);
      const ends = new Set();
      for (const task of tasks) {
        const rows = plan.rows(task);
        for (const row of rows) assert.ok(cellWidth(row) <= width, `${width}: ${row}`);
        const numbers = rows.find((row) => row.includes(task.cost));
        assert.ok(numbers.includes(task.time), `${width}: both numbers are whole`);
        ends.add(`${endOf(numbers, task.time)} ${endOf(numbers, task.cost)}`);
      }
      assert.deepEqual([...ends], [`${endOf(plan.head, "Time")} ${endOf(plan.head, "Cost")}`], `at ${width}`);
    }
});

test("a head that is longer than its column shows that something is missing", () => {
  const long = [{ head: "older turns, End: the latest", min: 8, cell: () => "text" }, columns[2]];
  for (const width of [18, 24, 60]) {
    const { head } = table(long, tasks, width, plainLook, true);
    assert.ok(cellWidth(head) <= width, `${width}: ${head}`);
    assert.match(head, width === 60 ? /^older turns, End: the latest +Time$/ : /^old.*….*st +Time$/);
  }
});

test("nothing is shortened as long as nobody asks for one row an item, however narrow it gets", () => {
  const rows = (width) => table(columns, tasks, width, plainLook).rows(tasks[1]);
  for (const width of [...WIDTHS, 14, 24, 28, 36])
    for (const task of tasks) {
      const text = table(columns, tasks, width, plainLook).rows(task).join("").replaceAll(" ", "");
      for (const value of [task.name, task.time, task.cost])
        assert.ok(text.includes(value.replaceAll(" ", "")), `${width}`);
    }
  assert.equal(rows(240).length, 1);
  assert.deepEqual(rows(80)[1], "         9s   $37.50  bg_001ba008ec6922123456789", "the values stand below the name");
});

test("a long list keeps to one row an item: the secondary column goes, then the name loses its middle", () => {
  const at = (width) => table(columns, tasks, width, plainLook, true);
  const rows = (width) => at(width).rows(tasks[1]).length;
  assert.match(at(120).head, /ID/);
  assert.doesNotMatch(at(80).head, /ID/, "it would take the room of the name");
  assert.deepEqual([240, 80, 44, 32, 14].map(rows), [1, 1, 1, 2, 5]);
  assert.match(at(32).rows(tasks[1])[0], /^● {2}报告.*….*task-1$/, "both ends of the name");
  assert.deepEqual(at(14).rows(tasks[0]), ["●  build", "   Time", "     22ms", "   Cost", "     $0.00"]);
  assert.equal(at(80).whole(tasks[0]), false, "its ID is not on show");
  assert.equal(at(240).whole(tasks[1]), true);
  assert.equal(at(44).whole(tasks[1]), false);
});

test("a bar gives up its room before a number or a name does", () => {
  const share = { name: "Weekly limit", part: 0.42 };
  const usage = [
    { head: "", min: 10, cell: ({ name }) => name },
    {
      head: "",
      fill: 20,
      min: 4,
      rank: 1,
      cell: ({ part }, width) => "█".repeat(Math.round(part * width)).padEnd(width, "░"),
    },
    { head: "", align: "right", cell: ({ part }) => `${part * 100}%` },
  ];
  const drawn = (width) => table(usage, [share], width, plainLook).rows(share);
  assert.deepEqual(drawn(60), ["Weekly limit  ████████░░░░░░░░░░░░  42%"]);
  assert.deepEqual(drawn(30), ["Weekly limit  █████░░░░░░  42%"]);
  assert.deepEqual(drawn(20), ["Weekly limit  42%"]);
  const long = { name: "The limit of a whole week", part: 0.42 };
  assert.match(table(usage, [long], 45, plainLook, true).rows(long)[0], /^The limit of a whole week {2}█+░+ {2}42%$/);
});

test("a text may take several rows before it is shortened, and says whether all of it is on show", () => {
  const post = { from: "worker", text: "The build passed. ".repeat(6).trim() };
  const posts = (lines) => [
    { head: "", cell: ({ from }) => from },
    { head: "", min: 10, lines, cell: ({ text }) => text },
  ];
  const three = table(posts(3), [post], 34, plainLook);
  assert.deepEqual(three.rows(post).length, 3);
  assert.equal(three.whole(post), false);
  const all = table(posts(Infinity), [post], 34, plainLook);
  assert.equal(all.whole(post), true);
  assert.equal(all.rows(post).join("").replaceAll(" ", ""), `worker${post.text.replaceAll(" ", "")}`);
});

test("the record of an item has every value in full, however narrow, and nothing a terminal would obey", () => {
  for (const width of [14, 32, 80]) {
    const rows = record(columns, { ...tasks[1], id: `${tasks[1].id}\x1b[2J` }, width, plainLook);
    const text = rows.join("").replaceAll(" ", "");
    for (const value of [tasks[1].name, tasks[1].time, tasks[1].id])
      assert.ok(text.includes(value.replaceAll(" ", "")), `${width}`);
    for (const row of rows) assert.ok(cellWidth(row) <= width && !row.includes("\x1b"), `${width}: ${row}`);
  }
  assert.deepEqual(
    fields(
      [
        ["Folder", "/a"],
        ["Log", "/b"],
      ],
      40,
      plainLook,
    ),
    ["Folder  /a", "Log     /b"],
  );
});

test("a name that is wider than the screen wraps like its value", () => {
  const command = "/agy orchestrator planner <model> [effort]";
  const rows = fields([[command, "Model of the planner"]], 30, plainLook);
  assert.deepEqual(rows, ["/agy orchestrator planner", "<model> [effort]", "  Model of the planner"]);
});

test("a long text costs no more to draw than what is shown of it", () => {
  let read = 0;
  const huge = { text: "0123456789 ".repeat(200_000) };
  const plan = table([{ head: "", min: 10, lines: 2, cell: (item) => (read++, item.text) }], [huge], 60, plainLook);
  const started = performance.now();
  assert.equal(plan.rows(huge).length, 2);
  assert.ok(read <= 4);
  assert.ok(performance.now() - started < 500, "2 MB are not wrapped for two rows");
});
