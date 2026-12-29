/** The last row and column of a sheet, to which whole columns and rows reach. */
const LAST = { row: 1_048_576, col: 16_384 };
/** So many places are written out, blank or not; of more, those that say something. */
const MAX_PLACES = 10_000;

export const columnName = (column) =>
  column > 0 ? columnName(Math.floor((column - 1) / 26)) + String.fromCharCode(65 + ((column - 1) % 26)) : "";

/** What a spreadsheet calls the cells between two corners, such as `B2:C4`, `3:5` or `B:B`. */
export function rangeName({ top, left, bottom, right }) {
  if (left === 1 && right === LAST.col) return `${top}:${bottom}`;
  if (top === 1 && bottom === LAST.row) return `${columnName(left)}:${columnName(right)}`;
  const [from, to] = [columnName(left) + top, columnName(right) + bottom];
  return from === to ? from : `${from}:${to}`;
}

/** Cells the way spreadsheets exchange them: a line for each row and tabs between the columns, blank ones too. */
export function cellsText({ top, left, bottom, right }, textAt) {
  const lines = [];
  for (let row = top; row <= bottom; row++) {
    const cells = [];
    for (let col = left; col <= right; col++) {
      const text = textAt(row, col) ?? "";
      cells.push(/[\t\r\n"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
    }
    lines.push(cells.join("\t"));
  }
  return lines.join("\n");
}

export const cutAfter = (name) => `[… everything after ${name} is left out …]`;

/** The corners of what is selected; `end` is the last row and column with something in them. */
function cornersOf({ kind, ...area }, end) {
  if (kind === "rows") return { top: area.firstRow, left: 1, bottom: area.lastRow, right: LAST.col };
  if (kind === "columns") return { top: 1, left: area.firstColumn, bottom: LAST.row, right: area.lastColumn };
  if (kind === "sheet") return { top: 1, left: 1, bottom: end.row, right: end.col };
  const { top, left, bottom, right } = area;
  return { top, left, bottom, right };
}

/** The cells of one area as text, up to the last one that says something where the area is larger than anybody reads. */
function areaText(area, cells) {
  const { top, left, bottom, right } = area;
  const own = cells.filter(({ row, col }) => row >= top && row <= bottom && col >= left && col <= right);
  const placesIn = (to) => (to.bottom - top + 1) * (to.right - left + 1);
  const used = own.reduce((most, { row, col }) => ({ row: Math.max(most.row, row), col: Math.max(most.col, col) }), {
    row: top,
    col: left,
  });
  const large = right === LAST.col || bottom === LAST.row || placesIn(area) > MAX_PLACES;
  const shown = large ? { top, left, bottom: used.row, right: used.col } : area;
  // Each cell by its name, where nearly all of the places between them are blank.
  if (placesIn(shown) > Math.max(MAX_PLACES, 10 * own.length))
    return own.map(({ row, col, text }) => `${columnName(col)}${row}: ${text}`).join("\n");
  const texts = new Map(own.map(({ row, col, text }) => [`${row}:${col}`, text]));
  return cellsText(shown, (row, col) => texts.get(`${row}:${col}`));
}

/**
 * What is selected of a sheet: its areas, and their text. Only cells with something in them are given, in the order of
 * their rows, and of a very large selection only the first ones.
 */
export function selectionOf({ cells, selection, truncated }) {
  const read = cells.map(({ address: { row, col }, displayText: text }) => ({ row, col, text }));
  const end = read.at(-1);
  if (!read.some(({ text }) => text.trim())) return undefined;
  const last = { row: end.row, col: Math.max(...read.map(({ col }) => col)) };
  const areas = selection.areas.map((area) => cornersOf(area, last));
  const parts = areas
    .filter(({ top }) => !truncated || top <= end.row)
    .map((area) => {
      const text = areaText(truncated ? { ...area, bottom: Math.min(area.bottom, end.row) } : area, read);
      return areas.length > 1 ? `${rangeName(area)}\n${text}` : text;
    });
  if (truncated) parts.push(cutAfter(columnName(end.col) + end.row));
  return { areas, text: parts.join(areas.length > 1 ? "\n\n" : "\n") };
}

/** One box around two. */
export function around(one, other) {
  const [left, top] = [Math.min(one.left, other.left), Math.min(one.top, other.top)];
  const [right, bottom] = [Math.max(one.right, other.right), Math.max(one.bottom, other.bottom)];
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}
