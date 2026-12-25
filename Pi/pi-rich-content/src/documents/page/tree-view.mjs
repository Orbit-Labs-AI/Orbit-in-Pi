import { Rows } from "./rows.mjs";
import { node, sourceText } from "./view.mjs";

class Literal {
  constructor(text) {
    this.text = text;
  }
}

function flatten(value, json) {
  const rows = [];
  function visit(key, item, depth) {
    if (depth > 64 || rows.length >= 100_000) throw new RangeError("The tree exceeds 64 levels or 100,000 entries.");
    const row = { key, depth, text: key };
    rows.push(row);
    const start = rows.length;
    if (item instanceof Literal) row.value = item.text;
    else if (item instanceof Element) {
      row.value = [...item.attributes].map((a) => a.name + "=" + JSON.stringify(a.value)).join(" ");
      for (const child of item.childNodes) {
        if (child instanceof Element) visit(child.tagName, child, depth + 1);
        else if ([3, 4].includes(child.nodeType) && child.data.trim()) visit("", child.data.trim(), depth + 1);
      }
    } else if (item !== null && typeof item === "object") {
      const entries = Object.entries(item);
      row.value = Array.isArray(item) ? `[${entries.length}]` : `{ ${entries.length} }`;
      for (const [name, v] of entries) visit(json && !Array.isArray(item) ? name.slice(1) : name, v, depth + 1);
    } else row.value = JSON.stringify(item);
    row.text = (key ? key + ": " : "") + row.value;
    if (rows.length > start) row.end = rows.length - 1;
  }
  visit(value instanceof Element ? value.tagName : "$", value, 0);
  return rows;
}

class Tree extends Rows {
  render(row, { depth, key, value }) {
    const name = node("span", "field-name", key ? key + ": " : "");
    name.style.marginLeft = depth * 1.5 + "em";
    const field = node("span", "value");
    field.append(name, value);
    row.append(field);
  }

  /** The way to an entry: the tree has other lines than its file. */
  nameOf({ index }) {
    const keys = [];
    let depth = Infinity;
    for (let i = index; depth > 0; i--) {
      if (this.rows[i].depth >= depth) continue;
      ({ depth } = this.rows[i]);
      keys.unshift(this.rows[i].key);
    }
    return keys.filter(Boolean).join(".");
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
