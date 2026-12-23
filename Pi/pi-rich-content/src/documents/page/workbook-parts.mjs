import { ZipReader } from "./zip-reader.mjs";

/** The names people and programs give the XML of a sheet differ only in this: "" for most, "x:" for some. */
const prefixOf = (xml, element) => new RegExp(`<(\\w+:)?${element}[\\s>/]`).exec(xml)?.[1] ?? "";
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(text) {
  return text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (entity, hex, decimal, name) => {
    if (name) return ENTITIES[name] ?? entity;
    return String.fromCodePoint(hex ? Number.parseInt(hex, 16) : Number(decimal));
  });
}

/** XML 1.0 has no way to write most control characters; Excel writes them as _x0007_. */
function encode(text) {
  return text
    .replace(/[&<>]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[character])
    .replace(/[\0-\x08\x0b\x0c\x0e-\x1f]/g, (character) => {
      return `_x${character.charCodeAt(0).toString(16).padStart(4, "0")}_`;
    });
}

const attribute = (tag, name) => decode(new RegExp(`\\s(?:\\w+:)?${name}="([^"]*)"`).exec(tag)?.[1] ?? "");
const tags = (xml, element) => xml.match(new RegExp(`<(?:\\w+:)?${element}\\s[^>]*>`, "g")) ?? [];

function columnNumber(address) {
  let number = 0;
  for (const letter of /^[A-Z]*/.exec(address)[0]) number = number * 26 + letter.charCodeAt(0) - 64;
  return number;
}

/** A value as a cell stores it: its type and its text. */
function stored(value) {
  if (typeof value === "number") return ["", String(value)];
  if (typeof value === "boolean") return ["b", value ? "1" : "0"];
  return typeof value === "string" ? ["str", encode(value)] : ["e", value.error];
}

/** Rows and cells may leave their place out; then they follow the one before. */
function* elements(xml, element, prefix, placeOf) {
  const pattern = new RegExp(`<${prefix}${element}\\b([^>]*?)(?:/>|>([\\s\\S]*?)</${prefix}${element}>)`, "g");
  let place = 0;
  for (const { 0: text, 1: attributes, 2: content = "", index } of xml.matchAll(pattern)) {
    const address = attribute(attributes, "r");
    place = address ? placeOf(address) : place + 1;
    yield { place, attributes, content, text, end: index + text.length };
  }
}

function cellWith(value, { attributes, content }, prefix) {
  const [formula = "", source = ""] =
    new RegExp(`<${prefix}f\\b[^>]*?(?:/>|>([^<]*)</${prefix}f>)`).exec(content) ?? [];
  const [type, text] = stored(typeof value === "function" ? value(decode(source)) : value);
  const kept = attributes.replace(/\st="[^"]*"/, "") + (type && ` t="${type}"`);
  return `<${prefix}c${kept}>${formula}<${prefix}v>${text}</${prefix}v></${prefix}c>`;
}

function rowWith(results, { attributes, content }, prefix) {
  const missing = new Map(results.map(({ address, value }) => [columnNumber(address), { address, value }]));
  const cells = [];
  let end = 0;
  for (const cell of elements(content, "c", prefix, columnNumber)) {
    const result = missing.get(cell.place);
    missing.delete(cell.place);
    cells.push([cell.place, result ? cellWith(result.value, cell, prefix) : cell.text]);
    end = cell.end;
  }
  // An array spills into cells the file does not have.
  for (const [place, { address, value }] of missing)
    cells.push([place, cellWith(value, { attributes: ` r="${address}"`, content: "" }, prefix)]);
  const inOrder = cells.sort(([a], [b]) => a - b).map(([, text]) => text);
  return `<${prefix}row${attributes}>${inOrder.join("")}${content.slice(end)}</${prefix}row>`;
}

