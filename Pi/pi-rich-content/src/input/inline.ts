import { Lexer, Marked, Tokenizer, type Token } from "marked";
import markedCjkFriendly from "marked-cjk-friendly";
import { mathExtensions } from "../documents/markdown-math.ts";
import { hasChip } from "../messages/chips.ts";

/** A place in a block: a line of it and a column. */
export interface Point {
  readonly line: number;
  readonly col: number;
}

/** Something written with marks, which show while the cursor is on it or right behind it. */
export interface Construct {
  readonly from: Point;
  readonly to: Point;
  /** The sign of a quote or the marker of an item: behind it begins the text, and the cursor there is not on it. */
  readonly leads?: boolean;
}

/** The colors of a Markdown theme, and one for marks that show. */
export type Style =
  | "bold"
  | "code"
  | "codeBlock"
  | "codeBlockBorder"
  | "heading"
  | "italic"
  | "link"
  | "listBullet"
  | "mark"
  | "quote"
  | "quoteBorder"
  | "strikethrough"
  | "underline";

/** What stands for a mark: a text, a rule over the row, a picture of a formula or of image files, the bar of a table. */
export type Shown =
  | string
  | { readonly rule: string }
  | { readonly formula: string }
  | { readonly images: readonly string[] }
  | { readonly bar: number };

/** A stretch of one line. Together the spans of a line cover it from its first to its last column. */
export interface Span {
  readonly from: number;
  readonly to: number;
  readonly styles: readonly Style[];
  /** Set for a mark: what is shown instead while the cursor is not in the construct it belongs to. */
  readonly shown?: Shown;
  readonly of?: Construct;
  /** A mark behind what it encloses stays with the text before it when a line wraps. */
  readonly closes?: boolean;
}

export type Links = Readonly<Record<string, { href: string; title: string }>>;

const STRICT_STRIKETHROUGH = /^(~~)(?=[^\s~])((?:\\.|[^\\])*?(?:\\.|[^\s~\\]))\1(?=[^~]|$)/;
const CJK_PUNCTUATION = /[\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65\u2018-\u201d\u2026]/;

/** The two rules in which Pi's own Markdown differs from marked. */
class DraftTokenizer extends Tokenizer {
  override url(source: string) {
    const token = super.url(source);
    const end = token?.raw.search(CJK_PUNCTUATION) ?? -1;
    return token && end >= 0 ? super.url(token.raw.slice(0, end)) : token;
  }

  override del(source: string) {
    const [raw, , text] = STRICT_STRIKETHROUGH.exec(source) ?? [];
    if (raw === undefined || text === undefined) return undefined;
    return { type: "del" as const, raw, text, tokens: this.lexer.inlineTokens(text) };
  }
}

const parser = new Marked();
parser.setOptions({ tokenizer: new DraftTokenizer() });
parser.use({ tokenizer: { emStrong: markedCjkFriendly().tokenizer?.emStrong }, extensions: mathExtensions(() => "") });

/** What a line ends with, if that is a formula or code. */
export function endOf(line: string): "code" | "math" | undefined {
  const type = new Lexer(parser.defaults).inlineTokens(line).at(-1)?.type;
  if (type === "inlineMath") return "math";
  return type === "codespan" ? "code" : undefined;
}

const WRAPPED: Readonly<Record<string, Style>> = { strong: "bold", em: "italic", del: "strikethrough" };

