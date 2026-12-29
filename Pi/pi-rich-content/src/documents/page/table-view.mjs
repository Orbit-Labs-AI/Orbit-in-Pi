import { CellBlocks } from "./cell-blocks.mjs";
import { isNumeric, number } from "./numbers.mjs";
import { around, cellsText, columnName, cutAfter } from "./office-selection.mjs";
import { Rows } from "./rows.mjs";
import { node, sourceText } from "./view.mjs";
import { WholeValue } from "./whole-value.mjs";

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const rangeOf = (what, first, last, alone = first === last) =>
  alone ? `${what} ${first}` : `${what}s ${first}–${last}`;
/** The names of the columns stand in this row, above all others. */
const HEAD = -1;
/** So many rows tell how wide the columns are, and whether one has only numbers. */
const SAMPLE = 400;
/** No column is wider than this, in widths of a digit; its room for the edges of a cell and for the sign of the order. */
const WIDEST = 40;
const EDGES = 24;
const ORDER = 16;
const measure = document.createElement("canvas").getContext("2d");
const MAX_COPIED = 10_000;
function delimited(text, separator) {
  const rows = [];
  let record = [],
    field = "",
    quoted = false,
    width = 0,
    cells = 0;
  function push() {
    if (record.length >= 512) throw new Error("The table exceeds 512 columns.");
    cells++;
    record.push(field);
    field = "";
  }
  let truncated = false;
  for (let i = 0; i < text.length; i++) {
    if (rows.length >= 200_000 || cells >= 1_000_000) {
      record = [];
      field = "";
      truncated = true;
      break;
    }
    if (field.length > 1024 ** 2) throw new Error("A table cell exceeds one million characters.");
    const c = text[i];
    if (c === '"' && (quoted || !field)) {
      if (quoted && text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && c === separator) push();
    else if (!quoted && (c === "\n" || c === "\r")) {
      push();
      width = Math.max(width, record.length);
      rows.push(record);
      record = [];
      if (c === "\r" && text[i + 1] === "\n") i++;
    } else field += c;
  }
  if (quoted) throw new Error("An opening quote has no closing quote.");
  if (field || record.length) {
    push();
    rows.push(record);
    width = Math.max(width, record.length);
  }
  const columns = rows.shift();
  if (!columns) throw new Error("Empty file");
  while (columns.length < width) columns.push("");
  return { columns, rows, head: 1, note: truncated ? `Preview: first ${rows.length.toLocaleString("en")} rows` : "" };
}

export class Table extends Rows {
  #head = node("div", "record head");
  #filter = node("input");
  #count = node("span");
  #whole;
  #columns;
  #aligned = [];
  #source;
  #name;
  #notice = node("aside", "reader-alert");
  #numeric;
  /** The number in the file of the row with the names, if one has them, and those of the others if they do not follow it. */
  #headLine;
  #lines;
  #sort;
  #first;
  #last;
  /** Grows with each new order of the rows: what counts them means something else then. */
  #order = 0;
  #cells;

  constructor(stage, options, tables) {
    super(stage, options);
    this.root.classList.add("table");
    this.root.setAttribute("role", "grid");
    this.root.prepend(this.#head);
    this.#head.setAttribute("role", "row");
    if (tables.some((table) => table.note)) stage.before(this.#notice);
    const tools = node("div", "tools");
    this.root.before(tools);
    this.#whole = new WholeValue(this.root);
    tools.append(this.#filter, this.#count);
    this.#filter.placeholder = "Filter rows";
    this.#filter.ariaLabel = "Filter rows";
    this.#filter.oninput = () => this.#update();
    this.lineHeight = 30;
    this.parts = () =>
      tables.length > 1
        ? tables.map((table) => ({ title: table.name, go: () => this.#load(table) }))
        : this.#columns.map((title, i) => ({ title: title || "Column " + (i + 1), go: () => this.#select(0, i) }));
    this.root.addEventListener("pointerdown", (event) => {
      const cell = event.target.closest("[data-col]");
      if (!cell || event.button !== 0) return;
      this.#first = this.#position(cell);
      this.#last = this.#first;
      this.#paint();
    });
    // Not while the button is down: the table moves for it, and another cell would be under the pointer.
    this.root.addEventListener("pointerup", () => this.#showWhole());
    this.root.addEventListener("pointermove", (event) => {
      if (!this.#first || event.buttons !== 1) return;
      const cell = event.target.closest("[data-col]");
      if (!cell) return;
      const end = this.#position(cell);
      if (end.row === this.#last.row && end.col === this.#last.col) return;
      this.#last = end;
      this.#paint();
    });
    this.#load(tables[0]);
  }

  #load({ columns, rows, name, note, numeric, head, lines }) {
    this.#columns = columns;
    this.#name = name;
    this.#headLine = head;
    this.#lines = lines;
    this.#notice.textContent = note ?? "";
    this.#notice.hidden = !note;
    this.#filter.value = "";
    this.#sort = undefined;
    this.#source = rows.map((values, index) => ({ values, index, text: values.join("\t") }));
    this.#numeric = numeric;
    const sample = rows.slice(0, SAMPLE);
    this.#aligned = columns.map((_, i) => !!numeric?.[i] || isNumeric(sample.map((row) => row[i] ?? "")));
    const { fontFamily } = getComputedStyle(this.root);
    const cells = (text, weight) => {
      measure.font = `${weight} 13px ${fontFamily}`;
      const [{ width }, digit] = [measure.measureText(text.slice(0, 200)), measure.measureText("0")];
      return (width + EDGES) / digit.width;
    };
    const wanted = columns.map((title, i) => {
      const longest = sample.reduce((most, row) => Math.max(most, cells(row[i] ?? "", 400)), 0);
      const named = cells(title || "Column " + (i + 1), 600) + ORDER / measure.measureText("0").width;
      return Math.ceil(Math.max(longest, named));
    });
    const widths = wanted.map((width) => Math.min(WIDEST, width));
    this.root.style.setProperty("--grid-min", widths.reduce((total, width) => total + width, 0) + "ch");
    // What is left goes to the columns in proportion to what they would need.
    const shares = widths.map((width, i) => `minmax(${width}ch,${wanted[i]}fr)`);
    this.root.style.setProperty("--columns", shares.join(" "));
    this.#head.replaceChildren(
      ...columns.map((title, i) => {
        const label = title || "Column " + (i + 1);
        const button = node("button", "", label);
        button.title = "Sort by " + label;
        button.dataset.col = i;
        button.classList.toggle("numeric", this.#aligned[i]);
        button.onclick = () => {
          const direction = this.#sort?.i === i ? -this.#sort.direction : 1;
          this.#sort = { i, direction };
          for (const el of this.#head.children) el.removeAttribute("aria-sort");
          button.setAttribute("aria-sort", direction === 1 ? "ascending" : "descending");
          this.#update();
        };
        return button;
      }),
    );
    this.#update();
  }

  #update() {
    const needle = this.#filter.value.toLowerCase();
    const rows = needle ? this.#source.filter((row) => row.text.toLowerCase().includes(needle)) : this.#source.slice();
    if (this.#sort) {
      const { i, direction } = this.#sort;
      rows.sort((a, b) => {
        const x = a.values[i] ?? "",
          y = b.values[i] ?? "";
        const left = this.#numeric?.[i]?.[a.index] ?? number(x),
          right = this.#numeric?.[i]?.[b.index] ?? number(y);
        return direction * (left !== undefined && right !== undefined ? left - right : collator.compare(x, y));
      });
    }
    this.#count.textContent = [this.#name, `${rows.length.toLocaleString()} ${rows.length === 1 ? "row" : "rows"}`]
      .filter(Boolean)
      .join(" · ");
    this.#count.title = this.#count.textContent;
    this.#first = this.#last = undefined;
    this.#order++;
    this.reset(rows);
    this.#paint();
    this.#showWhole();
  }

  #showWhole() {
    const { row, col } = this.#first ?? {};
    const isOne = this.#first && row === this.#last.row && col === this.#last.col;
    const cell = isOne && this.#rowAt(row)?.children[col];
    if (!cell || cell.scrollWidth <= cell.clientWidth) return this.#whole.hide();
    this.#whole.show(this.#columnOf(col), row ? this.rows[row - 1].values[col] : "");
    cell.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  #rowAt(row) {
    return row ? this.root.querySelector(`[data-index="${row - 1}"]`) : this.#head;
  }

  #position(cell) {
    return {
      row: cell.parentElement === this.#head ? 0 : Number(cell.parentElement.dataset.index) + 1,
      col: Number(cell.dataset.col),
    };
  }

  #selected({ row, col }) {
    const a = this.#first,
      b = this.#last;
    return !!a && (a.row - row) * (b.row - row) <= 0 && (a.col - col) * (b.col - col) <= 0;
  }

  #paint() {
    for (const cell of this.root.querySelectorAll("[data-col]"))
      cell.ariaSelected = String(this.#selected(this.#position(cell)));
  }

  render(row, { values }, index) {
    row.setAttribute("role", "row");
    this.#columns.forEach((_, col) => {
      const value = values[col] ?? "";
      const cell = node("span", this.#aligned[col] ? "numeric" : "", value);
      cell.title = value;
      cell.dataset.col = col;
      cell.setAttribute("role", "gridcell");
      cell.ariaSelected = String(this.#selected({ row: index + 1, col }));
      row.append(cell);
    });
  }

  #select(row, col, { focus = true, last } = {}) {
    if (row > this.rows.length || col >= this.#columns.length) return;
    // A jump or a reply moves the keyboard to the grid. A search leaves it in Find.
    if (focus) this.root.focus({ preventScroll: true });
    this.#first = { row, col };
    this.#last = last ?? this.#first;
    this.#paint();
    if (row) this.goTo(row);
    this.#rowAt(row)?.children[col]?.scrollIntoView({ block: "nearest", inline: "center" });
    this.#showWhole();
  }

  /** Goes to a cell by its name in the file, wherever its row stands by now. A filter that hides it gives way. */
  cell(ref) {
    const [letters] = ref.match(/^[A-Z]+/);
    const column = [...letters].reduce((v, c) => v * 26 + c.charCodeAt(0) - 64, 0);
    const line = Number(ref.slice(letters.length));
    if (line === this.#headLine) return this.#select(0, column - 1);
    const wanted = ({ index }) => this.#lineOf(index) === line;
    if (!this.rows.some(wanted) && this.#source.some(wanted)) {
      this.#filter.value = "";
      this.#update();
    }
    const row = this.rows.findIndex(wanted) + 1;
    if (row) this.#select(row, column - 1);
  }

  /** The number of a row as in the file. */
  #lineOf(index) {
    return this.#lines?.[index] ?? index + 1 + (this.#headLine ?? 0);
  }

  /** What tells a column from all others: its name, with its letter where that is missing or stands twice. */
  #columnOf(i) {
    const same = (title) => title.trim().replace(/\s+/g, " ");
    const name = same(this.#columns[i]);
    if (!name) return `${columnName(i + 1)} (no name)`;
    const alone = this.#columns.every((title, other) => other === i || same(title) !== name);
    return alone ? this.#columns[i] : `${this.#columns[i]} (${columnName(i + 1)})`;
  }

  #rowsName(ids) {
    const named = ids[0] === HEAD && this.#headLine === undefined;
    const lines = ids.slice(Number(named)).map((id) => (id === HEAD ? this.#headLine : this.#lineOf(id)));
    const follow = lines.every((line, i) => line === lines[0] + i);
    const some = `rows ${lines.slice(0, 12).join(", ")}${lines.length > 12 ? "…" : ""}`;
    const rows = lines.length && (follow ? rangeOf("row", lines[0], lines.at(-1)) : some);
    return [named && "column names", rows].filter(Boolean).join(" and ");
  }

  chosen() {
    if (!this.#first) return;
    const [top, bottom] = [this.#first.row, this.#last.row].sort((a, b) => a - b);
    const [left, right] = [this.#first.col, this.#last.col].sort((a, b) => a - b);
    return this.quoteOf({ top, left, bottom, right });
  }

  /** The cells between two corners. The names of the columns are row 0. */
  quoteOf({ top, left, bottom, right }) {
    const end = Math.min(bottom, top + Math.floor(MAX_COPIED / (right - left + 1)) - 1);
    const valuesIn = (row) => (row ? this.rows[row - 1].values : this.#columns);
    const written = cellsText({ top, left, bottom: end, right }, (row, col) => valuesIn(row)[col]);
    if (!written.trim()) return;
    const ids = this.rows.slice(Math.max(0, top - 1), bottom).map((row) => row.index);
    if (!top) ids.unshift(HEAD);
    const text = end < bottom ? `${written}\n${cutAfter(this.#rowsName([ids[end - top]]))}` : written;
    const columns = rangeOf("column", this.#columnOf(left), this.#columnOf(right), left === right);
    const place = [this.#name, this.#rowsName(ids), columns].filter(Boolean).join(", ");
    return {
      text,
      place,
      anchor: JSON.stringify({
        table: this.#name ?? "",
        ids,
        left,
        right,
        filter: this.#filter.value,
        sort: this.#sort,
      }),
    };
  }

  /** Where rows of the file follow one another by now, or undefined. */
  #positionOf(ids) {
    const first = ids[0] === HEAD ? 0 : this.rows.findIndex((row) => row.index === ids[0]) + 1;
    if (!first && ids[0] !== HEAD) return undefined;
    return ids.every((id, i) => id === (first + i ? this.rows[first + i - 1]?.index : HEAD)) ? first : undefined;
  }

  get blocks() {
    return (this.#cells ??= new CellBlocks(this));
  }

  get state() {
    return `${this.#name ?? ""} ${this.#order}`;
  }

  get bounds() {
    return { top: 0, left: 0, bottom: this.rows.length, right: this.#columns.length - 1 };
  }

  get area() {
    const { left, top } = this.root.getBoundingClientRect();
    return { left, top, right: left + this.root.clientWidth, bottom: top + this.root.clientHeight };
  }

  /** The name of a column stands for all of it. */
  cellAt({ x, y }) {
    const cell = document.elementFromPoint(x, y)?.closest("[data-col]");
    if (!cell || !this.root.contains(cell)) return undefined;
    const { col, row } = this.#position(cell);
    return row ? { row, col } : { col };
  }

  boxOf({ state, top, left, bottom, right }) {
    if (state !== this.state) return undefined;
    const drawn = [...this.root.querySelectorAll(".row-list > [data-index]")];
    const own = drawn.filter(({ dataset: { index } }) => Number(index) + 1 >= top && Number(index) < bottom);
    const rows = top ? own : [this.#head, ...own];
    if (!rows.length) return undefined;
    const [first, last] = [rows[0], rows.at(-1)].map(({ children }) =>
      around(children[left].getBoundingClientRect(), children[right].getBoundingClientRect()),
    );
    const { area } = this;
    // The names of the columns stay where they are, over the rows.
    const start = top ? this.#head.getBoundingClientRect().bottom : area.top;
    return {
      left: Math.max(area.left, first.left),
      top: Math.max(start, first.top),
      right: Math.min(area.right, first.right),
      bottom: Math.min(area.bottom, last.bottom),
    };
  }

  nameOf({ top, left, bottom, right }) {
    const all = this.bounds;
    const [rows, columns] = [top === 0 && bottom === all.bottom, left === 0 && right === all.right];
    if (rows && columns) return this.#name ? `all of ${this.#name}` : "the whole table";
    const across = rangeOf("column", this.#columnOf(left), this.#columnOf(right), left === right);
    if (rows) return across;
    const ids = this.rows.slice(Math.max(0, top - 1), bottom).map((row) => row.index);
    const down = this.#rowsName(top ? ids : [HEAD, ...ids]);
    return columns ? down : `${down}, ${across}`;
  }

  bring(row, col) {
    if (row) super.bring(row - 1);
    const line = row ? this.root.querySelector(`[data-index="${row - 1}"]`) : this.#head;
    line?.children[col ?? 0]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  scroll(_point, by) {
    this.root.scrollBy(0, by);
  }

  isGone({ state }) {
    return state !== this.state;
  }

  areaOf({ table, ids, left, right }) {
    const top = table === (this.#name ?? "") && ids ? this.#positionOf(ids) : undefined;
    return top === undefined ? undefined : { top, left, bottom: top + ids.length - 1, right };
  }

  get spot() {
    return { ...super.spot, table: this.#name ?? "", filter: this.#filter.value, sort: this.#sort };
  }

  async goBack(spot) {
    if (!this.#turnTo(spot.table)) return;
    if (spot.filter || spot.sort) this.#arrange(spot);
    await super.goBack(spot);
  }

  #turnTo(table) {
    if (table !== (this.#name ?? ""))
      this.parts()
        .find(({ title }) => title === table)
        ?.go();
    return table === (this.#name ?? "");
  }

  #arrange({ filter = "", sort }) {
    this.#filter.value = filter;
    this.#sort = sort;
    for (const el of this.#head.children) el.removeAttribute("aria-sort");
    if (sort) this.#head.children[sort.i]?.setAttribute("aria-sort", sort.direction === 1 ? "ascending" : "descending");
    this.#update();
  }

  choose({ table, ids, left, right, filter, sort }) {
    if (table === undefined || !ids?.length || !this.#turnTo(table)) return;
    if (this.#positionOf(ids) === undefined) this.#arrange({ filter, sort });
    const first = this.#positionOf(ids);
    if (first === undefined) return;
    this.#select(first, left, { last: { row: first + ids.length - 1, col: right } });
  }

  rects({ table, ids, left, right }) {
    if (table !== (this.#name ?? "")) return [];
    const wanted = new Set(ids);
    const shown = [this.#head, ...this.root.querySelectorAll(".row-list > [data-index]")];
    const boxes = [];
    for (const row of shown) {
      if (!wanted.has(row === this.#head ? HEAD : this.rows[row.dataset.index]?.index)) continue;
      const box = around(row.children[left].getBoundingClientRect(), row.children[right].getBoundingClientRect());
      const above = boxes.at(-1);
      if (above && Math.abs(above.bottom - box.top) < 2) boxes[boxes.length - 1] = around(above, box);
      else boxes.push(box);
    }
    return boxes;
  }

  search(query) {
    const indices = super.search(query);
    if (this.#columns.some((key) => key.toLowerCase().includes(query))) indices.unshift(-1);
    return indices;
  }

  reveal(i) {
    if (i === undefined) {
      this.#first = this.#last = undefined;
      super.reveal();
      this.#showWhole();
      return;
    }
    const values = i === -1 ? this.#columns : this.rows[i].values;
    const query = this.query.toLowerCase();
    const match = values.findIndex((value) => value?.toLowerCase().includes(query));
    this.#select(i + 1, Math.max(0, match), { focus: false });
  }

  text() {
    return [this.#notice.textContent, this.#name, this.#columns.join("\t"), super.text()]
      .filter(Boolean)
      .join("\n")
      .slice(0, 2000);
  }
}

export async function openView(stage, options) {
  if (!options.data && !["csv", "tsv"].includes(options.format)) throw new Error("Unknown table syntax.");
  if (options.data) return new Table(stage, options, options.data);
  const text = await sourceText(options.source);
  const first = text.split(/\r?\n/, 1)[0];
  const separator =
    options.format === "tsv" || first.includes("\t") ? "\t" : !first.includes(",") && first.includes(";") ? ";" : ",";
  return new Table(stage, options, [delimited(text, separator)]);
}
