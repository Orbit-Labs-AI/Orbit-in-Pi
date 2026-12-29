import { RowBlocks } from "./row-blocks.mjs";
import { linesFor, Stack } from "./row-lines.mjs";
import { node, View, style } from "./view.mjs";

await style("rows.css");

export const linesName = (first, last) => (last > first ? `lines ${first}–${last}` : `line ${first}`);

/** The room beside a line for the sign that folds it, in digits, and for the edges of its text and the scroll bar. */
const FOLD = 3.5;
const EDGES = 3;
const LEAST = 8;
const ruler = document.createElement("canvas").getContext("2d");

/** In a stacked patch the first side of a line can be hidden. */
const firstValue = (row) => [...row.querySelectorAll(".value")].find((part) => part.offsetWidth) ?? row;

/**
 * Lists keep only the visible rows and a small margin in Chrome. A long line takes as many lines as it needs, which can be
 * told from its length: the letters are of one width, and it may break anywhere. Indices refer to the unfolded source.
 */
export class Rows extends View {
  unit = "Line";
  rows = [];
  shown = [];
  folded = new Set();
  offset = 0;
  lineHeight = 24;
  #height = 24;
  #first = -1;
  #last = -1;
  #top;
  #hit;
  #list = node("div", "row-list");
  /** Whether its number stands before each line. */
  isNumbered = true;
  #room = 0;
  #stack = new Stack(0);
  #observer = new ResizeObserver(() => (this.#measure() === this.#room ? this.#draw() : this.resize()));
  #anchor;
  #focus;
  #all = false;
  #blocks;

