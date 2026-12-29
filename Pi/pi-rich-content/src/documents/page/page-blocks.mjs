/**
 * The blocks of a document made of pages or slides, of which only those in view are drawn: what lies on a page, a run of
 * that, also over several pages, a whole page, and on a page without any text a region. Each is `{ from, to }`, two places
 * `[page, item]`, or `{ page, region }`.
 */
export class PageBlocks {
  #pages;

  /**
   * `pages` says what they are called (`unit`), how many there are (`count`), which is drawn where (`elementOf`), and what
   * lies on one, in the order one reads it (`itemsOf`): each with its `kind`, its `box` in parts of the page, and its
   * `text` or `nodes`. Items of a table also have `cell`, their `[table, row, column]`.
   */
  constructor(pages) {
    this.#pages = pages;
  }

  at(point) {
    const hit = this.#hit(point);
    if (!hit) return undefined;
    return hit.item === undefined ? this.#page(hit.page) : this.#around(hit.page, hit.item, 3);
  }

  spot(point, from) {
    const hit = this.#hit(point, from);
    if (from?.region) return this.#region(from.page, point);
    if (!hit) return undefined;
    if (hit.item !== undefined) return this.#around(hit.page, hit.item, 3);
    return from || this.#pages.itemsOf(hit.page).some(({ kind }) => kind !== "picture")
      ? undefined
      : this.#region(hit.page, point);
  }

  step(block, way) {
    if (block.region) return way === "left" ? this.#page(block.page) : undefined;
    const { from, to } = block;
    const depth = this.#depthOf(block);
    if (way === "right" && depth === 0)
      return this.#pages.itemsOf(from[0]).length ? this.#around(from[0], 0, 1) : undefined;
    if (depth === 0) return way === "left" ? undefined : this.#page(from[0] + (way === "up" ? -1 : 1));
    const beside = depth === 4 && this.#cellBeside(from, way);
    if (beside) return beside;
    if (way === "left") return depth > 1 ? this.#around(...from, depth === 4 ? 2 : depth - 1) : this.#page(from[0]);
    if (way === "right")
      return depth === 1 && this.#itemAt(from).cell
        ? this.#around(...from, 2)
        : depth === 2
          ? this.#around(...from, 3)
          : undefined;
    const next = way === "up" ? this.#before(from) : this.#after(to);
    if (next) return this.#around(...next, depth);
    // What lies on a page that was never drawn is not known yet.
    const page = way === "up" ? from[0] - 1 : to[0] + 1;
    return this.#pages.isKnown(page) ? undefined : this.#page(page);
  }