/** How many characters of a token are marks before and behind its content, and the style of the content. */
function anatomy(token: Token): { open: number; close: number; style?: Style; tokens?: Token[] } | undefined {
  const { raw, type } = token;
  const style = WRAPPED[type];
  if (style && "text" in token && "tokens" in token) {
    const width = (raw.length - token.text.length) / 2;
    return { open: width, close: width, style, tokens: token.tokens };
  }
  if (type === "codespan") {
    const ticks = /^`+/.exec(raw)?.[0].length ?? 0;
    const inner = raw.slice(ticks, -ticks);
    const width = ticks + Number(/^ .*[^ ].* $/s.test(inner));
    return { open: width, close: width, style: "code" };
  }
  if (type === "escape") return { open: 1, close: 0 };
  if (type !== "link" || hasChip(raw.slice(0, raw.indexOf("]") + 1))) return undefined;
  if (raw === token.text) return { open: 0, close: 0, style: "link" };
  return { open: 1, close: raw.length - 1 - token.text.length, style: "link", tokens: token.tokens };
}

/** A line of a paragraph, and the column where its content begins. */
interface ParagraphLine {
  readonly text: string;
  readonly from: number;
}

/** The spans of lines that are read together; `first` is the number of the first one in its block. */
class Paragraph {
  readonly spans: Span[][];
  readonly #first: number;
  readonly #source: string;
  readonly #starts: { readonly at: number; readonly col: number }[] = [];

  constructor(lines: readonly ParagraphLine[], first: number) {
    this.spans = lines.map(() => []);
    this.#first = first;
    let at = 0;
    for (const { text, from } of lines) {
      this.#starts.push({ at, col: from });
      at += text.length - from + 1;
    }
    this.#source = lines.map(({ text, from }) => text.slice(from)).join("\n");
  }

  /** False where the lexer lost its place. */
  parse(styles: readonly Style[], links: Links): boolean {
    const lexer = new Lexer(parser.defaults);
    // Its own object has no prototype: `[0][constructor]` in a line of code names no address.
    Object.assign(lexer.tokens.links, links);
    return this.#walk(lexer.inlineTokens(this.#source), 0, styles);
  }

  #point(at: number): Point {
    const line = this.#starts.findLastIndex((start) => start.at <= at);
    const start = this.#starts[line] ?? { at: 0, col: 0 };
    return { line: this.#first + line, col: start.col + at - start.at };
  }

  #add(from: number, to: number, span: Pick<Span, "styles" | "shown" | "of" | "closes">): void {
    for (let at = from; at < to;) {
      const { line, col } = this.#point(at);
      const index = line - this.#first;
      const end = Math.min(to, (this.#starts[index + 1]?.at ?? Infinity) - 1);
      if (end > at) this.spans[index]?.push({ from: col, to: col + end - at, ...span });
      at = end + 1;
    }
  }

  /** `around` is the construct that holds nothing but these tokens: marks directly inside each other are one. */
  #walk(tokens: readonly Token[], start: number, styles: readonly Style[], around?: Construct): boolean {
    let at = start;
    for (const token of tokens) {
      const end = at + token.raw.length;
      if (!this.#source.startsWith(token.raw, at)) return false;
      const of = tokens.length === 1 && around ? around : { from: this.#point(at), to: this.#point(end) };
      if (!this.#token(token, at, styles, of)) return false;
      at = end;
    }
    return true;
  }

  #token(token: Token, at: number, styles: readonly Style[], of: Construct): boolean {
    const end = at + token.raw.length;
    if (token.type === "inlineMath") this.#add(at, end, { styles: ["code"], shown: { formula: token.raw }, of });
    else if (token.type === "image") this.#add(at, end, { styles: ["link"], shown: { images: [token.href] }, of });
    else if (token.type === "text" && token.tokens?.length) return this.#walk(token.tokens, at, styles);
    else {
      const parts = anatomy(token);
      // Marks around nothing stay: hidden, they would leave no trace of themselves.
      if (!parts || !token.raw.slice(parts.open, token.raw.length - parts.close).trim()) {
        this.#add(at, end, { styles });
        return true;
      }
      const inner = parts.style ? [...styles, parts.style] : styles;
      const mark = { styles: ["mark"] as const, shown: "", of };
      this.#add(at, at + parts.open, mark);
      if (parts.tokens?.length) {
        if (!this.#walk(parts.tokens, at + parts.open, inner, of)) return false;
      } else this.#add(at + parts.open, end - parts.close, { styles: inner });
      this.#add(end - parts.close, end, { ...mark, closes: true });
    }
    return true;
  }
}

/** A longer line is data, and stays as it is written. */
const MAX_LINE = 16_384;
/** Lines are read together up to this length, as twice the text takes the lexer three times as long. */
const MAX_PART = 4096;

/** The spans of each line of a paragraph. In a long one, marks do not pair across the end of a part. */
export function inlineSpans(
  lines: readonly ParagraphLine[],
  styles: readonly Style[] = [],
  links: Links = {},
): Span[][] {
  const spans: Span[][] = [];
  const lengthOf = (index: number): number => lines[index]?.text.length ?? 0;
  while (spans.length < lines.length) {
    const first = spans.length;
    let length = lengthOf(first);
    let end = first + 1;
    for (; end < lines.length && length + lengthOf(end) <= MAX_PART; end++) length += lengthOf(end);
    const part = lines.slice(first, end);
    const paragraph = new Paragraph(part, first);
    const read = length <= MAX_LINE && paragraph.parse(styles, links);
    const plain = ({ from, text }: ParagraphLine): Span[] =>
      from < text.length ? [{ from, to: text.length, styles }] : [];
    spans.push(...(read ? paragraph.spans : part.map(plain)));
  }
  return spans;
}
