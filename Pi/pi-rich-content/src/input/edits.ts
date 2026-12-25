import { LITERAL, type Lead } from "./block.ts";
import { isBlank, type Document, type Item } from "./document.ts";
import type { Point } from "./inline.ts";

/** The text of the editor and the place of its cursor. */
export interface Draft extends Point {
  readonly lines: readonly string[];
}

/** What a key makes of a draft. Undefined leaves the key to Pi's editor. */
export type Edit = (document: Document, at: Point) => Draft | undefined;

const FENCE = /^ *(?:`{3,}|~{3,})/;
const spaces = (count: number): string => " ".repeat(Math.max(0, count));
const numberOf = ({ digits }: Item): number | undefined => (digits === undefined ? undefined : Number(digits));

/** The marker of an item with another number, padded with zeros only where the old one was. */
function markerOf({ digits, gap, sign }: Item, number: number | undefined): string {
  if (digits === undefined || number === undefined) return sign + gap;
  const width = digits.length > 1 && digits.startsWith("0") ? digits.length : 0;
  return String(number).padStart(width, "0") + sign + gap;
}

/** The marker of the item that follows one. A list that repeats a number goes on repeating it. */
function nextMarker(item: Item): string {
  const number = numberOf(item);
  const before = item.list[item.list.indexOf(item) - 1];
  const repeats = before !== undefined && numberOf(before) === number;
  return markerOf(item, number === undefined ? undefined : number + Number(!repeats));
}

/** The lines of a document while an edit changes them. Whatever adds or removes lines comes last. */
class Rewrite {
  readonly lines: string[];
  readonly #document: Document;

  constructor(document: Document) {
    this.#document = document;
    this.lines = [...document.text];
  }

  /** Moves lines of an item to the right, or to the left as far as they are indented; signs of quotes stay in place. */
  shift(quotes: number, first: number, last: number, columns: number): void {
    for (let index = first; index <= last && columns; index++) {
      const text = this.lines[index] ?? "";
      const signs = this.#document.lines[index]?.leads.filter(({ kind }) => kind === "quote") ?? [];
      const at = signs[quotes - 1]?.to ?? 0;
      const rest = text.slice(at);
      if (isBlank(rest)) continue;
      const indent = rest.length - rest.trimStart().length;
      // A line at the margin goes on with a paragraph from there, wherever that moves.
      if (indent) this.lines[index] = text.slice(0, at) + spaces(indent + columns) + rest.trimStart();
    }
  }

  /** Gives an item another marker at another column; what is below its first line moves along. */
  mark(item: Item, marker: string, from = item.from): void {
    const text = this.lines[item.line] ?? "";
    const rest = text.slice(item.content - item.task.length);
    this.lines[item.line] = text.slice(0, Math.min(from, item.from)) + spaces(from - item.from) + marker + rest;
    this.shift(item.quotes, item.line + 1, item.last, from + marker.length + item.task.length - item.content);
  }

  /** Numbers items anew as long as they count on from the one before, which was `before` and is `now`. */
  renumber(items: readonly Item[], before: number | undefined, now: number): void {
    if (before === undefined) return;
    for (const [index, item] of items.entries()) {
      if (numberOf(item) !== before + index + 1) return;
      this.mark(item, markerOf(item, now + index + 1));
    }
  }
}

const after = (item: Item): Item[] => item.list.slice(item.list.indexOf(item) + 1);
const lastChild = (document: Document, item: Item): Item | undefined =>
  document.lines.slice(item.line, item.last + 1).findLast((line) => line.item?.parent === item)?.item;

/** The marks and indentation of a line for one below it: quotes go on, and `marker` stands for the innermost item. */
function carried(text: string, leads: readonly Lead[], content: number, marker?: string): string {
  let at = 0;
  let prefix = "";
  leads.forEach(({ from, kind, to }, index) => {
    const sign = kind === "quote" ? text.slice(from, to).padEnd(to === text.length ? 2 : 1) : spaces(to - from);
    prefix += text.slice(at, from) + (marker !== undefined && index === leads.length - 1 ? marker : sign);
    at = to;
  });
  return prefix + text.slice(at, content);
}

/** Splits a line at the cursor; the rest goes below, behind `prefix`. */
function split(rewrite: Rewrite, { col, line }: Point, prefix: string, rest?: string): Draft {
  const text = rewrite.lines[line] ?? "";
  rewrite.lines.splice(line, 1, text.slice(0, col), prefix + (rest ?? text.slice(col)));
  return { lines: rewrite.lines, line: line + 1, col: prefix.length };
}

/** On a line with nothing behind its marks: out of the innermost item by one level, or out of the quote. */
function leave(document: Document, line: number, leads: readonly Lead[], item: Item | undefined): Draft | undefined {
  const lead = leads.at(-1);
  const out = lead?.kind === "item" ? outdent(document, { line, col: 0 }) : undefined;
  if (out) return out;
  const rewrite = new Rewrite(document);
  if (lead?.kind === "item" && item) rewrite.renumber(after(item), numberOf(item), Number(item.digits) - 1);
  const stay = leads.slice(0, lead?.kind === "quote" ? leads.findLastIndex(({ kind }) => kind === "item") + 1 : -1);
  const text = document.text[line]?.slice(0, lead ? (leads[stay.length]?.from ?? 0) : item?.from) ?? "";
  rewrite.lines[line] = text;
  const above = document.text[line - 1];
  const apart = above === undefined || isBlank(above.replace(/^[ >]*/, "")) || stay.at(-1)?.kind === "item";
  if (apart) return { lines: rewrite.lines, line, col: text.length };
  // Without an empty line in between, Markdown takes what comes next for more of the item or quote.
  rewrite.lines.splice(line, 0, text.trimEnd());
  return { lines: rewrite.lines, line: line + 1, col: text.length };
}

/** Enter: an item, a task, a quote and the indentation of code go on; an empty one ends. */
export const newline: Edit = (document, { col, line }) => {
  const { block, content, item, leads } = document.lines[line] ?? {};
  const text = document.text[line];
  if (!block || !leads || content === undefined || text === undefined || block.kind === "plain") return undefined;
  const rewrite = new Rewrite(document);
  if (LITERAL.has(block.kind)) {
    const indent = text.length - text.slice(content).trimStart().length;
    const prefix = carried(text, leads, indent).slice(0, col);
    return prefix ? split(rewrite, { line, col }, prefix) : undefined;
  }
  const lead = leads.at(-1);
  // A quote sign without its space was typed as an empty line of the quote, which goes on.
  const ends = lead
    ? col > lead.from + 1 && (item?.line !== line || item.last === line)
    : item && content > 0 && col >= content;
  if (ends && isBlank(text.slice(content))) return leave(document, line, leads, item);
  const sign = block.kind === "heading" ? /^#+ +/.exec(text.slice(content))?.[0] : undefined;
  // At the start of a heading a line opens above it, and the heading stays one.
  if (sign && col >= content && col <= content + sign.length) {
    rewrite.lines.splice(line, 0, carried(text, leads, content).trimEnd());
    return { lines: rewrite.lines, line: line + 1, col };
  }
  if (lead?.kind !== "item" || !item) {
    const prefix = carried(text, leads, content);
    return prefix && col >= content ? split(rewrite, { line, col }, prefix) : undefined;
  }
  if (col <= item.from) return undefined;
  const cut = Math.max(col, content);
  const task = item.task && item.task.replace(/[xX]/, " ").padEnd(4);
  const prefix = carried(text, leads, content, nextMarker(item) + task);
  const number = numberOf(item);
  if (nextMarker(item) !== markerOf(item, number)) rewrite.renumber(after(item), number, (number ?? 0) + 1);
  rewrite.shift(item.quotes, line + 1, item.last, prefix.length - content);
  return split(rewrite, { line, col: cut }, prefix, text.slice(cut).trimStart());
};

/** Tab: an item goes under the one before it, with everything in it, and counts on from the items there. */
export const indent: Edit = (document, { col, line }) => {
  const item = document.lines[line]?.item;
  const above = item?.list[item.list.indexOf(item) - 1];
  if (!item || !above) return undefined;
  const rewrite = new Rewrite(document);
  const last = lastChild(document, above);
  const marker = last ? nextMarker(last) : markerOf(item, 1);
  const from = last?.from ?? above.content - above.task.length;
  rewrite.renumber(after(item), numberOf(item), Number(item.digits) - 1);
  rewrite.mark(item, marker, from);
  return moved(rewrite, document, { col, line });
};

/** Shift+Tab: an item becomes the next one after its parent; the items below it become its own. */
export const outdent: Edit = (document, { col, line }) => {
  const item = document.lines[line]?.item;
  const parent = item?.parent;
  if (!item || !parent || item.line === parent.line) return undefined;
  const rewrite = new Rewrite(document);
  const marker = nextMarker(parent);
  const number = numberOf(parent);
  if (marker !== markerOf(parent, number)) rewrite.renumber(after(parent), number, (number ?? 0) + 1);
  const below = after(item);
  const child = lastChild(document, item);
  rewrite.renumber(below, numberOf(item), (child?.sign === item.sign && numberOf(child)) || 0);
  const deeper = parent.from + marker.length - item.from;
  const last = below.at(-1)?.last;
  if (last !== undefined && deeper > 0) rewrite.shift(item.quotes, item.last + 1, last, deeper);
  rewrite.mark(item, marker, parent.from);
  return moved(rewrite, document, { col, line });
};

/** The cursor stays with the character it was at. */
function moved(rewrite: Rewrite, document: Document, { col, line }: Point): Draft {
  const [before = "", now = ""] = [document.text[line], rewrite.lines[line]];
  const { content = 0 } = document.lines[line] ?? {};
  const rest = before.length - Math.max(col, content);
  return { lines: rewrite.lines, line, col: Math.max(0, now.length - rest) };
}

/** The column where the text of a line begins, behind its marks and its own indentation. */
function indentOf(document: Document, line: number): number {
  const text = document.text[line] ?? "";
  return text.length - text.slice(document.lines[line]?.content).trimStart().length;
}

/** The last sign of a closing fence. It goes where the block began, however far the code above it is indented. */
export function closeFence(document: Document, { col, line }: Point, sign: string): Draft | undefined {
  const { block, content = 0, first = line } = document.lines[line] ?? {};
  const text = document.text[line] ?? "";
  const from = indentOf(document, first);
  const fence = /^(`+|~+)/.exec(document.text[first]?.slice(from) ?? "")?.[0];
  if (block?.kind !== "code" || first === line || (text.slice(content, col) + sign).trim() !== fence) return undefined;
  const to = content + from - (document.lines[first]?.content ?? 0);
  if (text.slice(col).trim() || indentOf(document, line) <= to) return undefined;
  const closed = text.slice(0, to) + fence;
  return { lines: document.text.with(line, closed), line, col: closed.length };
}

