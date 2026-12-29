import { renderLatex, sliceByColumn, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { ShownText } from "../host/selections.ts";
import { blocksOf } from "../markdown/block-rows.ts";
import { headingPrefix, type Token } from "../markdown/layout.ts";
import type { NativeMarkdown } from "../markdown/render-frame.ts";
import { copiedCell, rolesOf, textColumns } from "../markdown/selection.ts";
import type { DrawnLetters } from "./drawn-text.ts";
import { letters } from "./equal-passages.ts";

export interface Part {
  readonly id: string;
  readonly name: string;
  readonly first: number;
  last: number;
  readonly raw: string;
  readonly parent?: Part;
  readonly children: Part[];
  readonly column?: number;
  readonly titles?: boolean;
  readonly area?: readonly Part[][];
  readonly literal?: string;
  readonly blocks?: readonly Token[];
}

const known = new WeakMap<readonly string[], AnswerParts>();
const BULLET = /^(\s*)(?:[•◦▪☑☐+*-]|\d+[.)])\s/;
const language = ({ lang }: Token) => lang?.split(/\s+/)[0]?.toLowerCase();
function kindOf(token: Token): string {
  switch (token.type) {
    case "code": {
      const lang = language(token);
      return lang === "mermaid" ? "Diagram" : lang === "math" ? "Formula" : lang ? "Code · " + lang : "Code";
    }
    case "latexBlock":
      return "Formula";
    case "blockquote":
      return "Quote";
    case "heading":
      return "Heading";
    case "table":
      return "Table";
    case "list":
      return "List";
    default:
      return "Paragraph";
  }
}

/** Read inline content before Pi wraps it. Never request a formula picture or count it against the answer again. */
function inlineWords(markdown: NativeMarkdown, block: Token, copied: string): string {
  const plain = (token: Token): Token => {
    if (token.type === "latex" && token.text && !token.pending) {
      const latex = "$" + token.text + "$";
      const text = copied.includes(latex)
        ? latex
        : markdown.options.renderLatex === false
          ? token.raw
          : (renderLatex(token.text) ?? token.raw);
      return { type: "text", raw: token.raw, text, formula: true };
    }
    return token.tokens ? { ...token, tokens: token.tokens.map(plain) } : token;
  };
  const tokens = block.tokens ?? [block];
  return stripTerminalSequences(markdown.renderInlineTokens(tokens.map(plain))).trimEnd();
}

/** Read only prose, retaining the bullets Pi drew. A different text or a non-prose block belongs to Copy. */
export function unwrapped({ component, width }: ShownText, part: Part, copied: string): string {
  if (!part.blocks || !copied.includes("\n")) return copied;
  // SAFETY: the adapter checks Pi's inline renderer before it draws a block.
  const markdown = component as unknown as NativeMarkdown;
  const rows = copied.split("\n");
  const out: string[] = [];
  let at = 0;
  const read = (blocks: readonly Token[], item = false, quoted = false): boolean =>
    blocks.every((block) => {
      if (block.type === "checkbox") return true;
      if (block.type === "blockquote") return read(block.tokens ?? [], item, true);
      if (block.type === "list") return !!block.items?.every((one) => read(one.tokens, true, quoted));
      // Copy already returns one line per source line of code and one per row of a table.
      if (block.type === "space" || block.type === "table" || kindOf(block).startsWith("Code")) {
        const count = block.type === "table" ? 1 + (block.rows?.length ?? 0) : (block.text ?? "").split("\n").length;
        if (at + count > rows.length) return false;
        for (let i = 0; i < count; i++) out.push(rows[at++]!);
        return true;
      }
      if (block.type !== "paragraph" && block.type !== "heading" && block.type !== "text") return false;
      while (at < rows.length && !rows[at]!.trim()) {
        out.push("");
        at++;
      }
      const head = (rows[at] ?? "").slice(at && !quoted ? markdown.paddingX : 0);
      const bullet = item ? (BULLET.exec(head)?.[0] ?? /^ */.exec(head)![0]) : "";
      const prefix = block.type === "heading" ? headingPrefix(block.depth ?? 1, width - 2 * markdown.paddingX) : bullet;
      const words = inlineWords(markdown, block, copied);
      const expected = letters(prefix + words);
      let count = 0;
      while (count < expected.length && at < rows.length) {
        const row = letters(rows[at++]!);
        if (!expected.startsWith(row, count)) return false;
        count += row.length;
      }
      out.push(prefix + words.replaceAll("\n", "\n" + " ".repeat(bullet.length)));
      return count === expected.length;
    });
  // A break written behind the last words is a row without any.
  const isRead = read(part.blocks, part.name.startsWith("Item ")) && rows.slice(at).every((row) => !row.trim());
  return isRead ? out.join("\n") : copied;
}