/** The XML of a sheet with a value in each of these cells, beside the formula if there is one. */
export function withResults(xml, results) {
  const prefix = prefixOf(xml, "sheetData");
  const start = xml.indexOf(">", xml.indexOf(`<${prefix}sheetData`)) + 1;
  const end = xml.indexOf(`</${prefix}sheetData>`, start);
  if (end < 0) return xml;
  const missing = Map.groupBy(results, ({ address }) => Number(/\d+/.exec(address)[0]));
  const rows = [];
  for (const row of elements(xml.slice(start, end), "row", prefix, Number)) {
    const wanted = missing.get(row.place);
    missing.delete(row.place);
    rows.push([row.place, wanted ? rowWith(wanted, row, prefix) : row.text]);
  }
  for (const [place, wanted] of missing)
    rows.push([place, rowWith(wanted, { attributes: ` r="${place}"`, content: "" }, prefix)]);
  const inOrder = rows.sort(([a], [b]) => a - b).map(([, text]) => text);
  return xml.slice(0, start) + inOrder.join("") + xml.slice(end);
}

/** Charts keep a copy of the numbers they show; without it they read the cells. */
const withoutCopies = (xml) =>
  xml.replace(
    /(<(\w+:)?f>(?!\[|'\[)[^<]*<\/\2f>)\s*<\2(num|str)Cache>[\s\S]*?<\/\2\3Cache>/g,
    (_all, reference) => reference,
  );

/** An .xlsx file as its parts, for looking at its formulas and putting results beside them. */
export class WorkbookParts {
  /** The program that wrote the file leaves the calculation to Excel. */
  asksForCalculation = false;
  #bytes;
  #zip;
  #sheets = [];
  #changed = new Map();

  constructor(bytes) {
    this.#bytes = bytes;
    this.#zip = new ZipReader(bytes);
  }

  /** Undefined for a file that is none, such as one with a password. */
  static async open(bytes) {
    const parts = new WorkbookParts(bytes);
    const [main] = (await parts.#relations("")).filter(({ type }) => type.endsWith("/officeDocument"));
    if (!main) return undefined;
    const book = await parts.#zip.text(main.path);
    parts.asksForCalculation = tags(book, "calcPr").some((tag) =>
      /^(?:1|true)$/.test(attribute(tag, "fullCalcOnLoad")),
    );
    const known = new Map((await parts.#relations(main.path)).map((relation) => [relation.id, relation]));
    parts.#sheets = tags(book, "sheet").flatMap((tag) => {
      const { path, type } = known.get(/\s\w+:id="([^"]*)"/.exec(tag)?.[1]) ?? {};
      return type?.endsWith("/worksheet") ? { name: attribute(tag, "name"), path } : [];
    });
    return parts;
  }

  /** @returns {Promise<{ name: string, path: string, xml: string }[]>} */
  sheets() {
    return Promise.all(this.#sheets.map(async (sheet) => ({ ...sheet, xml: await this.#zip.text(sheet.path) })));
  }

  change(path, xml) {
    this.#changed.set(path.toLowerCase(), xml);
  }

  async clearCharts() {
    for (const path of this.#zip.names.filter((name) => /\/charts\/[^/]*\.xml$/.test(name)))
      this.change(path, withoutCopies(await this.#zip.text(path)));
  }

  /** The file with the changed parts; the others are copied as they are. */
  write({ readZipRecords, writeZip }) {
    const encoder = new TextEncoder();
    const entries = [...readZipRecords(this.#bytes)].map(([name, record]) => {
      const xml = this.#changed.get(name.toLowerCase());
      return xml === undefined ? record : { name, data: encoder.encode(xml) };
    });
    return writeZip(entries);
  }

  async #relations(part) {
    const at = part.lastIndexOf("/") + 1;
    const xml = await this.#zip.text(`${part.slice(0, at)}_rels/${part.slice(at)}.rels`);
    return tags(xml, "Relationship").map((tag) => ({
      id: attribute(tag, "Id"),
      type: attribute(tag, "Type"),
      path: decodeURIComponent(new URL(attribute(tag, "Target"), `file:///${part}`).pathname.slice(1)),
    }));
  }
}
