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

/** The part of a run the user selected. */
function selectedPart(run, range) {
  const part = document.createRange();
  part.selectNodeContents(run);
  if (run.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset);
  if (run.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset);
  return part.toString();
}

/** Where a run stands: Word documents name its paragraph, slides only its shape and height. */
function placeOf({ dataset, style }) {
  if (dataset.sourcePath) return { block: dataset.sourceStoryInstance, path: JSON.parse(dataset.sourcePath) };
  return { block: dataset.shapeId, path: [style.top] };
}

function between(one, other) {
  if (!one || (one.block === other.block && String(one.path) === String(other.path))) return "";
  // A paragraph in a table is at [table, row, cell, paragraph].
  const row = ({ block, path }) => (path.length > 3 ? [block, ...path.slice(0, -2)].join() : undefined);
  const cell = ({ path }) => path.at(-2);
  return row(one) !== undefined && row(one) === row(other) && cell(one) !== cell(other) ? "\t" : "\n";
}

/** The selected words in the lines of the document. On its page every run stands alone, without the end of a paragraph. */
export function wordsText() {
  const selection = getSelection();
  if (!selection.rangeCount || selection.isCollapsed) return undefined;
  const range = selection.getRangeAt(0);
  let text = "";
  let last;
  for (const run of document.querySelectorAll("[data-ooxml-selection-run]")) {
    const part = range.intersectsNode(run) && selectedPart(run, range);
    if (!part) continue;
    const place = placeOf(run);
    text += between(last, place) + part;
    last = place;
  }
  return text || undefined;
}
