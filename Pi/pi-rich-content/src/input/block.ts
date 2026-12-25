import { parseDraft } from "../pictures/references.ts";
import { inlineSpans, type Construct, type Links, type Point, type Shown, type Span, type Style } from "./inline.ts";

/** A mark before the content of a line: the sign of a quote, or the marker of an item with its checkbox. */
export interface Lead {
  readonly kind: "quote" | "item";
  readonly from: number;
  readonly to: number;
  /** The column of the checkbox. */
  readonly task?: number;
}

/** A line as the draft holds it, and where its content begins. `depth` counts the items it is in. */
export interface SourceLine {
  readonly text: string;
  readonly content: number;
  readonly leads: readonly Lead[];
  readonly depth: number;
}

export type BlockKind =
  | "blank"
  | "code"
  | "definition"
  | "heading"
  | "html"
  | "indented"
  | "math"
  | "plain"
  | "rule"
  | "table"
  | "text"
  /** Not a block of its own: the line that makes a heading of the paragraph above it. */
  | "underline";

/** What stands in these blocks is shown as it is written, and its lines belong to no list or quote of their own. */
export const LITERAL: ReadonlySet<BlockKind> = new Set(["code", "html", "indented", "math"]);

const LINKING: ReadonlySet<BlockKind> = new Set(["heading", "table", "text"]);

export interface BlockSource {
  readonly kind: BlockKind;
  readonly lines: readonly SourceLine[];
  /** False for a fence or formula that nothing ends. */
  readonly closed: boolean;
}

interface BlockLine extends SourceLine {
  readonly spans: readonly Span[];
}

const BULLETS = "•◦▪";
const HEADS = ["", "", "▌ ", "▸ ", "· ", "› "];
/** The languages of fences that show a picture instead of their code. */
const DRAWN = /^(?:math|mermaid)$/i;
type Alignment = "left" | "right" | "center";

const literal =
  (style?: Style) =>
  (line: SourceLine): Span[] => [{ from: line.content, to: line.text.length, styles: style ? [style] : [] }];
const size = ({ from, to }: Construct): number => (to.line - from.line) * 1e6 + to.col - from.col;
/** How far one place is behind another in the order of the text; only the sign counts. */
const order = (one: Point, other: Point): number => one.line - other.line || one.col - other.col;

/** The signs of quotes and items, which show as they are written while the cursor is on them. */
function leadSpans({ depth, leads, text }: SourceLine, line: number): Span[] {
  const items = leads.filter(({ kind }) => kind === "item");
  return leads.flatMap((lead): Span[] => {
    const { from, kind, task, to } = lead;
    const of = { from: { line, col: from }, to: { line, col: to }, leads: true };
    if (kind === "quote") return [{ from, to, styles: ["quoteBorder"], shown: "│".padEnd(to - from), of }];
    const numbered = /\d/.test(text.charAt(from));
    const marker = { from, to: numbered && task !== undefined ? task : to, styles: ["listBullet"] as const };
    if (task !== undefined) {
      const box = text.charAt(task + 1) === " " ? "☐ " : "☑ ";
      return [...(numbered ? [marker] : []), { ...marker, from: numbered ? task : from, to, shown: box, of }];
    }
    const nesting = depth - items.length + items.indexOf(lead);
    return [numbered ? marker : { ...marker, shown: BULLETS.charAt(nesting % 3).padEnd(to - from), of }];
  });
}

/** One block of a draft. It knows its lines, but not where it stands, so it stays the same when it moves. */
export class Block {
  readonly kind: BlockKind;
  readonly lines: readonly BlockLine[];
  /** The Markdown of a formula or diagram, which is drawn in place of the whole block. */
  readonly picture: string | undefined;
  /** The text of code, and what its fence says about it, beginning with the language. */
  readonly code: { readonly info: string; readonly language: string; readonly text: string } | undefined;
  readonly columns: readonly Alignment[];
  /** The addresses that the draft defines, if this block may name one of them. */
  readonly links: Links | undefined;
  readonly #constructs: readonly Construct[];

  constructor(source: BlockSource, links: Links) {
    const { closed, kind, lines } = source;
    this.kind = kind;
    const last = lines.at(-1);
    const whole = {
      from: { line: 0, col: lines[0]?.content ?? 0 },
      to: { line: lines.length - 1, col: last?.text.length ?? 0 },
    };
    const content = lines.map((line) => line.text.slice(line.content));
    if (kind === "code") {
      const [, info = "", language = ""] = /^ *(?:`+|~+) *(([^\s`]*).*?) *$/.exec(content[0] ?? "") ?? [];
      this.code = { info, language, text: content.slice(1, closed ? -1 : undefined).join("\n") };
    }
    if (closed && (kind === "math" || DRAWN.test(this.code?.language ?? ""))) this.picture = content.join("\n");
    this.links = LINKING.has(kind) && content.some((text) => text.includes("[")) ? links : undefined;
    const spans = this.#spans(source, whole, links);
    this.columns = kind === "table" ? alignments(content[1] ?? "") : [];
    this.lines = lines.map((line, index) => ({
      ...line,
      spans: covering(line, [...leadSpans(line, index), ...(spans[index] ?? [])]),
    }));
    const marked = this.lines.flatMap((line) => line.spans.flatMap(({ of }) => of ?? []));
    this.#constructs = [...new Set(this.picture ? [...marked, whole] : marked)];
  }

  get marked(): boolean {
    return this.#constructs.length > 0;
  }

  /** The smallest construct that holds the character under the cursor, or else one that ends there. */
  constructAt(cursor: Point): Construct | undefined {
    const under = this.#constructs.filter(({ from, to }) => order(from, cursor) <= 0 && order(cursor, to) < 0);
    const before = this.#constructs.filter(({ leads, to }) => !leads && order(cursor, to) === 0);
    return (under.length ? under : before).reduce<Construct | undefined>(
      (least, next) => (least && size(least) <= size(next) ? least : next),
      undefined,
    );
  }

  /** The spans of each line behind its leads. */
  #spans({ closed, lines }: BlockSource, whole: Construct, links: Links): Span[][] {
    const rule = (line: SourceLine | undefined, label = ""): Span[] =>
      line ? [{ from: line.content, to: line.text.length, styles: ["mark"], shown: { rule: label }, of: whole }] : [];
    if (this.kind === "text") return textSpans(lines, links);
    if (this.kind === "heading") return headingSpans(lines, links, whole);
    if (this.kind === "table") return tableSpans(lines, links);
    if (this.kind === "rule") return lines.map((line) => rule(line));
    if (this.kind === "code")
      return lines.map((line, index) => {
        if (index === 0) return rule(line, this.code?.info || "code");
        return closed && index === lines.length - 1 ? rule(line) : literal("codeBlock")(line);
      });
    if (this.kind === "indented" || this.kind === "math") return lines.map(literal("codeBlock"));
    return lines.map(literal(this.kind === "definition" ? "mark" : undefined));
  }
}

