import { WorkbookParts, withResults } from "./workbook-parts.mjs";
import { ZIP_LIMITS } from "./zip-reader.mjs";

const FORMULA_CELL = /<(\w+:)?c\b([^>]*)>\s*<\1f\b[^>]*?(?:\/>|>[^<]*<\/\1f>)\s*(?:<\1v\s*>([^<]*)<\/\1v>)?/g;
const UNSURE = /(?<![\w.])(?:CELL|INFO|REGEXTEST|REGEXEXTRACT|REGEXREPLACE)\(/i;
const UNAVAILABLE = new Set(["BLOCKED", "CYCLE", "ERROR", "CONNECT", "BUSY", "GETTING_DATA", "NAME"]);
const LIMITS = { formulas: 100_000, cells: 2_000_000, spill: 100_000 };

// XlsxWriter stores zero for every formula and requests a full recalculation. A zero among real answers stands.
function needed(sheets, recalculate) {
  let zero = false;
  let saved = false;
  for (const { xml } of sheets) {
    for (const [, , attributes, result] of xml.matchAll(FORMULA_CELL)) {
      const type = /\st="([^"]+)"/.exec(attributes)?.[1] ?? "n";
      if (type !== "str" && !result?.trim()) return "missing";
      if (type === "n" && result === "0") zero = true;
      else saved = true;
    }
  }
  if (recalculate && zero && !saved) return "placeholders";
}

function prepare({ book, cached, issues }, mode) {
  const blocked = new Set();
  for (const { code, sheet, cells = [] } of issues) {
    if (code === "noPrefix" || code === "externalLink") for (const address of cells) blocked.add(`${sheet}!${address}`);
  }
  for (const [index, { name, cells }] of book.sheets.entries()) {
    if (mode === "missing")
      for (const [address, { value }] of Object.entries(cached.sheets[index].cells)) {
        cells[address] = { value };
        blocked.delete(`${name}!${address}`);
      }
    for (const [address, cell] of Object.entries(cells)) {
      if (!cell.formula) continue;
      const place = `${name}!${address}`;
      if (UNSURE.test(cell.formula.replace(/"(?:[^"]|"")*"/g, ""))) blocked.add(place);
      // A held error, not a made-up value, travels to cells that depend on an unknown function or cycle.
      if (blocked.has(place)) cells[address] = { value: { error: "BLOCKED" } };
      else cell.held = { error: "BLOCKED" };
    }
  }
  return blocked;
}

export async function calculate(bytes, load) {
  const parts = await WorkbookParts.open(bytes);
  if (!parts) return;
  const own = await parts.sheets();
  const mode = needed(own, parts.asksForCalculation);
  if (!mode) return;

  const library = await load();
  const input = await library.readXlsx(bytes, { limits: ZIP_LIMITS });
  const blocked = prepare(input, mode);
  const now = new Date();
  const { sheets } = library.compute(input.book, {
    unknownFunctions: "held",
    clock: { now: new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString(), seed: 1 },
    display: false,
    limits: LIMITS,
  });
  let doubtful = 0;
  let example;
  for (const { cells, name } of sheets) {
    const part = own.find((sheet) => sheet.name === name);
    if (!part) continue;
    const found = [];
    for (const [address, { formula, spillOf, value }] of Object.entries(cells)) {
      const place = `${name}!${address}`;
      if (formula === undefined && !spillOf && !blocked.has(place)) continue;
      if (UNAVAILABLE.has(value?.error)) {
        if (spillOf) continue;
        found.push({
          address,
          value(source) {
            const text = `=${source || formula}`;
            doubtful++;
            example ??= `${place}: ${text.length > 90 ? text.slice(0, 90) + "…" : text}`;
            return text;
          },
        });
      } else found.push({ address, value: value?.error ? { error: library.errorText(value.error) } : value });
    }
    if (found.length) parts.change(part.path, withResults(part.xml, found));
  }
  await parts.clearCharts();
  const problems = example
    ? [`${doubtful} formula${doubtful === 1 ? "" : "s"} could not be calculated here, such as ${example}`]
    : [];
  return { bytes: await parts.write(library), doubtful, problems };
}
