import { hasChip } from "../messages/chips.ts";
import { isPromptDraft } from "../pictures/references.ts";
import { Block, type BlockKind, type BlockSource, type Lead, type SourceLine } from "./block.ts";
import type { Construct, Links, Point } from "./inline.ts";

export interface Item {
  /** The line with the marker, and the last one that holds something of the item. */
  readonly line: number;
  last: number;
  /** The columns of the marker and of the content behind it. */
  readonly from: number;
  readonly content: number;
  /** `-`, `*` or `+`, or the sign behind a number. */
  readonly sign: string;
  readonly digits: string | undefined;
  readonly gap: string;
  /** `[x] ` as it is written. */
  readonly task: string;
  /** The item this one is nested in, unless a quote lies between them. */
  readonly parent: Item | undefined;
  /** The items of its list, itself included. */
  readonly list: Item[];
  /** How many quotes it lies in. */
  readonly quotes: number;
}

interface DraftLine {
  readonly leads: readonly Lead[];
  /** Where the content begins, behind the marks and the indentation that belongs to an item. */
  readonly content: number;
  readonly item: Item | undefined;
  readonly block: Block;
  /** The first line of the block. */
  readonly first: number;
}

interface Container {
  /** The columns an item asks of its further lines; undefined for a quote. */
  readonly indent?: number;
  readonly item?: Item;
  /** The list that may go on among its children. */
  list?: { readonly type: string; readonly items: Item[] };
}

type Ends = (text: string) => boolean;
interface OpenBlock {
  readonly kind: BlockKind;
  readonly first: number;
  readonly lines: SourceLine[];
  /** Set for a block that takes every line until one ends it. */
  readonly ends?: Ends;
  closed?: boolean;
}

/** A line on its way through the scanner: what of it is read, and what was found. */
interface Reading {
  readonly text: string;
  readonly index: number;
  at: number;
  readonly leads: Lead[];
  /** It goes on with a paragraph from further left than the paragraph's quote or item asks. */
  lazy: boolean;
}