  span(from, to) {
    if (from.region) {
      const [a, b] = [from.region, to.region];
      const region = [0, 1, 2, 3].map((i) => (i < 2 ? Math.min : Math.max)(a[i], b[i]));
      const small = region[2] - region[0] < 0.01 && region[3] - region[1] < 0.01;
      return [small ? this.#page(from.page) : { page: from.page, region }];
    }
    const [a, b] = isBefore(from.from, to.from) ? [from, to] : [to, from];
    // Over several rows of a table whole rows are meant, and over its end all of it.
    const [one, other] = [a, b].map(({ from: [page, item] }) => ({
      page,
      item,
      cell: this.#itemAt([page, item])?.cell,
    }));
    const [same, row] = [one.cell?.[0] === other.cell?.[0], one.cell?.[1] === other.cell?.[1]];
    const depth = !same ? 1 : row ? 3 : 2;
    return [{ from: this.#around(one.page, one.item, depth).from, to: this.#around(other.page, other.item, depth).to }];
  }

  key({ from, page, region, to }) {
    return region ? `${page}@${region.join()}` : `${from.join(".")}-${to.join(".")}`;
  }

  holds(outer, inner) {
    if (this.key(outer) === this.key(inner)) return false;
    if (outer.region) {
      const [a, b] = [outer.region, inner.region];
      return !!b && outer.page === inner.page && a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3];
    }
    if (inner.region) return outer.from[0] <= inner.page && outer.to[0] >= inner.page && this.#depthOf(outer) === 0;
    return !isBefore(inner.from, outer.from) && !isBefore(outer.to, inner.to);
  }

  part(whole, spot) {
    return whole.region || spot.region || this.#depthOf(whole) !== 1 || this.#itemAt(whole.from)?.cell ? whole : spot;
  }

  without(whole, other) {
    if (whole.region || other.region) return this.holds(whole, other) || this.holds(other, whole) ? [] : [whole];
    if (isBefore(other.to, whole.from) || isBefore(whole.to, other.from)) return [whole];
    // What is left may begin or end on a page that is not drawn yet.
    const [above, below] = [other.from[0] - 1, other.to[0] + 1];
    const last = this.#before(other.from) ?? (above >= 0 ? [above, Infinity] : undefined);
    const first = this.#after(other.to) ?? (below < this.#pages.count ? [below, 0] : undefined);
    return [
      ...(last && !isBefore(last, whole.from) ? [{ from: whole.from, to: last }] : []),
      ...(first && !isBefore(whole.to, first) ? [{ from: first, to: whole.to }] : []),
    ];
  }

  name(block) {
    const what = this.#whatIs(block);
    return [this.#where(block), what].filter(Boolean).join(" · ");
  }

  count(block) {
    return block.region || this.#depthOf(block) !== 1 || this.#itemAt(block.from).cell ? 1 : this.#items(block).length;
  }

  #where({ from, page = from[0], to = [page] }) {
    const { unit } = this.#pages;
    return to[0] > page ? `${unit}s ${page + 1}–${to[0] + 1}` : `${unit} ${page + 1}`;
  }

  #whatIs(block) {
    if (block.region) return "region";
    const depth = this.#depthOf(block);
    if (depth === 0) return "";
    const items = this.#items(block);
    const [first] = items;
    if (!first) return "";
    if (first.cell && depth > 1) return { 2: "row", 3: "cell", 4: "cell" }[depth];
    if (first.cell && first.cell[0] === items.at(-1).cell?.[0]) {
      const { from, to } = this.#around(...block.from, 1);
      if (from.join() === block.from.join() && to.join() === block.to.join()) return "table";
      const [rows, cells] = [2, 3].map((depth) => new Set(items.map(({ cell }) => cell.slice(0, depth).join())).size);
      return rows > 1 ? `${rows} rows` : `${cells} cells`;
    }
    if (items.length === 1) return first.title ? `${first.kind} “${first.title}”` : first.kind;
    const kinds = new Set(items.map(({ kind }) => kind));
    return `${items.length} ${kinds.size === 1 ? `${first.kind}s` : "blocks"}`;
  }

  rects({ from, page, region, to }) {
    if (region) return this.#boxIn(page, region);
    const boxes = [];
    for (let i = from[0]; i <= to[0]; i++) {
      if (!this.#pages.elementOf(i)) continue;
      const items = this.#pages.itemsOf(i);
      const own = items.slice(
        i === from[0] ? Math.max(0, from[1]) : 0,
        i === to[0] && to[1] < Infinity ? to[1] + 1 : undefined,
      );
      const whole = from[1] < 0 || !own.length;
      const box = whole ? [0, 0, 1, 1] : own.map((item) => item.box).reduce(around);
      boxes.push(...this.#boxIn(i, box));
    }
    return boxes;
  }

  /** A part of a page as a box in the window, as far as it is in view. */
  #boxIn(page, [x, y, right, bottom]) {
    const element = this.#pages.elementOf(page);
    if (!element) return [];
    const { height, left, top, width } = element.getBoundingClientRect();
    const area = this.#pages.scroller.getBoundingClientRect();
    const box = {
      left: Math.max(area.left, left + x * width),
      top: Math.max(area.top, top + y * height),
      right: Math.min(area.right, left + right * width),
      bottom: Math.min(area.bottom, top + bottom * height),
    };
    return box.right > box.left && box.bottom > box.top ? [box] : [];
  }

  air({ region }) {
    return region ? 0 : 4;
  }

  reveal({ from, page = from[0], region }) {
    const { scroller } = this.#pages;
    if (!this.#pages.elementOf(page)) return this.#pages.goTo(page);
    const { height, top } = this.#pages.elementOf(page).getBoundingClientRect();
    const box = region ?? (from[1] < 0 ? [0, 0, 1, 1] : this.#itemAt(from).box);
    const area = scroller.getBoundingClientRect();
    const [start, end] = [top + box[1] * height, top + box[3] * height];
    if (start < area.top + MARGIN) scroller.scrollBy(0, start - area.top - MARGIN);
    else if (end > area.bottom - MARGIN)
      scroller.scrollBy(0, Math.min(start - area.top - MARGIN, end - area.bottom + MARGIN));
    return undefined;
  }

  scroll(_point, by) {
    this.#pages.scroller.scrollBy(0, by);
  }

  isGone() {
    return false;
  }

  quote(block) {
    const what = this.#whatIs(block);
    const place = [this.#where(block), what].filter(Boolean).join(", ");
    const anchor = { at: block };
    if (block.region) {
      const parts = block.region.map((at) => Math.round(at * 1000) / 10);
      return {
        text: `[from ${parts[0]} % and ${parts[1]} % to ${parts[2]} % and ${parts[3]} % of the ${this.#pages.unit}]`,
        what: place,
        anchor,
      };
    }
    const items = this.#items(block);
    const range = block.to[0] === block.from[0] && rangeOf(items);
    if (range && items[0].text === undefined) return { range, what };
    const texts = items.map((item) => item.text ?? textOf(item));
    // One can get past a page before it is drawn. The model finds it in the file.
    const { count, unit } = this.#pages;
    for (let page = block.from[0]; page <= Math.min(block.to[0], count - 1); page++)
      if (!this.#pages.isKnown(page)) texts.push(`[${unit} ${page + 1} was not drawn yet: its text is missing here]`);
    const text = texts.filter(Boolean).join("\n\n");
    return range ? { range, what, text } : { text: text || `[${place}, without text]`, what: place, anchor };
  }

  /** The file has to be the same: what lies where says nothing about another one. */
  again({ anchor }) {
    const { at, revision } = JSON.parse(anchor);
    return revision === document.body.dataset.revision ? at : undefined;
  }

  #page(page) {
    return page >= 0 && page < this.#pages.count ? { from: [page, -1], to: [page, Infinity] } : undefined;
  }

  #region(page, point) {
    const { height, left, top, width } = this.#pages.elementOf(page).getBoundingClientRect();
    const within = (at) => Math.max(0, Math.min(1, at));
    const [x, y] = [within((point.x - left) / width), within((point.y - top) / height)];
    return { page, region: [x, y, x, y] };
  }

  /**
   * The page at a point and the smallest item there, or the one it stands nearest to: a box is only as large as its words,
   * and between them nobody means the whole page. That is what the margins stand for, and on a slide all that is empty.
   */
  #hit({ x, y }, from) {
    const page = this.#pages.pageAt({ x, y });
    if (page === undefined) return undefined;
    const { height, left, top, width } = this.#pages.elementOf(page).getBoundingClientRect();
    const items = this.#pages.itemsOf(page);
    const [px, py] = [(x - left) / width, (y - top) / height];
    const awayFrom = ([x0, y0, x1, y1], down = 1) =>
      Math.hypot(beyond(px, x0, x1) * width, beyond(py, y0, y1) * height * down);
    const among = this.#pages.unit === "page" && items.length && !awayFrom(items.map(({ box }) => box).reduce(around));
    let [best, distance] = [undefined, from || among ? Infinity : NEAR];
    for (const [i, { box }] of items.entries()) {
      const size = (box[2] - box[0]) * (box[3] - box[1]);
      const away = awayFrom(box, among ? LINE : 1) || size - 1;
      if (away <= distance) [best, distance] = [i, away];
    }
    if (best === undefined) return from ? undefined : { page };
    return { page, item: distance > 0 && items[best].cell ? cellAt(items, items[best].cell[0], px, py) : best };
  }

  #itemAt([page, item]) {
    return this.#pages.itemsOf(page)[item];
  }

  #items({ from, to }) {
    const items = [];
    for (let page = from[0]; page <= to[0]; page++) {
      const all = this.#pages.itemsOf(page);
      items.push(
        ...all.slice(
          page === from[0] ? Math.max(0, from[1]) : 0,
          page === to[0] && to[1] < Infinity ? to[1] + 1 : undefined,
        ),
      );
    }
    return items;
  }

  /** A block at a depth: 1 a whole table or an item by itself, 2 a row, 3 a cell. */
  #around(page, item, depth) {
    const items = this.#pages.itemsOf(page);
    const { cell } = items[item] ?? {};
    if (!cell) return { from: [page, item], to: [page, item] };
    const same = (other) => other?.cell && cell.slice(0, depth).every((part, i) => part === other.cell[i]);
    let [first, last] = [item, item];
    while (same(items[first - 1])) first--;
    while (same(items[last + 1])) last++;
    return { from: [page, first], to: [page, last] };
  }

