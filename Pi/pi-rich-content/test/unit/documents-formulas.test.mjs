import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { calculated } from "../../src/documents/page/calculation.mjs";
import { calculate } from "../../src/documents/page/formulas.mjs";
import * as xlcalc from "../../vendor/xlcalc/xlcalc.mjs";
import { openpyxl, stored, workbook } from "../support/workbooks.mjs";

async function results(bytes) {
  const done = await calculate(bytes, () => xlcalc);
  const { cached } = await xlcalc.readXlsx(done.bytes);
  const cells = cached.sheets[0].cells;
  return {
    value: (address) => {
      const value = cells[address]?.value;
      return value?.error ? xlcalc.errorText(value.error) : value;
    },
    problems: done.problems,
  };
}

test("a workbook with saved answers never loads the calculator, even if it requests a refresh", async () => {
  const rows = [[stored("1+1", 77), stored("2+2", 0), stored('IF(FALSE,1,"")', "")]];
  for (const asks of [false, true]) {
    const file = workbook({ Sales: rows }, { asks });
    assert.equal(await calculate(file, () => assert.fail("loaded the calculator")), undefined);
  }
});

test("only missing answers are filled in and they use the saved values of dependencies", async () => {
  const rows = [[stored("1+1", 77), "=A1+1", "=B1+1"]];
  for (const asks of [false, true]) {
    const { value, problems } = await results(workbook({ Sales: rows }, { asks }));
    assert.deepEqual(problems, []);
    assert.deepEqual(["A1", "B1", "C1"].map(value), [77, 78, 79]);
  }
});

test("unknown functions and cycles keep their formulas, ordinary spreadsheet errors keep their values", async () => {
  const row = ["=localFn( 1, 2 )", "=2+A1", "=IFERROR(custom(1),5)", "=E1", "=D1", "=1/0", "=F1+1", '="CELL("'];
  const { value, problems } = await results(workbook({ Sales: [row] }));
  assert.deepEqual(["A1", "B1", "C1", "D1", "E1", "F1", "G1", "H1"].map(value), [
    ...row.slice(0, 5),
    "#DIV/0!",
    "#DIV/0!",
    "CELL(",
  ]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /5 formulas.*Sales!A1: =localFn\( 1, 2 \)/);
});

test("an oversized worksheet is declined before the calculator is loaded", async () => {
  const file = workbook({ Sales: [["=1+1"]] });
  const name = "xl/worksheets/sheet1.xml";
  const entries = xlcalc.readZipRecords(file);
  const text = await xlcalc.openZip(file).text(name);
  entries.set(name, { name, data: Buffer.from(text.padStart(17 * 1024 * 1024)) });
  const compressed = await xlcalc.writeZip([...entries.values()]);
  await assert.rejects(
    calculate(compressed, () => assert.fail("loaded the calculator")),
    /too large/,
  );
});

test("a calculation that stops responding is ended and leaves the original workbook available", async (t) => {
  const previous = globalThis.Worker;
  t.after(() => {
    if (previous) globalThis.Worker = previous;
    else delete globalThis.Worker;
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let ended = false;
  globalThis.Worker = class extends EventTarget {
    postMessage() {
      if (ended) assert.fail("started another worker for an oversized file");
    }
    terminate() {
      ended = true;
    }
  };
  const pending = calculated(new ArrayBuffer(64));
  t.mock.timers.runAll();
  const failed = await pending;
  assert.match(failed.problems.join(" "), /too long/);
  assert.equal(ended, true);
  assert.equal(failed.bytes, undefined);
  assert.match((await calculated(new ArrayBuffer(24 * 1024 * 1024))).problems.join(" "), /too large/);
});

test("the results in the rewritten workbook follow Excel arithmetic, references, dates and lookups", async () => {
  const cases = readFileSync(new URL("../support/excel-formulas.tsv", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => line.includes("\t"))
    .map((line) => line.split("\t"));
  const { value, problems } = await results(
    workbook(
      {
        Answers: cases.map(([formula]) => ["=" + formula]),
        Sales: [
          ["Region", "Product", "Qty", "Price"],
          ["East", "Apple", 5, 1.5],
          ["West", "apple", 3, 2],
          ["East", "Pear", 8, 3],
          ["North", "Apricot", 2, 5],
          ["East", '=""', 1, 6],
          ["West", null, 7, 1],
        ],
        Mixed: [[10], [20], [30], ["3"], [true], ["x"], [null], ["=1/0"]],
        Grades: [
          [0, "F"],
          [60, "D"],
          [70, "C"],
          [80, "B"],
          [90, "A"],
        ],
      },
      {
        // Newer Excel functions need a prefix, and TRANSPOSE over a range is an array formula.
        formula(address, text) {
          const xml = openpyxl(address, text.replace(/^XOR\(/, "_xlfn.XOR("));
          return text.includes("TRANSPOSE(") ? xml.replace("<f>", `<f t="array" ref="${address}">`) : xml;
        },
      },
    ),
  );
  const differences = [];
  for (const [index, [formula, answer]] of cases.entries()) {
    const actual = value("A" + (index + 1));
    const expected = JSON.parse(answer.replace(/^≈/, ""));
    if (actual === expected) continue;
    if (typeof actual === "number" && typeof expected === "number") {
      const tolerance = answer.startsWith("≈") ? 0.5 * 10 ** -answer.split(".")[1].length : 1e-10 * Math.abs(expected);
      if (Math.abs(actual - expected) <= tolerance) continue;
    }
    differences.push({ formula, answer, actual });
  }
  assert.deepEqual(differences, []);
  assert.deepEqual(problems, []);
});
