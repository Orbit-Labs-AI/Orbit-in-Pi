import { stripVTControlCharacters } from "node:util";
import { plainLine, plainText } from "../kit/text.ts";

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function withoutLastGrapheme(text: string): string {
  const last = GRAPHEMES.segment(text).containing(text.length - 1);
  return last ? text.slice(0, last.index) : text;
}

export function sanitizeInline(text: string): string {
  return plainLine(text).replace(/\s+/g, " ").trim();
}

// A snapshot row owns its cleaned text. Releasing a row releases the cache, even for large previews.
const labels = new WeakMap<object, Map<string, string>>();

export function field(owner: object, text: string): string {
  let known = labels.get(owner);
  if (!known) {
    known = new Map();
    labels.set(owner, known);
  }
  const cached = known.get(text);
  if (cached !== undefined) return cached;
  const value = sanitizeInline(text);
  known.set(text, value);
  return value;
}

type CodePointRanges = readonly (readonly [number, number])[];

const ZERO_WIDTH_RANGES: CodePointRanges = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x0300, 0x036f],
  [0x1ab0, 0x1aff],
  [0x1dc0, 0x1dff],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0x20d0, 0x20ff],
  [0xfe00, 0xfe0f],
  [0xfe20, 0xfe2f],
  [0xfeff, 0xfeff],
  [0xe0100, 0xe01ef],
];

const WIDE_RANGES: CodePointRanges = [
  [0x1100, 0x115f],
  [0x2329, 0x232a],
  [0x2630, 0x2637],
  [0x268a, 0x268f],
  [0x2e80, 0x303e],
  [0x3040, 0x3247],
  [0x3250, 0xa4cf],
  [0xa960, 0xa97c],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x16fe0, 0x1b2fb],
  [0x1d300, 0x1d376],
  [0x1f1e6, 0x1f265],
  [0x20000, 0x3fffd],
];

const WIDE_EMOJI = /\p{Emoji_Presentation}/u;

function inRanges(cp: number, ranges: CodePointRanges): boolean {
  for (const [first, last] of ranges) {
    if (cp < first) return false;
    if (cp <= last) return true;
  }
  return false;
}

function isZeroWidthCodePoint(cp: number): boolean {
  return inRanges(cp, ZERO_WIDTH_RANGES);
}

function isWideCodePoint(cp: number): boolean {
  return inRanges(cp, WIDE_RANGES) || WIDE_EMOJI.test(String.fromCodePoint(cp));
}

function graphemeWidth(segment: string): number {
  if (segment.length === 1) {
    const code = segment.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) return 1;
    if (isZeroWidthCodePoint(code)) return 0;
    return isWideCodePoint(code) ? 2 : 1;
  }
  let width = 0;
  let hasEmojiPresentation = false;
  for (const ch of segment) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    if (cp === 0xfe0f) {
      hasEmojiPresentation = true;
      continue;
    }
    if (isZeroWidthCodePoint(cp)) continue;
    if (isWideCodePoint(cp)) return 2;
    if (width === 0) width = 1;
  }
  if (hasEmojiPresentation && width > 0) return 2;
  return width;
}

const simple =
  /^[\x20-\x7e\u00b7\u2010-\u2027\u2030-\u203b\u2190-\u2199\u2500-\u259f\u25cf\u25cb\u25b2\u25b8\u25be\u25e6\u25eb\u25c6\u2715\u2713]*$/u;

// The pane is plain Node. Its widths must never undercount Pi's, or an overlay row can crash Pi.
export function cellWidth(text: string): number {
  const plain = text.includes("\x1b") ? stripVTControlCharacters(text) : text;
  if (simple.test(plain)) return plain.length;
  if (plain.length === 1) return graphemeWidth(plain);
  let total = 0;
  for (const { segment } of GRAPHEMES.segment(plain)) total += graphemeWidth(segment);
  return total;
}

