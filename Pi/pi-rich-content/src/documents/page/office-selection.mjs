/** Cells the way spreadsheets exchange them: a line for each row and tabs between the columns. */
export function cellsText(cells) {
  const columns = cells.map(({ address }) => address.col);
  const [left, right] = [Math.min(...columns), Math.max(...columns)];
  const rows = new Map();
  for (const { address, displayText } of cells) {
    const row = rows.get(address.row) ?? Array(right - left + 1).fill("");
    row[address.col - left] = /[\t\n"]/.test(displayText) ? `"${displayText.replaceAll('"', '""')}"` : displayText;
    rows.set(address.row, row);
  }
  return [...rows]
    .sort(([one], [other]) => one - other)
    .map(([, row]) => row.join("\t"))
    .join("\n");
}

const columnName = (column) =>
  column > 0 ? columnName(Math.floor((column - 1) / 26)) + String.fromCharCode(65 + ((column - 1) % 26)) : "";

export function cornersOf(cells) {
  const [rows, columns] = [cells.map(({ address }) => address.row), cells.map(({ address }) => address.col)];
  return { top: Math.min(...rows), left: Math.min(...columns), bottom: Math.max(...rows), right: Math.max(...columns) };
}

/** What a spreadsheet calls the cells between two corners, such as `B2:C4`. */
export function rangeName({ top, left, bottom, right }) {
  const [from, to] = [columnName(left) + top, columnName(right) + bottom];
  return from === to ? from : `${from}:${to}`;
}

/** One box around two. */
export function around(one, other) {
  const [left, top] = [Math.min(one.left, other.left), Math.min(one.top, other.top)];
  const [right, bottom] = [Math.max(one.right, other.right), Math.max(one.bottom, other.bottom)];
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}