const QUOTE = /^ {0,3}(> ?)/;
const ITEM = /^( {0,3})([-+*]|(\d{1,9})([.)]))( +)(\[[ xX]\](?: +|$))?/;
const RULE = /^ {0,3}(?:(?:\* *){3,}|(?:- *){3,}|(?:_ *){3,})$/;
const HEADING = /^ {0,3}#{1,6} +[^ ]/;
const FENCE = /^ {0,3}(?:(`{3,})[^`]*|(~{3,}).*)$/;
const MATH = /^ {0,3}(?:(\$\$)|\\\[)(.*)$/;
const DOLLARS_END = /\$\$ *$/;
const BRACKET_END = /\\\] *$/;
/** One or two dashes below a line are a list or an option on its way, not the underline of a heading. */
const UNDERLINE = /^ {0,3}(?:={3,}|-{3,}) *$/;
const DEFINITION = /^ {0,3}(\[([^\]]+)\]): *(\S+)(?: +(?:"[^"]*"|'[^']*'|\([^)]*\)))? *$/;
const DELIMITERS = /^ {0,3}\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/;
const RAW_HTML = /^ {0,3}<(?:(pre|script|style|textarea)(?=[\s>]|$)|!--)/i;
const BLOCK_TAG =
  /^ {0,3}<\/?(?:address|article|aside|blockquote|body|center|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|ol|optgroup|option|p|param|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[\s/>]|$)/i;
/** Any other tag is a block only on a line of its own, and not within a paragraph. */
const LONE_TAG = /^ {0,3}<\/?[a-z][\w-]*(?:\s[^<>]*)?\/?> *$/i;

const SINGLE: ReadonlySet<BlockKind> = new Set(["blank", "definition", "heading", "rule"]);

export const isBlank = (text: string): boolean => text.trim() === "";
const indentOf = (text: string): number => /^ */.exec(text)?.[0].length ?? 0;
/** The cells of a row, whose bars no backslash escapes. */
const cells = (row: string): number =>
  row
    .trim()
    .replace(/^\||(?<!\\)\|$/g, "")
    .split(/(?<!\\)\|/).length;

/** Reads a draft line by line as CommonMark does: first the quotes and items a line goes on with, then what it begins. */
class Scanner {
  readonly #lines: readonly string[];
  readonly #read: { readonly line: Omit<DraftLine, "block" | "first">; readonly block: OpenBlock }[] = [];
  /** The last line that could end a display formula, for each of the two ways to write one. */
  readonly #lastEnds = new Map<RegExp, number>();
  readonly links: Record<string, { href: string; title: string }> = Object.create(null);
  readonly #root: Container = {};
  #open: Container[] = [];
  #block: OpenBlock | undefined;

  constructor(lines: readonly string[]) {
    this.#lines = lines;
    lines.forEach((text, index) => this.#line({ text, index, at: 0, leads: [], lazy: false }));
  }

  /** The lines with their blocks: `make` gives the block of these source lines. */
  place(make: (source: BlockSource) => Block): DraftLine[] {
    const made = new Map<OpenBlock, Block>();
    return this.#read.map(({ line, block: open }) => {
      const { closed = false, kind, lines } = open;
      const block = made.get(open) ?? make({ kind, lines, closed });
      made.set(open, block);
      return { ...line, block, first: open.first };
    });
  }

  get #within(): Container {
    return this.#open.at(-1) ?? this.#root;
  }

  #line(line: Reading): void {
    const depth = this.#continued(line);
    const inside = depth === this.#open.length;
    const block = this.#block;
    if (inside && block?.ends) {
      this.#add(block, line);
      if (block.ends(line.text.slice(line.at))) this.#end(block);
      return;
    }
    const goesOn = block?.kind === "text";
    if (!this.#begun(line, depth, goesOn && inside)) {
      line.lazy = goesOn && !inside && this.#leaf(line) === "text";
      if (!inside && !line.lazy) this.#close(depth);
    }
    this.#place(line, this.#leaf(line));
  }

  /** Passes the signs and indentation of the open quotes and items; says how many go on. */
  #continued(line: Reading): number {
    const { leads, text } = line;
    const ended = this.#open.findIndex(({ indent }) => {
      const rest = text.slice(line.at);
      if (indent !== undefined) {
        if (indentOf(rest) >= indent) line.at += indent;
        else if (!isBlank(rest)) return true;
        return false;
      }
      const sign = QUOTE.exec(rest);
      if (!sign?.[1]) return true;
      line.at += sign[0].length;
      leads.push({ kind: "quote", from: line.at - sign[1].length, to: line.at });
      return false;
    });
    return ended < 0 ? this.#open.length : ended;
  }

  /** Opens the quotes and items that begin on the line, in place of those from `depth` on. */
  #begun(line: Reading, depth: number, inParagraph: boolean): boolean {
    let begun = false;
    for (;;) {
      const rest = line.text.slice(line.at);
      const quote = QUOTE.exec(rest);
      const item = quote || RULE.test(rest) ? undefined : ITEM.exec(rest);
      // Within a paragraph a number is a number, unless it starts a list.
      const prose = inParagraph && !begun && (item?.[3] ?? "1") !== "1";
      if (!quote && (!item || prose)) return begun;
      if (!begun) this.#close(depth);
      begun = true;
      if (item) this.#beginItem(item, line);
      // What stands behind a checkbox is text, whatever it begins with.
      if (item?.[6]) return true;
      if (quote?.[1]) {
        line.at += quote[0].length;
        line.leads.push({ kind: "quote", from: line.at - quote[1].length, to: line.at });
        this.#within.list = undefined;
        this.#open.push({});
      }
    }
  }

  #beginItem(match: RegExpExecArray, line: Reading): void {
    const [whole, before = "", marker = "", digits, delimiter, gap = "", task = ""] = match;
    const within = this.#within;
    const from = line.at + before.length;
    const content = line.at + whole.length;
    const sign = delimiter ?? marker;
    if (within.list?.type !== sign) within.list = { type: sign, items: [] };
    const { items: list } = within.list;
    const quotes = this.#open.filter(({ indent }) => indent === undefined).length;
    const { index } = line;
    const item = {
      line: index,
      last: index,
      from,
      content,
      sign,
      digits,
      gap,
      task,
      parent: within.item,
      list,
      quotes,
    };
    list.push(item);
    this.#open.push({ indent: content - line.at - task.length, item });
    line.leads.push({ kind: "item", from, to: content, ...(task ? { task: content - task.length } : {}) });
    line.at = content;
  }

  #close(depth: number): void {
    this.#block = undefined;
    this.#open = this.#open.slice(0, depth);
  }

  #add(block: OpenBlock, { index, at, lazy, leads, text }: Reading): void {
    const items = this.#open.flatMap(({ item }) => item ?? []);
    const content = Math.min(at, text.length);
    if (!isBlank(text.slice(content))) for (const item of items) item.last = index;
    block.lines.push({ text, content, leads, depth: items.length });
    // Behind an empty line every item may go on. The line itself is in those that it is indented for.
    const within = items.findLast((item) => block.kind !== "blank" || item.content - item.task.length <= content);
    this.#read.push({ line: { leads, content, item: lazy ? undefined : within }, block });
  }

  /** What the rest of a line is, given the paragraph or table that is open. */
  #leaf({ at, index, lazy, leads, text }: Reading): BlockKind {
    const rest = text.slice(at);
    const open = this.#block?.kind;
    if (isBlank(rest)) return "blank";
    if (leads.at(-1)?.task !== undefined) return "text";
    if (open === "text" && !lazy && UNDERLINE.test(rest)) return "underline";
    if (open === "text" && !lazy && this.#isTable(rest)) return "table";
    if (RULE.test(rest)) return "rule";
    if (HEADING.test(rest)) return "heading";
    if (FENCE.test(rest)) return "code";
    if (this.#mathEnds(rest, index)) return "math";
    if (RAW_HTML.test(rest) || BLOCK_TAG.test(rest) || (open !== "text" && LONE_TAG.test(rest))) return "html";
    if (open === "text" || open === "table") return open;
    if (indentOf(rest) >= 4) return "indented";
    // The label of an attachment never names an address, also not before a colon.
    const [, label = ""] = DEFINITION.exec(rest) ?? [];
    return label && !hasChip(label) ? "definition" : "text";
  }

  #place(line: Reading, kind: BlockKind): void {
    const open = this.#block;
    if (open && (open.kind === kind || kind === "underline") && !open.ends) {
      if (kind === "underline") this.#pass({ ...open, kind: "heading" }, open.lines.length);
      this.#add(this.#block ?? open, line);
      if (kind === "underline") this.#block = undefined;
      return;
    }
    if (kind !== "blank") this.#within.list = undefined;
    const rest = line.text.slice(line.at);
    const head = open?.lines.at(-1);
    if (kind === "table" && open && head) {
      open.lines.pop();
      this.#pass({ kind, first: line.index - 1, lines: [head] }, 1);
      this.#add(this.#block ?? open, line);
      return;
    }
    if (kind === "definition") this.#define(rest);
    const ends = this.#ending(kind, rest, line.index);
    const block: OpenBlock = { kind, first: line.index, lines: [], ends };
    this.#add(block, line);
    this.#block = SINGLE.has(kind) ? undefined : block;
    if (kind !== "code" && ends?.(rest.replace(MATH, "$2"))) this.#end(block);
  }

  #end(block: OpenBlock): void {
    block.closed = true;
    this.#block = undefined;
  }

  /** How a block ends that takes every line until then. */
  #ending(kind: BlockKind, rest: string, index: number): Ends | undefined {
    if (kind === "math") return this.#mathEnds(rest, index);
    if (kind === "code") {
      const [, ticks, waves = ""] = FENCE.exec(rest) ?? [];
      const fence = ticks ?? waves;
      const end = new RegExp(`^ {0,3}${fence.charAt(0)}{${fence.length},} *$`);
      return (text) => end.test(text);
    }
    if (kind !== "html") return undefined;
    const raw = RAW_HTML.exec(rest);
    if (!raw) return isBlank;
    const end = raw[1] ? new RegExp(`</${raw[1]}\\s*>`, "i") : /-->/;
    return (text) => end.test(text);
  }

  /** How the display formula ends that opens here. One that never does is text, unless its sign stands alone. */
  #mathEnds(rest: string, index: number): Ends | undefined {
    const [opening, dollars, first = ""] = MATH.exec(rest) ?? [];
    if (opening === undefined) return undefined;
    const close = dollars ? DOLLARS_END : BRACKET_END;
    const ends = (text: string): boolean => close.test(text);
    const whole = ends(first) && !isBlank(first.replace(close, ""));
    return whole || isBlank(first) || index < this.#lastEnd(close) ? ends : undefined;
  }

  #lastEnd(close: RegExp): number {
    const last = this.#lastEnds.get(close) ?? this.#lines.findLastIndex((line) => close.test(line));
    this.#lastEnds.set(close, last);
    return last;
  }

  #define(rest: string): void {
    const [, , name = "", href = ""] = DEFINITION.exec(rest) ?? [];
    this.links[name.toLowerCase().replace(/\s+/g, " ")] ??= { href: href.replace(/^<(.*)>$/, "$1"), title: "" };
  }

  /** The last line of the open paragraph and this one are the head of a table. */
  #isTable(delimiters: string): boolean {
    const head = this.#block?.lines.at(-1);
    if (!head || !DELIMITERS.test(delimiters)) return false;
    const row = head.text.slice(head.content);
    return (row + delimiters).includes("|") && cells(row) === cells(delimiters);
  }

  /** Gives the last `count` lines read to another block, which is the open one from now on. */
  #pass(block: OpenBlock, count: number): void {
    const taken = this.#read.splice(-count, count);
    this.#read.push(...taken.map(({ line }) => ({ line, block })));
    this.#block = block;
  }
}