  constructor(stage, options) {
    super(stage, options);
    this.root.classList.add("rows");
    this.root.append(this.#list);
    if (!this.cell) {
      this.#list.addEventListener("pointerdown", (event) => {
        this.#all = false;
        this.#anchor = event.button === 0 && !event.target.closest("button") ? this.#point(event) : undefined;
        this.#focus = undefined;
      });
      this.#list.addEventListener("pointermove", (event) => {
        if (this.#anchor && event.buttons === 1) this.#focus = this.#point(event) ?? this.#focus;
      });
      this.#list.addEventListener("pointerup", (event) => {
        if (this.#anchor) this.#focus = this.#point(event) ?? this.#focus;
      });
      this.root.addEventListener("keydown", (event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
          event.preventDefault();
          this.#all = true;
          getSelection().selectAllChildren(this.#list);
        }
      });
    }
    this.root.addEventListener("scroll", () => this.#draw());
    this.#observer.observe(this.root);
  }

  dispose() {
    this.#observer.disconnect();
  }

  get place() {
    return { at: this.offset + (this.shown[this.#top] ?? 0) + 1, of: this.offset + this.rows.length };
  }

  reset(rows) {
    this.rows = rows;
    this.#anchor = this.#focus = undefined;
    this.#all = false;
    this.folded.clear();
    this.hits = [];
    this.current = -1;
    this.matches = undefined;
    this.#hit = undefined;
    const query = this.query;
    this.query = "";
    this.#layout();
    this.root.scrollTop = 0;
    if (query) this.find(query, false);
    this.changed();
  }

  #layout() {
    const shown = [];
    for (let i = 0; i < this.rows.length; i++) {
      shown.push(i);
      if (this.folded.has(i)) i = this.rows[i].end;
    }
    this.shown = shown;
    this.resize();
  }

  resize() {
    const top = this.#top ?? 0;
    this.#height = Math.round(this.lineHeight * this.scale);
    this.root.style.setProperty("--row", this.#height + "px");
    this.root.style.fontSize = 13 * this.scale + "px";
    this.#room = this.#measure();
    this.root.style.setProperty("--room", this.#room);
    const count = this.#room && this.lineCounter(this.#room);
    this.#stack = new Stack(this.shown.length, count && ((position) => count(this.rows[this.shown[position]])));
    this.#list.style.height = this.#stack.above(this.shown.length) * this.#height + "px";
    this.root.scrollTop = this.#stack.above(top) * this.#height;
    this.redraw();
  }

  /** The digits a line has room for; 0 where rows are no text to wrap. */
  get room() {
    return this.#room;
  }

  #measure() {
    if (this.cell) return 0;
    const digits = this.isNumbered ? String(this.offset + this.rows.length).length + FOLD : 0;
    this.root.style.setProperty("--digits", digits);
    const { fontFamily, fontSize } = getComputedStyle(this.root);
    ruler.font = `${fontSize} ${fontFamily}`;
    const { width } = ruler.measureText("0".repeat(100));
    return Math.max(LEAST, Math.floor((this.root.clientWidth * 100) / width - digits - EDGES));
  }

  /** Set the columns once per width, then count lines without touching the page. */
  lineCounter(room) {
    return ({ text }) => linesFor(text, room);
  }

  redraw() {
    this.#first = -1;
    this.#draw();
  }

  #draw() {
    const { clientHeight, scrollTop } = this.root;
    const top = this.#stack.at(Math.floor(scrollTop / this.#height));
    if (top !== this.#top) {
      this.#top = top;
      this.changed();
    }
    const first = Math.max(0, top - 6);
    const last = Math.min(this.shown.length, this.#stack.at(Math.ceil((scrollTop + clientHeight) / this.#height)) + 6);
    if (first === this.#first && last === this.#last) return;
    const list = this.#list;
    if (this.#first === -1 || first >= this.#last || last <= this.#first) {
      list.replaceChildren();
      this.#first = first;
      this.#last = first;
    }
    while (this.#first < first) {
      list.firstChild.remove();
      this.#first++;
    }
    while (this.#last > last) {
      list.lastChild.remove();
      this.#last--;
    }
    while (this.#first > first) list.prepend(this.#row(--this.#first));
    while (this.#last < last) list.append(this.#row(this.#last++));
    list.style.paddingTop = this.#stack.above(first) * this.#height + "px";
  }

  #row(position) {
    const i = this.shown[position];
    const item = this.rows[i];
    const row = node("div", "record");
    row.dataset.index = i;
    row.style.setProperty("--lines", this.#stack.above(position + 1) - this.#stack.above(position));
    row.classList.toggle("match", this.#hit === i);
    if (!this.cell) {
      const label = node("span", "number", String(this.offset + i + 1));
      if (item.end > i) {
        const button = node("button", "fold", this.folded.has(i) ? "▸" : "▾");
        button.ariaExpanded = String(!this.folded.has(i));
        button.title = this.folded.has(i) ? "Expand" : "Collapse";
        button.onclick = () => {
          if (!this.folded.delete(i)) this.folded.add(i);
          this.#layout();
        };
        label.append(button);
      }
      row.append(label);
    }
    this.render(row, item, i);
    return row;
  }

  goTo(line) {
    const i = line - this.offset - 1;
    if (i < 0 || i >= this.rows.length) return;
    let expand = false;
    for (const index of this.folded)
      if (index < i && this.rows[index].end >= i) {
        this.folded.delete(index);
        expand = true;
      }
    if (expand) this.#layout();
    this.#hit = i;
    this.root.scrollTop = this.#stack.above(this.shown.indexOf(i)) * this.#height;
    this.redraw();
  }

  /** What one can choose here as a whole, see block-set.d.mts. */
  get blocks() {
    return (this.#blocks ??= new RowBlocks(this));
  }

  /** The number in `rows` of the row at a place of the window. */
  rowAt({ x, y }) {
    const row = document.elementFromPoint(x, y)?.closest(".row-list > [data-index]");
    return row && this.#list.contains(row) ? Number(row.dataset.index) : undefined;
  }

  /** One box around those of these rows that are drawn, without their numbers. */
  boxOf(first, last) {
    const drawn = [...this.#list.children].filter(({ dataset: { index } }) => index >= first && index <= last);
    if (!drawn.length) return undefined;
    const area = this.root.getBoundingClientRect();
    const [{ top }, { bottom }] = [drawn[0], drawn.at(-1)].map((row) => row.getBoundingClientRect());
    const lefts = drawn.map((row) => firstValue(row).getBoundingClientRect().left);
    return {
      left: Math.max(area.left, Math.min(...lefts) - 4),
      top: Math.max(area.top, top),
      right: area.left + this.root.clientWidth,
      bottom: Math.min(area.top + this.root.clientHeight, bottom),
    };
  }

  /** Scrolls as little as it takes to see a row. */
  bring(index) {
    const position = this.shown.findLastIndex((i) => i <= index);
    const [top, bottom] = [position, position + 1].map((at) => this.#stack.above(at) * this.#height);
    const { clientHeight, scrollTop } = this.root;
    if (top < scrollTop) this.root.scrollTop = top;
    else if (bottom > scrollTop + clientHeight) this.root.scrollTop = bottom - clientHeight;
    this.#draw();
  }

  get spot() {
    return { layer: this.layer, line: this.place.at, left: this.root.scrollLeft, scale: this.scale };
  }

  async goBack(spot) {
    await super.goBack(spot);
    await this.goTo(spot.line);
    // Nobody looked for this line, so it is not marked.
    this.reveal();
    this.root.scrollLeft = spot.left;
  }

  search(query) {
    const result = [];
    for (let i = 0; i < this.rows.length; i++) if (this.rows[i].text.toLowerCase().includes(query)) result.push(i);
    return result;
  }

  reveal(i) {
    if (i === undefined) {
      this.#hit = undefined;
      this.redraw();
    } else this.goTo(this.offset + i + 1);
  }

  #position(container, offset) {
    const parent = container.nodeType === 3 ? container.parentElement : container;
    const field = parent.closest?.(".value");
    const row = field?.closest(".record");
    if (!row || !this.#list.contains(row)) return;
    const part = new Range();
    part.selectNodeContents(field);
    part.setEnd(container, offset);
    const prefix = field.closest(".after") ? row.querySelector(".before .value").textContent.length + 1 : 0;
    return { index: Number(row.dataset.index), offset: prefix + part.toString().length };
  }

  #point({ clientX, clientY }) {
    const caret = document.caretPositionFromPoint(clientX, clientY);
    if (caret) {
      const point = this.#position(caret.offsetNode, caret.offset);
      if (point) return point;
    }
    const target = document.elementFromPoint(clientX, clientY);
    const row = target?.closest(".record");
    if (!row || !this.#list.contains(row)) return;
    const field = firstValue(target.closest(".before,.after") ?? row);
    return this.#position(field, clientX <= field.getBoundingClientRect().left ? 0 : field.childNodes.length);
  }

  /** Where a selection begins and ends in the text of its rows, whether or not these are still drawn. */
  get ends() {
    const selected = getSelection();
    if (!this.rows.length) return undefined;
    const range = selected.rangeCount && selected.getRangeAt(0);
    const whole =
      this.#all ||
      (range &&
        range.startContainer === this.#list &&
        range.endContainer === this.#list &&
        !range.startOffset &&
        range.endOffset === this.#list.childNodes.length);
    let a = this.#anchor,
      b = this.#focus;
    if (whole) {
      a = { index: 0, offset: 0 };
      b = { index: this.rows.length - 1, offset: this.rows.at(-1).text.length };
    } else if (range && !selected.isCollapsed && (!a || !b || a.index === b.index)) {
      a = this.#position(range.startContainer, range.startOffset) ?? a;
      b = this.#position(range.endContainer, range.endOffset) ?? b;
    }
    if (!a || !b) return undefined;
    return a.index > b.index || (a.index === b.index && a.offset > b.offset) ? [b, a] : [a, b];
  }

  selectEnds(a, b) {
    this.#all = false;
    this.#anchor = a;
    this.#focus = b;
  }

  between(a, b) {
    const lines = [];
    let outermost = Infinity;
    for (let i = a.index; i <= b.index; i++) outermost = Math.min(outermost, this.rows[i].depth ?? 0);
    for (let i = a.index; i <= b.index; i++) {
      const { text, depth = 0 } = this.rows[i];
      const indent = i === a.index ? "" : "  ".repeat(depth - outermost);
      lines.push(indent + text.slice(i === a.index ? a.offset : 0, i === b.index ? b.offset : undefined));
    }
    return lines.join("\n");
  }

  selection() {
    const { ends } = this;
    return (ends && this.between(...ends)) || undefined;
  }

  /** What somebody who has only the file calls the lines from one place to another. */
  nameOf(a, b) {
    return linesName(this.offset + a.index + 1, this.offset + b.index + 1);
  }

  text() {
    let text = "";
    for (const row of this.rows) {
      text += row.text + "\n";
      if (text.length >= 2000) break;
    }
    return text.slice(0, 2000);
  }
}