/** Fills what no span covers: the indentation between marks. */
function covering({ text }: SourceLine, spans: readonly Span[]): Span[] {
  let at = 0;
  const all = spans.flatMap((span) => {
    const gap = span.from > at ? [{ from: at, to: span.from, styles: [] }] : [];
    at = span.to;
    return [...gap, span];
  });
  return at < text.length ? [...all, { from: at, to: text.length, styles: [] }] : all;
}

/** A paragraph. A line that is nothing but paths of pictures shows them. */
function textSpans(lines: readonly SourceLine[], links: Links): Span[][] {
  const quoted = lines[0]?.leads.some(({ kind }) => kind === "quote");
  const spans = inlineSpans(
    lines.map(({ text, content: from }) => ({ text, from })),
    quoted ? ["quote", "italic"] : [],
    links,
  );
  parseDraft(lines.map(({ text, content }) => text.slice(content)).join("\n"), (index, images) => {
    const line = lines[index];
    if (!line) return;
    const [from, to] = [line.content, line.text.length];
    const of = { from: { line: index, col: from }, to: { line: index, col: to } };
    spans[index] = [{ from, to, styles: ["link"], shown: { images }, of }];
  });
  return spans;
}

function headingSpans(lines: readonly SourceLine[], links: Links, whole: Construct): Span[][] {
  const [first] = lines;
  if (!first) return [];
  const mark = (from: number, to: number, shown: Shown): Span => ({ from, to, styles: ["mark"], shown, of: whole });
  const [sign = ""] = /^ *#+ +/.exec(first.text.slice(first.content)) ?? [];
  const level = sign.trim().length || (/=/.test(lines.at(-1)?.text ?? "") ? 1 : 2);
  const styles: Style[] = level === 1 ? ["heading", "bold", "underline"] : ["heading", "bold"];
  const inline = (text: string, from: number) => inlineSpans([{ text, from }], styles, links)[0] ?? [];
  if (!sign)
    return lines.map(({ content, text }, index) =>
      index < lines.length - 1 ? onLine(inline(text, content), index) : [mark(content, text.length, { rule: "" })],
    );
  const from = first.content + sign.length;
  const text = first.text.slice(0, Math.max(from, first.text.replace(/(?<= )#+ *$| +$/, "").trimEnd().length));
  const tail = text.length < first.text.length ? [{ ...mark(text.length, first.text.length, ""), closes: true }] : [];
  return [
    [{ ...mark(first.content, from, HEADS[level - 1] ?? ""), styles: ["heading"] }, ...inline(text, from), ...tail],
  ];
}

function alignments(delimiters: string): Alignment[] {
  return delimiters
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => {
      const ends = cell.trim().replace(/^(:?)-+(:?)$/, "$1-$2");
      if (ends === ":-:") return "center";
      return ends === "-:" ? "right" : "left";
    });
}

/** Rows whose bars line up; the line below the head is a rule until the cursor is on it. */
function tableSpans(lines: readonly SourceLine[], links: Links): Span[][] {
  return lines.map((line, index) => {
    const { content, text } = line;
    const at = { from: { line: index, col: content }, to: { line: index, col: text.length } };
    if (index === 1)
      return [{ from: content, to: text.length, styles: ["codeBlockBorder"], shown: { bar: -1 }, of: at }];
    const leading = /^ *\|/.test(text.slice(content));
    const bars = [...text.slice(content).matchAll(/(?<!\\)\|/g)].map((bar) => content + bar.index);
    const edges = [...(leading ? [] : [content - 1]), ...bars, ...(/\| *$/.test(text) ? [] : [text.length])];
    return edges.flatMap((bar, column): Span[] => {
      const next = edges[column + 1] ?? text.length;
      const here: Span[] =
        text[bar] === "|" && bar >= content
          ? [{ from: bar, to: bar + 1, styles: ["codeBlockBorder"], shown: { bar: column } }]
          : [];
      const cell = { text: text.slice(0, next), from: Math.min(bar + 1, next) };
      return [...here, ...onLine(inlineSpans([cell], index ? [] : ["bold"], links)[0] ?? [], index)];
    });
  });
}

/** Spans of a line that was read on its own, placed on its line of the block. */
function onLine(spans: readonly Span[], line: number): Span[] {
  const placed = new Map<Construct, Construct>();
  return spans.map((span) => {
    if (!span.of) return span;
    const { from, to } = span.of;
    const of = placed.get(span.of) ?? { from: { ...from, line }, to: { ...to, line } };
    placed.set(span.of, of);
    return { ...span, of };
  });
}