/** The mark before a lower title is drawn for its level. Nobody wrote it. */
export const withoutMark = ({ blocks, name }: Part, text: string): string =>
  name === "Heading" && (blocks?.[0]?.depth ?? 1) > 2 ? text.replace(/^ *[▌▸·›] /, "") : text;

function child(parent: Part, part: Omit<Part, "id" | "parent" | "children">): Part {
  const nested = { ...part, id: parent.id + "/" + parent.children.length, children: [], parent };
  parent.children.push(nested);
  return nested;
}

/** The cells of two corners are not a run: a drag must keep the same columns in each intervening row. */
export function rectangle(from: Part, to: Part): Part | undefined {
  const table = from.parent?.parent;
  if (!table || table !== to.parent?.parent || from.column === undefined || to.column === undefined) return;
  const [a, b] = [table.children.indexOf(from.parent!), table.children.indexOf(to.parent!)];
  const [top, bottom] = [Math.min(a, b), Math.max(a, b)];
  const [left, right] = [Math.min(from.column, to.column), Math.max(from.column, to.column)];
  const area = table.children.slice(top, bottom + 1).map((row) => row.children.slice(left, right + 1));
  const first = area[0]?.[0],
    last = area.at(-1)?.at(-1);
  if (!first || !last) return;
  const range = (name: string, start: number, end: number) =>
    name + (start === end ? " " + (start + 1) : "s " + (start + 1) + "–" + (end + 1));
  return {
    id: first.id + ":" + last.id,
    name: range("Row", top, bottom) + ", " + range("column", left, right),
    first: first.first,
    last: last.last,
    raw: table.raw,
    parent: table,
    children: [],
    area,
  };
}

/** Only the answers that the user touches need a tree. It lives no longer than Pi's rows. */
export class AnswerParts {
  readonly roots: Part[] = [];
  readonly #byId = new Map<string, Part>();

  find(id: string): Part | undefined {
    const [start, end, more] = id.split(":");
    const first = start && this.#byId.get(start);
    if (!first || more !== undefined) return;
    if (end === undefined) return first;
    const last = this.#byId.get(end);
    return last && rectangle(first, last);
  }
  readonly #rows: readonly string[];
  readonly #parts: (Part | undefined)[] = [];
  readonly #streaming: boolean;
  readonly #spans = new WeakMap<Part, DrawnLetters[]>();

