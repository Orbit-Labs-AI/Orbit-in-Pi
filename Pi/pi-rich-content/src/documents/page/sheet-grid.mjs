import { rangeName, selectionOf } from "./office-selection.mjs";

/** The most cells that are read for one answer. */
const MAX_CELLS = 10_000;
/** English Metric Units, in which a drawing says how far it stands from the corner of its cell. */
const EMU_PER_PX = 9525;
/** The names of rows and columns are about so wide and so high, in pixels at the size 1. */
const HEADERS = { width: 50, height: 22 };

/** A sheet of a workbook as a grid of cells with drawings over them, for CellBlocks. */
export class SheetGrid {
  #now;
  #stage;
  /** The contents of a sheet: undefined until they were asked for, and null until they are there. */
  #sheets = new Map();

  /** `now` gives the viewer and the book: a workbook gets new ones once its formulas are calculated. */
  constructor(now, stage) {
    this.#now = now;
    this.#stage = stage;
    void this.#sheet;
  }

  get state() {
    return this.#now().viewer.sheetIndex;
  }

  get #sheet() {
    const { book } = this.#now();
    const { state } = this;
    const known = this.#sheets.get(state);
    if (known?.book === book) return known.sheet;
    const entry = { book, sheet: undefined };
    this.#sheets.set(state, entry);
    book.sheet(state).then(
      (sheet) => (entry.sheet = sheet),
      () => this.#sheets.delete(state),
    );
    return undefined;
  }

  /** As far as something is written: a row or column goes no further. */
  get bounds() {
    let [bottom, right] = [1, 1];
    for (const { cells, index } of this.#sheet?.rows ?? []) {
      if (!cells.length) continue;
      bottom = Math.max(bottom, index);
      right = Math.max(right, cells.at(-1).col);
    }
    return { top: 1, left: 1, bottom, right };
  }

  get area() {
    const { bottom, left, right, top } = this.#stage.getBoundingClientRect();
    const scale = this.#now().viewer.getScale();
    return {
      left: left + HEADERS.width * scale,
      top: top + HEADERS.height * scale,
      right: right - 16,
      bottom: bottom - 40,
    };
  }

  cellAt(point) {
    const { x, y } = point;
    const { viewer } = this.#now();
    if (!this.#sheet || !this.#stage.contains(document.elementFromPoint(x, y))) return undefined;
    const drawing = this.#drawings.findLast(
      ({ box }) => x >= box.left && x < box.right && y >= box.top && y < box.bottom,
    );
    if (drawing) return { block: { state: this.state, element: drawing.name } };
    const cell = viewer.getCellAt(x, y);
    if (cell) return this.#within(cell);
    // Beside the cells stand the names of rows and columns, which stand for all of these.
    const { left, top } = this.area;
    const row = x < left && viewer.getCellAt(left + 4, y)?.row;
    const col = y < top && viewer.getCellAt(x, top + 4)?.col;
    if (row) return this.#within({ row });
    if (col) return this.#within({ col });
    return x < left && y < top ? {} : undefined;
  }

  #within({ row, col }) {
    const { bottom, right } = this.bounds;
    return row > bottom || col > right ? undefined : { row, col };
  }

  #cellBox(row, col) {
    const { x, y } = this.#stage.getBoundingClientRect();
    const cell = this.#now().viewer.getCellViewportRect({ row, col });
    return (
      cell && { left: x + cell.x, top: y + cell.y, right: x + cell.x + cell.width, bottom: y + cell.y + cell.height }
    );
  }

  get #drawings() {
    const { charts = [], images = [] } = this.#sheet ?? {};
    const scale = this.#now().viewer.getScale() / EMU_PER_PX;
    const boxOf = ({ fromCol, fromColOff, fromRow, fromRowOff, toCol, toColOff, toRow, toRowOff }) => {
      const [from, to] = [this.#cellBox(fromRow + 1, fromCol + 1), this.#cellBox(toRow + 1, toCol + 1)];
      return (
        from &&
        to && {
          left: from.left + fromColOff * scale,
          top: from.top + fromRowOff * scale,
          right: to.left + toColOff * scale,
          bottom: to.top + toRowOff * scale,
        }
      );
    };
    const named = (kind) => (anchor, i) => ({ anchor, box: boxOf(anchor), kind, name: `${kind} ${i + 1}` });
    return [...charts.map(named("chart")), ...images.map(named("picture"))].filter(({ box }) => box);
  }

  boxOf({ bottom, element, left, right, state, top }) {
    if (state !== this.state) return undefined;
    const { area } = this;
    const [first, last] = element
      ? Array(2).fill(this.#drawings.find(({ name }) => name === element)?.box)
      : [this.#cellBox(top, left), this.#cellBox(bottom, right)];
    return (
      first &&
      last && {
        left: Math.max(area.left, first.left),
        top: Math.max(area.top, first.top),
        right: Math.min(area.right, last.right),
        bottom: Math.min(area.bottom, last.bottom),
      }
    );
  }

  nameOf(block) {
    const { bottom, element, left, right, state, top } = block;
    const sheet = this.#now().viewer.sheetNames[state];
    if (element) return `${sheet} · ${this.#titleOf(element)}`;
    const all = this.bounds;
    const [rows, columns] = [top === 1 && bottom === all.bottom, left === 1 && right === all.right];
    if (rows && columns) return `${sheet} · all cells`;
    const kind = rows ? "column " : columns ? "row " : "";
    return `${sheet} · ${kind}${rangeName(block)}`;
  }

  #titleOf(name) {
    const { anchor, kind } = this.#drawings.find((drawing) => drawing.name === name) ?? {};
    const title = anchor?.chart?.title;
    return title ? `${kind} “${title.replace(/\s+/g, " ").trim()}”` : name;
  }

  quoteOf(block) {
    const { bottom, element, left, right, state, top } = block;
    const sheet = this.#sheet;
    if (!sheet) return undefined;
    if (element) {
      const { anchor } = this.#drawings.find(({ name }) => name === element) ?? {};
      if (!anchor) return undefined;
      const cells = rangeName({
        top: anchor.fromRow + 1,
        left: anchor.fromCol + 1,
        bottom: anchor.toRow + 1,
        right: anchor.toCol + 1,
      });
      return {
        text: anchor.chart ? chartText(anchor.chart) : `[picture over ${cells}]`,
        place: `${sheet.name}, ${this.#titleOf(element)} over ${cells}`,
        anchor: JSON.stringify({ sheet: state, element }),
      };
    }
    const cells = [];
    for (const { cells: own, hidden, index } of sheet.rows) {
      if (index < top || index > bottom || hidden) continue;
      for (const cell of own)
        if (cell.col >= left && cell.col <= right)
          cells.push({ address: { row: index, col: cell.col }, displayText: this.#now().book.cellText(sheet, cell) });
      if (cells.length > MAX_CELLS) break;
    }
    const area = { top, left, bottom, right };
    const selection = { areas: [{ kind: "cells", ...area }] };
    const truncated = cells.length > MAX_CELLS;
    const said = cells.length ? selectionOf({ cells: cells.slice(0, MAX_CELLS), selection, truncated }) : undefined;
    return (
      said && {
        text: said.text,
        place: `${sheet.name}!${rangeName(area)}`,
        anchor: JSON.stringify({ sheet: state, ...area }),
      }
    );
  }

  bring(row, col) {
    const { left, top } = this.bounds;
    const cell = { top: row ?? top, left: col ?? left };
    void this.#now().viewer.scrollToCell(rangeName({ ...cell, bottom: cell.top, right: cell.left }), {
      align: "nearest",
    });
  }

  scroll(_point, by) {
    const { viewer } = this.#now();
    const { x, y } = viewer.getViewportOffset();
    void viewer.setViewportOffset({ x, y: Math.max(0, y + by) });
  }

  isGone() {
    return false;
  }

  areaOf({ bottom, element, left, right, sheet, top }) {
    if (sheet !== this.state) return undefined;
    return element ? { element } : { top, left, bottom, right };
  }
}

/** What a chart shows, as a table. */
function chartText({ categories = [], series = [], title }) {
  const names = series.map(({ name }, i) => name || `Series ${i + 1}`);
  const rows = Array.from(
    { length: Math.max(categories.length, ...series.map(({ values = [] }) => values.length)) },
    (_, i) => [categories[i] ?? i + 1, ...series.map(({ values = [] }) => values[i] ?? "")].join("\t"),
  );
  return [title, ["", ...names].join("\t"), ...rows].filter(Boolean).join("\n");
}
