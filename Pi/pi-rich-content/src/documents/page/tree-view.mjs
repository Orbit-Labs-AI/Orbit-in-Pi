import { linesFor } from "./row-lines.mjs";
import { Rows } from "./rows.mjs";
import { node, sourceText } from "./view.mjs";

class Literal {
  constructor(text) {
    this.text = text;
  }
}

/** A name that can stand in a path as it is. */
const PLAIN = /^[\p{L}_][\p{L}\p{N}_]*$/u;

function flatten(value, json) {
  const rows = [];
  /** `step` is what leads to an entry from the one it is in, as JSONPath and XPath write it. */
  function visit(key, item, depth, step) {
    if (depth > 64 || rows.length >= 100_000) throw new RangeError("The tree exceeds 64 levels or 100,000 entries.");
    const row = { key, depth, step, text: key };
    rows.push(row);
    const start = rows.length;
    if (item instanceof Literal) row.value = item.text;
    else if (item instanceof Element) {
      row.value = [...item.attributes].map((a) => a.name + "=" + JSON.stringify(a.value)).join(" ");
      const [all, seen] = [Map.groupBy(item.children, ({ tagName }) => tagName), new Map()];
      for (const child of item.childNodes) {
        if (child instanceof Element) {
          const { tagName } = child;
          seen.set(tagName, (seen.get(tagName) ?? 0) + 1);
          visit(tagName, child, depth + 1, `/${tagName}${all.get(tagName).length > 1 ? `[${seen.get(tagName)}]` : ""}`);
        } else if ([3, 4].includes(child.nodeType) && child.data.trim()) visit("", child.data.trim(), depth + 1, "");
      }
    } else if (item !== null && typeof item === "object") {
      const entries = Object.entries(item);
      const list = Array.isArray(item);
      row.value = list ? `[${entries.length}]` : `{ ${entries.length} }`;
      for (const [name, v] of entries) {
        const key = json && !list ? name.slice(1) : name;
        const named = PLAIN.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`;
        visit(key, v, depth + 1, list ? `[${key}]` : named);
      }
    } else row.value = JSON.stringify(item);
    row.text = (key ? key + ": " : "") + row.value;
    if (rows.length > start) row.end = rows.length - 1;
  }
  if (value instanceof Element) visit(value.tagName, value, 0, `/${value.tagName}`);
  else visit("$", value, 0, "$");
  return rows;
}

/** In digits. Entries far inside keep half of the room for their text. */
const indentOf = (depth, room) => Math.min(depth * 2, room >> 1);

class Tree extends Rows {
  lineCounter(room) {
    return ({ depth, text }) => linesFor(text, room - indentOf(depth, room));
  }

  render(row, { depth, key, value }) {
    const name = node("span", "field-name", key ? key + ": " : "");
    const field = node("span", "value");
    field.style.setProperty("--indent", indentOf(depth, this.room));
    field.append(name, value);
    row.append(field);
  }

  /** The way to an entry: the tree has other lines than its file. */
  nameOf(a, b) {
    // All of an entry is that entry.
    const ends = this.rows[a.index].end === b.index ? [a] : [a, b];
    const paths = ends.map(({ index }) => {
      let [path, depth] = ["", Infinity];
      for (let i = index; depth > 0; i--) {
        if (this.rows[i].depth >= depth) continue;
        ({ depth } = this.rows[i]);
        path = this.rows[i].step + path;
      }
      return path;
    });
    return [...new Set(paths)].join(" to ");
  }
}

export async function openView(stage, options) {
  let value = options.data;
  if (options.format === "xml") {
    const { xml } = await import("./markup.mjs");
    value = xml(await sourceText(options.source)).documentElement;
  } else if (options.format === "json") {
    // Prefix keys before parsing so integer keys keep their order rather than being sorted as array indices.
    const raw = await sourceText(options.source);
    const ordered = raw.replace(/"(?:\\[\s\S]|[^"\\])*"/g, (token, start) => {
      let i = start + token.length;
      while (/\s/.test(raw[i])) i++;
      return raw[i] === ":" ? '"$' + token.slice(1) : token;
    });
    value = JSON.parse(ordered, (_key, v, context) =>
      typeof v === "number" ? new Literal(context?.source ?? String(v)) : v,
    );
  } else if (options.format !== "config") throw new Error("Unknown tree syntax.");
  const view = new Tree(stage, options);
  const rows = flatten(value, options.format === "json");
  view.parts = () =>
    rows
      .slice(0, 5000)
      .flatMap(({ depth, text }, i) => (depth <= 1 ? [{ title: text.slice(0, 100), go: () => view.goTo(i + 1) }] : []))
      .slice(0, 200);
  view.reset(rows);
  return view;
}
