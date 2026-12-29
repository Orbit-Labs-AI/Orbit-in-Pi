/**
 * The blocks of a grid: a cell, a row, a column, the rectangle between two cells, and all of it. Each is
 * `{ state, top, left, bottom, right }` as the grid counts; `state` says which sheet or order of rows that is about.
 */
export class CellBlocks {
  #grid;

  /**
   * A grid says how far it reaches in `bounds`, which cell lies at a point (at its edge without `row` or `col`, for the
   * column or the row that begins there), and where cells are drawn, what they are called and what they say.
   */
  constructor(grid) {
    this.#grid = grid;
  }

  at(point) {
    const hit = this.#grid.cellAt(point);
    return hit?.block ?? (hit && this.#area(hit.row, hit.col));
  }

  /** A drag that has left the cells is at the nearest one. */
  spot(point, from) {
    if (from?.element) return from;
    const hit = this.#grid.cellAt(point) ?? (from && this.#grid.cellAt(this.#inside(point)));
    if (hit?.block) return from ? undefined : hit.block;
    return hit && this.#area(hit.row, hit.col);
  }

  step(block, way) {
    if (block.element) return undefined;
    const { bottom, left, right, top } = block;
    const all = this.#grid.bounds;
    const [rows, columns] = [top === all.top && bottom === all.bottom, left === all.left && right === all.right];
    if (rows && columns) return way === "right" || way === "down" ? this.#area(top, left) : undefined;
    const [down, across] = [
      Number(way === "down") - Number(way === "up"),
      Number(way === "right") - Number(way === "left"),
    ];
    if (columns) {
      if (across) return across > 0 ? this.#area(top, left) : this.#area();
      return this.#area(top + down, undefined);
    }
    if (rows) {
      if (down) return down > 0 ? this.#area(top, left) : this.#area();
      return this.#area(undefined, left + across);
    }
    // Beyond the first cell lies its whole row, and above the first one the column.
    if (left + across < all.left) return this.#area(top, undefined);
    if (top + down < all.top) return this.#area(undefined, left);
    return this.#area((down > 0 ? bottom : top) + down, (across > 0 ? right : left) + across);
  }

  span(from, to) {
    return [
      {
        state: from.state,
        top: Math.min(from.top, to.top),
        left: Math.min(from.left, to.left),
        bottom: Math.max(from.bottom, to.bottom),
        right: Math.max(from.right, to.right),
      },
    ];
  }

  key({ bottom, element, left, right, state, top }) {
    return [state, element ?? "", top, left, bottom, right].join(":");
  }

  holds(outer, inner) {
    if (outer.element || inner.element || outer.state !== inner.state || this.key(outer) === this.key(inner))
      return false;
    const { bottom, left, right, top } = outer;
    return top <= inner.top && left <= inner.left && bottom >= inner.bottom && right >= inner.right;
  }

  name(block) {
    return this.#grid.nameOf(block);
  }

  rects(block) {
    const box = this.#grid.boxOf(block);
    return box && box.right > box.left && box.bottom > box.top ? [box] : [];
  }

  reveal({ bottom, left, right, top }) {
    const all = this.#grid.bounds;
    // Of a whole row the beginning stays where it is, and so does that of a column.
    this.#grid.bring(
      bottom === all.bottom ? undefined : top,
      right === all.right && left === all.left ? undefined : left,
    );
  }

  scroll(point, by) {
    this.#grid.scroll(point, by);
  }

  first() {
    return this.at(this.#inside({ x: 0, y: 0 }));
  }

  isGone(block) {
    return this.#grid.isGone(block);
  }

  quote(block) {
    const { anchor, place, text } = this.#grid.quoteOf(block) ?? {};
    return { text, what: place, anchor: anchor && JSON.parse(anchor) };
  }

  again({ anchor }) {
    const area = this.#grid.areaOf(JSON.parse(anchor));
    return area && { state: this.#grid.state, ...area };
  }

  #inside({ x, y }) {
    const { bottom, left, right, top } = this.#grid.area;
    const within = (at, from, to) => Math.max(from + 2, Math.min(at, to - 2));
    return { x: within(x, left, right), y: within(y, top, bottom) };
  }

  /** The cells of a row, of a column, or all of them, as far as they are in the grid. */
  #area(row, col) {
    const all = this.#grid.bounds;
    if (row < all.top || row > all.bottom || col < all.left || col > all.right) return undefined;
    return {
      state: this.#grid.state,
      top: row ?? all.top,
      left: col ?? all.left,
      bottom: row ?? all.bottom,
      right: col ?? all.right,
    };
  }
}