/** Backspace: at the start of a line its mark goes first; behind code, a table or a formula the cursor only steps back. */
export const backspace: Edit = (document, { col, line }) => {
  const { block, content, first = line, item, leads } = document.lines[line] ?? {};
  const text = document.text[line];
  if (!block || !leads || content === undefined || text === undefined || block.kind === "plain") return undefined;
  const rewrite = new Rewrite(document);
  const without = (from: number, to: number): Draft => {
    rewrite.lines[line] = text.slice(0, from) + text.slice(to);
    return { lines: rewrite.lines, line, col: from };
  };
  const lead = leads.at(-1);
  if (lead && col === content && lead.to === content) {
    if (lead.kind === "item" && item) rewrite.renumber(after(item), numberOf(item), Number(item.digits) - 1);
    return without(lead.from, lead.to);
  }
  const sign = block.kind === "heading" ? /^#+ +/.exec(text.slice(content))?.[0] : undefined;
  if (sign && col === content + sign.length) return without(content, col);
  if (LITERAL.has(block.kind) && col > content && isBlank(text.slice(content, col))) {
    // One level of indentation at a time: back to where a line above begins.
    const lines = document.text.slice(first, line).flatMap((other, index) => (isBlank(other) ? [] : first + index));
    const level = lines.map((other) => indentOf(document, other)).findLast((indent) => indent < col);
    return without(Math.max(content, level ?? 0), col);
  }
  const above = document.text[line - 1];
  const { block: before } = document.lines[line - 1] ?? {};
  if (!before || above === undefined || col !== content) return undefined;
  const apart = before !== block && (LITERAL.has(before.kind) || before.kind === "table");
  const fenced = (before.kind === "code" && FENCE.test(above)) || (block.kind === "code" && FENCE.test(text));
  if ((apart || fenced) && !isBlank(text) && !isBlank(above))
    return { lines: document.text, line: line - 1, col: above.length };
  if (!content || lead || !item) return undefined;
  rewrite.lines.splice(line - 1, 2, above + text.slice(content));
  return { lines: rewrite.lines, line: line - 1, col: above.length };
};
