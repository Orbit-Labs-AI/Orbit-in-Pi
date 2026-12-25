import { around, cellsText } from "./office-selection.mjs";
import { Rows } from "./rows.mjs";
import { node, sourceText } from "./view.mjs";

function number(value) {
  const match = /^([+-]?)[£$€¥]?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)([eE][+-]?\d+)?(%?)$/.exec(value.trim());
  if (!match) return;
  const amount = Number(match[1] + match[2].replaceAll(",", "") + (match[3] ?? ""));
  if (Number.isFinite(amount)) return match[4] ? amount / 100 : amount;
}
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const rangeOf = (what, first, last, alone = first === last) =>
  alone ? `${what} ${first}` : `${what}s ${first}–${last}`;
/** The names of the columns stand in this row, above all others. */
const HEAD = -1;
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
  return { columns, rows, note: truncated ? `Preview: first ${rows.length.toLocaleString("en")} rows` : "" };
}

export class Table extends Rows {
  #head = node("div", "record head");
  #filter = node("input");
  #count = node("span");
  #columns;
  #source;
  #name;
  #notice = node("aside", "reader-alert");
  #numeric;
  #sort;
  #first;
  #last;

  constructor(stage, options, tables) {
    super(stage, options);
    this.root.classList.add("table");
    this.root.setAttribute("role", "grid");
    this.root.prepend(this.#head);
    this.#head.setAttribute("role", "row");
    if (tables.some((table) => table.note)) stage.before(this.#notice);
    const tools = node("div", "tools");
    this.root.before(tools);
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

  #load({ columns, rows, name, note, numeric }) {
    this.#columns = columns;
    this.#name = name;
    this.#notice.textContent = note ?? "";
    this.#notice.hidden = !note;
    this.#filter.value = "";
    this.#sort = undefined;
    this.#source = rows.map((values, index) => ({ values, index, text: values.join("\t") }));
    this.#numeric = numeric;
    const sample = rows.slice(0, 40);
    const widths = columns.map((key, i) =>
      Math.min(40, Math.max(12, key.length + 6, ...sample.map((row) => (row[i]?.length ?? 0) + 4))),
    );
    this.root.style.setProperty("--grid-min", widths.reduce((total, width) => total + width, 0) + "ch");
    this.root.style.setProperty("--columns", widths.map((width) => `minmax(${width}ch,1fr)`).join(" "));
    this.#head.replaceChildren(
      ...columns.map((title, i) => {
        const label = title || "Column " + (i + 1);
        const button = node("button", "", label);
        button.title = "Sort by " + label;
        button.dataset.col = i;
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
    this.reset(rows);
    this.#paint();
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
      const cell = node("span", "", value);
      cell.title = value;
      cell.dataset.col = col;
      cell.setAttribute("role", "gridcell");
      cell.ariaSelected = String(this.#selected({ row: index + 1, col }));
      row.append(cell);
    });
  }

  #select(row, col) {
    if (row > this.rows.length || col >= this.#columns.length) return;
    this.#first = this.#last = { row, col };
    this.#paint();
    if (row) this.goTo(row);
    const item = row ? this.root.querySelector(`[data-index="${row - 1}"]`) : this.#head;
    item?.children[col]?.scrollIntoView({ block: "nearest", inline: "center" });
  }

  cell(ref) {
    const [letters] = ref.match(/^[A-Z]+/);
    const column = [...letters].reduce((v, c) => v * 26 + c.charCodeAt(0) - 64, 0);
    this.#select(Number(ref.slice(letters.length)) - 1, column - 1);
  }

  selection() {
    if (!this.#first) return;
    const a = this.#first,
      b = this.#last;
    const cells = [];
    for (let row = Math.min(a.row, b.row); row <= Math.max(a.row, b.row); row++) {
      const values = row ? this.rows[row - 1].values : this.#columns;
      for (let col = Math.min(a.col, b.col); col <= Math.max(a.col, b.col); col++) {
        if (cells.length === 10_000) {
          this.#count.textContent = "Copy limited to the first 10,000 cells";
          return cellsText(cells);
        }
        cells.push({ address: { row, col }, displayText: values[col] ?? "" });
      }
    }
    return cellsText(cells);
  }

  chosen() {
    const text = this.selection();
    if (!text?.trim()) return;
    const [top, bottom] = [this.#first.row, this.#last.row].sort((a, b) => a - b);
    const [left, right] = [this.#first.col, this.#last.col].sort((a, b) => a - b);
    const ids = this.rows.slice(Math.max(0, top - 1), bottom).map((row) => row.index);
    if (!top) ids.unshift(HEAD);
    // Counted as in the file, whose first row has the names. Sorted ones need not follow each other.
    const lines = ids.map((id) => id + 2);
    const row = lines.every((line, i) => line === lines[0] + i)
      ? rangeOf("row", lines[0], lines.at(-1))
      : `rows ${lines.slice(0, 12).join(", ")}${lines.length > 12 ? "…" : ""}`;
    const [one, other] = [left, right].map((i) => this.#columns[i] || i + 1);
    const place = [this.#name, row, rangeOf("column", one, other, left === right)].filter(Boolean).join(", ");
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

  choose({ table, ids, left, right, filter = "", sort }) {
    if (table === undefined || !ids?.length) return;
    if (table !== (this.#name ?? ""))
      this.parts()
        .find(({ title }) => title === table)
        ?.go();
    if (table !== (this.#name ?? "")) return;
    const row = () => (ids[0] === HEAD ? 0 : this.rows.findIndex((r) => r.index === ids[0]) + 1 || undefined);
    const exact = (first) =>
      first !== undefined && ids.every((id, i) => id === (first + i === 0 ? HEAD : this.rows[first + i - 1]?.index));
    if (!exact(row())) {
      this.#filter.value = filter;
      this.#sort = sort;
      for (const el of this.#head.children) el.removeAttribute("aria-sort");
      if (sort)
        this.#head.children[sort.i]?.setAttribute("aria-sort", sort.direction === 1 ? "ascending" : "descending");
      this.#update();
    }
    const first = row();
    if (!exact(first)) return;
    this.#select(first, left);
    this.#last = { row: first + ids.length - 1, col: right };
    this.#paint();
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
      return;
    }
    const values = i === -1 ? this.#columns : this.rows[i].values;
    this.#select(
      i + 1,
      Math.max(
        0,
        values.findIndex((value) => value?.toLowerCase().includes(this.query.toLowerCase())),
      ),
    );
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
