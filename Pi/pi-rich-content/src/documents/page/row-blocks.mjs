/**
 * The blocks of a list of rows, such as code, a log or a tree: a row, what is folded under it, and all of them. Each is
 * `{ first, last }` in the numbers of the whole file, of which only a part may be loaded.
 */
export class RowBlocks {
  #list;

  /**
   * A list has its `rows`, each with the `end` of what is folded under it or belongs to it, and the `offset` of the first
   * one. A row that only goes on with another one names that as its `start`.
   */
  constructor(list) {
    this.#list = list;
  }

  /** A row stands for all that is folded under it. */
  at(point) {
    const index = this.#list.rowAt(point);
    if (index === undefined || !this.#says(index)) return undefined;
    return this.#from(this.#list.rows[index].start ?? index);
  }

  /** A drag that has left the rows is at the nearest one. */
  spot(point, from) {
    const index = this.#list.rowAt(point) ?? (from && this.#list.rowAt(this.#inside(point)));
    return index === undefined ? undefined : this.#block(index);
  }

  #inside({ x, y }) {
    const { bottom, left, right, top } = this.#list.root.getBoundingClientRect();
    const within = (at, from, to) => Math.max(from + 2, Math.min(at, to - 2));
    return { x: within(x, left, right), y: within(y, top, bottom) };
  }

  step({ first, last }, way) {
    const [top, bottom] = [first - this.#list.offset, last - this.#list.offset];
    if (way === "left") return this.#around(top, bottom);
    if (way === "right") return bottom > top ? this.#block(top) : undefined;
    const next = this.#beside(way === "up" ? top : bottom, way === "up" ? -1 : 1);
    if (next === undefined) return undefined;
    // From a whole to the next whole, and from a line to the next line.
    return bottom > top && way === "down" ? this.#from(next) : this.#block(next);
  }

  span(from, to) {
    return [{ first: Math.min(from.first, to.first), last: Math.max(from.last, to.last) }];
  }

  key({ first, last }) {
    return `${first}-${last}`;
  }

  holds(outer, inner) {
    return outer.first <= inner.first && outer.last >= inner.last && this.key(outer) !== this.key(inner);
  }

  part(_whole, spot) {
    return spot;
  }

  without(whole, other) {
    if (other.last < whole.first || other.first > whole.last) return [whole];
    const rest = [
      { first: whole.first, last: other.first - 1 },
      { first: other.last + 1, last: whole.last },
    ];
    return rest.filter(({ first, last }) => first <= last);
  }

  /** The rows as the list names and quotes a selection of them. */
  #ends({ first, last }) {
    const { offset, rows } = this.#list;
    const [a, b] = [first - offset, last - offset];
    return rows[a] && rows[b]
      ? [
          { index: a, offset: 0 },
          { index: b, offset: rows[b].text.length },
        ]
      : undefined;
  }

  name(block) {
    const ends = this.#ends(block);
    return ends ? (this.#list.nameOf(...ends) ?? "") : "";
  }

  rects({ first, last }) {
    const box = this.#list.boxOf(first - this.#list.offset, last - this.#list.offset);
    return box && box.bottom > box.top ? [box] : [];
  }

  reveal({ first, last }) {
    const { offset } = this.#list;
    this.#list.bring(last - offset);
    this.#list.bring(first - offset);
  }

  scroll(_point, by) {
    this.#list.root.scrollBy(0, by);
  }

  first() {
    return this.at(this.#inside({ x: 0, y: 0 }));
  }

  quote(block) {
    const [a, b] = this.#ends(block) ?? [];
    return a ? { rows: [a, b], text: this.#list.textOf?.(a.index, b.index), what: "" } : {};
  }

  /** The numbers of rows mean the same as long as the file is the same. */
  again({ anchor }) {
    const { first, last, part, revision } = JSON.parse(anchor);
    return part === "row" && revision === document.body.dataset.revision ? { first, last } : undefined;
  }

  #block(top, bottom = top) {
    const { offset } = this.#list;
    return { first: offset + top, last: offset + bottom };
  }

  #from(index) {
    return this.#block(index, this.#endOf(index));
  }

  /** The bracket that closes what a row opens stands below it, as far to the left as the row itself. */
  #endOf(index) {
    const { rows } = this.#list;
    const { end } = rows[index];
    if (!end) return index;
    const closes = /^\s*(?:[\])}]|end\b|<\/)/.test(rows[end + 1]?.text ?? "") && rows[end + 1].depth === undefined;
    return closes ? end + 1 : end;
  }

  #says(index) {
    return this.#list.rows[index].text.trim() !== "";
  }

  #beside(index, by) {
    const { rows } = this.#list;
    for (let i = index + by; i >= 0 && i < rows.length; i += by) if (this.#says(i)) return i;
    return undefined;
  }

  #around(top, bottom) {
    const { rows } = this.#list;
    for (let i = top; i >= 0; i--) {
      const end = this.#endOf(i);
      if (end >= bottom && (i < top || end > bottom)) return this.#block(i, end);
    }
    return top > 0 || bottom < rows.length - 1 ? this.#block(0, rows.length - 1) : undefined;
  }
}