/** What a draft means: its blocks, the quotes and items its lines are in, and where all of it stands. */
export class Document {
  readonly text: readonly string[];
  readonly lines: readonly DraftLine[];
  readonly #blocks = new Map<string, Block>();
  /** The addresses it defines: the same object as before while they are the same. */
  readonly #links: Links = {};

  /** Blocks that did not change since `previous` are the same objects, with what was worked out for them. */
  constructor(lines: readonly string[], previous?: Document) {
    this.text = [...lines];
    const markdown = isPromptDraft(lines.find((line) => !isBlank(line)) ?? "");
    const scanner = new Scanner(markdown ? this.text : []);
    const before = previous ?? this;
    const links = JSON.stringify(before.#links) === JSON.stringify(scanner.links) ? before.#links : scanner.links;
    this.#links = links;
    const known = (source: BlockSource): Block => {
      const key = JSON.stringify(source);
      const same = this.#blocks.get(key) ?? before.#blocks.get(key);
      const block = same && (same.links ?? links) === links ? same : new Block(source, links);
      this.#blocks.set(key, block);
      return block;
    };
    this.lines = markdown
      ? scanner.place(known)
      : this.text.map((text, first) => {
          const block = known({ kind: "plain", lines: [{ text, content: 0, leads: [], depth: 0 }], closed: true });
          return { leads: [], content: 0, item: undefined, block, first };
        });
  }

  /** Whether anything in it shows otherwise than it is written. */
  get marked(): boolean {
    return this.lines.some(({ block }) => block.marked);
  }

  constructAt({ line, col }: Point): Construct | undefined {
    const placed = this.lines[line];
    return placed?.block.constructAt({ line: line - placed.first, col });
  }
}