  /** 0 for a page, 4 for a cell that is as large as its row. */
  #depthOf({ from, to }) {
    if (from[1] < 0) return 0;
    if (from[0] !== to[0] || !this.#itemAt(from)?.cell) return 1;
    const end = (depth) =>
      this.#around(...from, depth).to.join() === to.join() && this.#around(...from, depth).from.join() === from.join();
    return end(3) ? 4 : end(2) ? 2 : 1;
  }

  #cellBeside([page, item], way) {
    const items = this.#pages.itemsOf(page);
    const [table, row, column] = items[item].cell;
    const [down, across] = [
      Number(way === "down") - Number(way === "up"),
      Number(way === "right") - Number(way === "left"),
    ];
    const next = items.findIndex(
      ({ cell }) => cell?.[0] === table && cell[1] === row + down && cell[2] === column + across,
    );
    return next < 0 ? undefined : this.#around(page, next, 3);
  }

  #after([page, item]) {
    if (item + 1 < this.#pages.itemsOf(page).length) return [page, item + 1];
    for (let next = page + 1; next < this.#pages.count && this.#pages.isKnown(next); next++)
      if (this.#pages.itemsOf(next).length) return [next, 0];
    return undefined;
  }

  #before([page, item]) {
    if (item > 0) return [page, item - 1];
    for (let last = page - 1; last >= 0 && this.#pages.isKnown(last); last--) {
      const { length } = this.#pages.itemsOf(last);
      if (length) return [last, length - 1];
    }
    return undefined;
  }
}

