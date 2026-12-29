import { isNumeric } from "./numbers.mjs";
import { node } from "./view.mjs";

/** A longer word than this may be broken in a cell: a path would push all other columns out of the window. */
const LONG_WORD = /\S{25}/;

/** Tables in prose: no word and no number is broken, numbers end below each other, and only the table scrolls sideways. */
export function layTables(root) {
  for (const table of root.querySelectorAll("table")) {
    if (!table.parentElement.closest(".table-wrap")) {
      const wrap = node("div", "table-wrap");
      table.replaceWith(wrap);
      wrap.append(table);
    }
    const rows = [...table.rows].map((row) => [...row.cells]);
    const body = rows.filter((cells) => cells.some((cell) => cell.localName === "td"));
    for (const cell of rows.flat()) cell.classList.toggle("long", LONG_WORD.test(cell.textContent));
    // Cells over several columns stand elsewhere than their number says.
    if (rows.flat().some((cell) => cell.colSpan > 1 || cell.rowSpan > 1)) continue;
    const isTitled = body.length === rows.length && body.length > 1;
    const values = isTitled ? body.slice(1) : body;
    for (let column = 0; column < (rows[0]?.length ?? 0); column++) {
      const own = values.flatMap((cells) => cells[column] ?? []);
      if (own.some((cell) => cell.align || cell.style.textAlign)) continue;
      if (!isNumeric(own.map((cell) => cell.textContent))) continue;
      for (const cells of rows) cells[column]?.classList.add("numeric");
    }
  }
}