const CSI_OR_TEXT = /\x1b\[[^\x40-\x7e]*[\x40-\x7e]?|(?:[^\x1b]|\x1b(?!\[))+/g;

export function truncateCells(text: string, maxWidth: number, ellipsis = "…"): string {
  const limit = Math.max(0, Math.floor(maxWidth));
  if (limit === 0 || !text) return "";
  if (cellWidth(text) <= limit) return text;
  return clip(text, limit, ellipsis);
}
function clip(text: string, limit: number, ellipsis: string) {
  const ellW = cellWidth(ellipsis);
  const target = ellW < limit ? limit - ellW : limit;
  const appendEllipsis = ellW < limit && ellipsis.length > 0;

  let out = "";
  let used = 0;
  let hasAnsi = false;
  for (const [token] of text.matchAll(CSI_OR_TEXT)) {
    if (token.startsWith("\x1b[")) {
      out += token;
      hasAnsi = true;
      continue;
    }
    for (const { segment: seg } of GRAPHEMES.segment(token)) {
      const w = graphemeWidth(seg);
      if (used + w > target) {
        if (appendEllipsis) out += ellipsis;
        if (hasAnsi) out += "\x1b[0m";
        return out;
      }
      out += seg;
      used += w;
    }
  }
  if (hasAnsi) out += "\x1b[0m";
  return out;
}

export function padCells(text: string, width: number, align: "left" | "right" = "left"): string {
  const target = Math.max(0, Math.floor(width));
  if (target === 0) return "";
  let w = cellWidth(text);
  let clipped = text;
  if (w > target) {
    clipped = clip(text, target, "…");
    w = cellWidth(clipped);
  }
  if (w >= target) return clipped;
  const pad = " ".repeat(target - w);
  return align === "right" ? pad + clipped : clipped + pad;
}

class LineWrapper {
  readonly lines: string[] = [];
  #current = "";
  #width = 0;
  readonly #limit: number;

  constructor(limit: number) {
    this.#limit = limit;
  }

  add(token: string): void {
    const tokenWidth = cellWidth(token);
    if (this.#width + tokenWidth <= this.#limit) this.#append(token, tokenWidth);
    else if (/^ +$/.test(token)) this.#breakLine(false);
    else if (tokenWidth <= this.#limit) this.#startWith(token, tokenWidth);
    else this.#addLong(token);
  }

  finish(): string[] {
    if (this.#current) this.lines.push(this.#current);
    return this.lines;
  }

  #append(text: string, width: number): void {
    this.#current += text;
    this.#width += width;
  }

  #breakLine(trim: boolean): void {
    if (this.#current) this.lines.push(trim ? this.#current.trimEnd() : this.#current);
    this.#current = "";
    this.#width = 0;
  }

  #startWith(token: string, width: number): void {
    this.#breakLine(true);
    this.#append(token, width);
  }

  #addLong(token: string): void {
    if (this.#width > this.#limit * 0.5) this.#breakLine(true);
    for (const { segment } of GRAPHEMES.segment(token)) {
      const width = graphemeWidth(segment);
      if (this.#width + width > this.#limit && this.#current) {
        this.lines.push(this.#current);
        this.#current = "";
        this.#width = 0;
      }
      this.#append(segment, width);
    }
  }
}

function wrapLine(raw: string, width: number): string[] {
  const wrapper = new LineWrapper(width);
  for (const token of raw.split(/( +)/)) if (token) wrapper.add(token);
  return wrapper.finish();
}

const rawLines = new WeakMap<{ content: string }, readonly string[]>();

export function* wrapped(source: { content: string }, width: number, wrap: boolean): IterableIterator<string> {
  let lines = rawLines.get(source);
  if (!lines) {
    lines = plainText(source.content || "(empty)")
      .replace(/\t/g, "  ")
      .split("\n");
    rawLines.set(source, lines);
  }
  const w = Math.max(8, Math.floor(width));
  for (const line of lines) {
    if (!wrap) yield truncateCells(line, w);
    else if (cellWidth(line) <= w) yield line;
    else yield* wrapLine(line, w);
  }
}