/** So far beside an item one still means it, in pixels. */
const NEAR = 10;
/** Beside words one means what stands at the same height: so many times farther counts what lies above or below. */
const LINE = 5;
const MARGIN = 12;

const isBefore = (one, other) => one[0] < other[0] || (one[0] === other[0] && one[1] < other[1]);
const around = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
const textOf = ({ nodes = [] }) => nodes.map(({ textContent }) => textContent).join("");
/** How far a place lies outside a stretch. */
const beyond = (at, start, end) => Math.max(start - at, 0, at - end);

/** The cell of a table at a place its words don't reach: in the row at that height, the one whose column is nearest. */
function cellAt(items, table, x, y) {
  const cells = items.filter(({ cell }) => cell?.[0] === table);
  const nearest = (part, at, low, high) => {
    const stretches = new Map();
    for (const { box, cell } of cells) {
      const [start, end] = stretches.get(cell[part]) ?? [Infinity, -Infinity];
      stretches.set(cell[part], [Math.min(start, box[low]), Math.max(end, box[high])]);
    }
    return [...stretches].reduce((a, b) => (beyond(at, ...b[1]) < beyond(at, ...a[1]) ? b : a))[0];
  };
  const [row, column] = [nearest(1, y, 1, 3), nearest(2, x, 0, 2)];
  // An empty cell has no words and so no item.
  const far = ({ cell }) => Math.abs(cell[2] - column);
  return items.indexOf(cells.filter(({ cell }) => cell[1] === row).reduce((a, b) => (far(b) < far(a) ? b : a)));
}

/** The text of items that are drawn, for passages.js. */
function rangeOf(items) {
  const nodes = items.flatMap((item) => item.nodes ?? []);
  if (!nodes.length || items.some((item) => !item.nodes?.length) || !nodes.every(({ isConnected }) => isConnected))
    return undefined;
  const range = new Range();
  range.setStartBefore(nodes[0]);
  range.setEndAfter(nodes.at(-1));
  return range;
}
