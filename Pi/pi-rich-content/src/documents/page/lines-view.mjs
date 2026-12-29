import { Rows } from "./rows.mjs";
import { bytes, decode, node } from "./view.mjs";

const CHUNK = 512 * 1024;

function records(text, highlighted) {
  const source = text.split(/\r?\n/);
  if (source.at(-1) === "") source.pop();
  const markup = highlighted?.split(/\r?\n/);
  const spans = [];
  const stack = [];
  const rows = [];
  for (const [i, line] of source.entries()) {
    const row = { text: line };
    if (markup) {
      const html = markup[i];
      const before = spans.join("");
      for (const [tag] of html.matchAll(/<\/?span\b[^>]*>/g)) {
        if (tag.startsWith("</")) spans.pop();
        else spans.push(tag);
      }
      row.markup = before + html + "</span>".repeat(spans.length);
    }
    if (line.trim()) {
      const indent = line.search(/\S/);
      while (stack.length && stack.at(-1).indent >= indent) {
        const open = stack.pop();
        if (i - open.i > 1) rows[open.i].end = i - 1;
      }
      stack.push({ indent, i });
    }
    rows.push(row);
  }
  for (const { i } of stack) if (rows.length - i > 1) rows[i].end = rows.length - 1;
  return rows;
}

class Lines extends Rows {
  #source;
  #size;
  #part;
  #request = 0;
  #previous = node("button", "", "Earlier");
  #next = node("button", "", "Later");
  #info = node("span");

  constructor(stage, options) {
    super(stage, options);
    this.#size = options.size;
    this.#source = options.source;
    if (this.#size <= CHUNK) return;
    const tools = node("div", "tools");
    this.root.before(tools);
    tools.append(this.#previous, this.#info, this.#next);
    this.#previous.onclick = () => this.#seek(undefined, undefined, true).catch(this.failed);
    this.#next.onclick = () => this.#seek(undefined, undefined, false).catch(this.failed);
  }

  render(row, item) {
    const code = node("span", "value");
    // Only highlight.js output from the host is markup. The file itself is always plain text.
    if (item.markup) code.innerHTML = item.markup;
    else code.textContent = item.text;
    row.append(code);
  }

  get place() {
    const place = super.place;
    if (this.#part?.end < this.#size) place.of = Infinity;
    return place;
  }

  async #read(start, offset, back = false) {
    const end = back ? start : Math.min(this.#size, start + CHUNK);
    if (back) start = Math.max(0, end - CHUNK);
    let data = await bytes(this.#source, start, end);
    if (back && start) {
      const first = data.indexOf(10);
      if (first >= 0 && first + 1 < data.length) {
        start += first + 1;
        data = data.subarray(first + 1);
      } else if (first === -1) {
        let skip = 0;
        while (skip < 3 && (data[skip] & 192) === 128) skip++;
        start += skip;
        data = data.subarray(skip);
      }
    } else if (!back && end < this.#size) {
      const last = data.lastIndexOf(10);
      if (last >= 0) data = data.subarray(0, last + 1);
      else {
        let i = data.length - 1;
        while (i > data.length - 4 && (data[i] & 192) === 128) i--;
        const need = data[i] >= 240 ? 4 : data[i] >= 224 ? 3 : data[i] >= 192 ? 2 : 1;
        if (i + need > data.length) data = data.subarray(0, i);
      }
    }
    const text = decode(data);
    let lines = Number(end === this.#size && !text.endsWith("\n"));
    for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) lines++;
    return { start, offset: back ? Math.max(0, offset - lines) : offset, end: start + data.length, text, lines };
  }

  dispose() {
    this.#request++;
    super.dispose();
  }

  async load(data, persist) {
    const last = persist ? sessionStorage.getItem("log-place")?.split(",").map(Number) : undefined;
    const restore =
      last?.length === 4 &&
      last.every((n) => Number.isSafeInteger(n) && n >= 0) &&
      last[0] <= this.#size &&
      last[1] < this.#size;
    const part = data
      ? { ...data, start: 0, offset: 0, end: this.#size }
      : await this.#read(restore ? last[1] : 0, restore ? last[2] : 0);
    this.#show(part);
    if (!persist) return;
    if (restore) super.goTo(last[3]);
    addEventListener(
      "pagehide",
      () => {
        sessionStorage.setItem("log-place", [this.#size, this.#part.start, this.offset, this.place.at].join(","));
      },
      { once: true },
    );
  }

  #show(part) {
    this.#part = part;
    this.offset = part.offset;
    const rows = records(part.text, part.highlighted);
    this.#previous.disabled = part.start === 0;
    this.#next.disabled = part.end === this.#size;
    this.#status();
    const parts = [];
    for (let i = 0; i < rows.length && parts.length < 200; i++) {
      if (rows[i].end && rows[i].text.trim())
        parts.push({ title: rows[i].text.trim().slice(0, 100), go: () => this.goTo(part.offset + i + 1) });
    }
    this.parts = parts.length ? () => parts : undefined;
    this.reset(rows);
  }

  #status() {
    this.#info.textContent = `Bytes ${this.#part.start + 1}–${this.#part.end} of ${this.#size}`;
  }

  goTo(line) {
    this.#request++;
    this.#status();
    if (line > this.offset && line <= this.offset + this.rows.length) return super.goTo(line);
    return this.#seek(line).catch(this.failed);
  }

  find(query, back) {
    const again = query && this.query === query;
    const edge = back ? this.current <= 0 : this.current >= this.hits.length - 1;
    if (again && edge && this.#size > CHUNK) {
      this.#seek(undefined, query, back).catch(this.failed);
      return;
    }
    this.#request++;
    this.#status();
    super.find(query, back);
  }

  async #seek(line, query, back) {
    const id = ++this.#request;
    let part = this.#part;
    const earlier = back || line <= this.offset;
    this.#info.textContent = "Reading…";
    while (earlier ? part.start > 0 : part.end < this.#size) {
      part = earlier
        ? await this.#read(part.start, part.offset, true)
        : await this.#read(part.end, part.offset + part.lines);
      if (id !== this.#request) return;
      if (
        query
          ? part.text.toLowerCase().includes(query.toLowerCase())
          : !line || (line > part.offset && line <= part.offset + part.lines)
      )
        break;
    }
    this.#show(query && !part.text.toLowerCase().includes(query.toLowerCase()) ? this.#part : part);
    if (line) super.goTo(Math.min(line, this.offset + this.rows.length));
    if (back && query && this.hits.length) super.find(query, true);
  }
}

export async function openView(stage, options) {
  if (!options.size) throw new Error("Empty file");
  const view = new Lines(stage, options);
  await view.load(options.data, stage.id === "stage" && options.reader === "text");
  return view;
}