  static of(text: ShownText): AnswerParts {
    const streaming = !!text.message && Reflect.get(text.message, "isStreaming") === true;
    const cached = known.get(text.rows);
    if (cached && cached.#streaming === streaming) return cached;
    const parts = new AnswerParts(text, streaming);
    known.set(text.rows, parts);
    return parts;
  }

  private constructor(text: ShownText, streaming: boolean) {
    this.#rows = text.rows;
    this.#streaming = streaming;
    const tokens = blocksOf(text);
    const trail: { depth: number; part: Part }[] = [];
    for (const [index, { token, first, last }] of tokens.entries()) {
      const depth = token.type === "heading" ? (token.depth ?? 1) : Infinity;
      while (trail.length && trail.at(-1)!.depth >= depth) trail.pop();
      if (streaming && index === tokens.length - 1) break;
      const name = kindOf(token);
      const raw = token.raw.trimEnd();
      const literal =
        name === "Diagram"
          ? token.text
          : name === "Formula"
            ? token.type === "code"
              ? "$$\n" + token.text + "\n$$"
              : raw
            : undefined;
      const blocks = ["paragraph", "heading", "blockquote", "list", "text"].includes(token.type) ? [token] : undefined;
      const own = { name, first, last, raw, literal, blocks };
      const parent = trail.at(-1)?.part;
      const part: Part = parent ? child(parent, own) : { ...own, id: String(this.roots.length), children: [] };
      if (!parent) this.roots.push(part);
      if (token.type === "heading") {
        const section = { ...part, name: "Section", blocks: undefined };
        const siblings = parent?.children ?? this.roots;
        siblings[siblings.length - 1] = section;
        child(section, own);
        trail.push({ part: section, depth });
      }
      if (token.type === "list") this.#items(part, token);
      if (token.type === "table") this.#cells(part);
      for (const entry of trail) entry.part.last = last;
    }
    const visit = (part: Part): void => {
      this.#byId.set(part.id, part);
      if (part.column === undefined) this.#parts.fill(part, part.first, part.last + 1);
      for (const nested of part.children) visit(nested);
    };
    this.#parts.length = this.#rows.length;
    for (const part of this.roots) visit(part);
  }

  #items(list: Part, token: Token): void {
    const items = token.items ?? [];
    const heads: number[] = [];
    for (let row = list.first; row <= list.last; row++) {
      const match = BULLET.exec(stripTerminalSequences(this.#rows[row]!));
      if (match) heads.push(row);
    }
    const margin = (row: number) => BULLET.exec(stripTerminalSequences(this.#rows[row]!))?.[1]?.length ?? -1;
    const starts = heads.filter((row) => margin(row) === margin(list.first));
    if (starts.length !== items.length) return;
    for (const [index, first] of starts.entries()) {
      let last = (starts[index + 1] ?? list.last + 1) - 1;
      while (last > first && !stripTerminalSequences(this.#rows[last]!).trim()) last--;
      const item = items[index]!;
      const node = child(list, {
        first,
        last,
        name: "Item " + (index + 1),
        raw: item.raw.trimEnd(),
        blocks: item.tokens,
      });
      const nested = item.tokens.find((part) => part.type === "list");
      // A wrapped row can begin like an entry, as in "5 - 3". The nested ones are the last to stand so far left.
      const inside = heads.filter((row) => row > first && row <= last);
      const left = Math.min(...inside.map(margin));
      const start = nested && inside.filter((row) => margin(row) === left).at(-nested.items!.length);
      if (start !== undefined && nested) {
        child(node, {
          first,
          last: start - 1,
          name: node.name,
          raw: item.raw.split("\n")[0]!,
          blocks: item.tokens.slice(0, item.tokens.indexOf(nested)),
        });
        this.#items(child(node, { first: start, last, name: "List", raw: nested.raw, blocks: [nested] }), nested);
      }
    }
  }

  #cells(table: Part): void {
    const roles = rolesOf(this.#rows);
    for (let first = table.first; first <= table.last; first++) {
      const cells = roles[first]?.find((role) => role.kind === "table");
      if (!cells) continue;
      let last = first;
      while (roles[last + 1]?.some((role) => role.kind === "table" && role.continued)) last++;
      const add = (titles: boolean) => {
        const name = "Row " + (table.children.length + 1);
        const row = child(table, { first, last, name, raw: table.raw, titles });
        for (const column of cells.cells.keys())
          child(row, { first, last, name: name + ", column " + (column + 1), raw: table.raw, column, titles });
      };
      if (cells.titles) add(true);
      add(false);
      first = last;
    }
  }

  at(row: number, column: number, spot = false): Part | undefined {
    const part = this.#parts[row];
    if (!part) return;
    const table = rolesOf(this.#rows)[row]?.find((role) => role.kind === "table");
    if (table && part.parent?.name === "Table") {
      const contains = ([from, to]: readonly [number, number]) =>
        column >= from + table.column && column < to + table.column;
      const first = table.firstColumn ?? 0;
      const title = table.titles?.columns.findIndex(contains) ?? -1;
      if (title >= 0) return part.parent.children[0]?.children[first + title];
      const value = table.columns.findIndex(contains);
      return value < 0 ? part : part.children[first + value];
    }
    if (part.name === "Heading" && !spot && part.parent?.children.length !== 1 && !this.#streaming) return part.parent;
    return part;
  }

  spans(part: Part, { left, top }: Pick<ShownText, "left" | "top">): DrawnLetters[] {
    if (part.area) return part.area.flatMap((row) => row.flatMap((cell) => this.spans(cell, { left, top })));
    const position = (spans: DrawnLetters[]) =>
      spans.map(({ row, from, to, letters }) => ({ row: top + row, from: left + from, to: left + to, letters }));
    const known = this.#spans.get(part);
    if (known) return position(known);
    const roles = rolesOf(this.#rows);
    const result: DrawnLetters[] = [];
    for (let row = part.first; row <= part.last; row++) {
      const line = this.#rows[row]!;
      const table = roles[row]?.find((role) => role.kind === "table");
      const titles = table?.titles?.columns.map(([start, end]) => [table.column + start, table.column + end] as const);
      const columns = part.titles ? (titles ?? []) : textColumns(roles[row] ?? [], visibleWidth(line));
      if (titles && part.titles === undefined) columns.push(...titles);
      for (const [index, [start, end]] of columns.entries()) {
        if (part.column !== undefined && (table?.firstColumn ?? 0) + index !== part.column) continue;
        const text = stripTerminalSequences(sliceByColumn(line, start, end - start, true));
        const letters = text.trim();
        if (!letters) continue;
        const from = start + visibleWidth(text) - visibleWidth(text.trimStart());
        result.push({ row, from, to: from + visibleWidth(letters), letters });
      }
    }
    this.#spans.set(part, result);
    return position(result);
  }

  /** A table cell may span several lines shared with other cells. A picture only has a source, no selectable letters. */
  words(part: Part, copy: (one: Part) => string): string {
    if (part.area) return part.area.map((row) => row.map((cell) => this.words(cell, copy)).join("\t")).join("\n");
    if (part.column !== undefined) return copiedCell(this.#rows, part.first, part.column, part.titles) ?? "";
    if (part.children[0]?.column !== undefined) return part.children.map((one) => this.words(one, copy)).join("\t");
    if (part.name === "Section") return part.children.map((one) => this.words(one, copy)).join("\n\n");
    return part.literal ?? copy(part);
  }
}
