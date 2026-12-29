import { stripVTControlCharacters } from "node:util";
import type { MarkdownTheme } from "@earendil-works/pi-tui";
import { cellWidth, pad, wrapLine } from "../kit/layout/cells.ts";
import { roleMarker, type RowRole } from "./selection.ts";
import type { DrawnCode } from "./written-code.ts";

export type Tui = Pick<
  typeof import("@earendil-works/pi-tui"),
  "visibleWidth" | "truncateToWidth" | "wrapTextWithAnsi"
>;
export interface Token {
  type: string;
  raw: string;
  text?: string;
  depth?: number;
  lang?: string;
  pending?: boolean;
  href?: string;
  escaped?: boolean;
  /** Code inside a link's text. */
  linked?: boolean;
  /** Already-rendered inline math must not be decoded or converted to script glyphs as HTML text. */
  formula?: true;
  tokens?: Token[];
  items?: ListItem[];
  ordered?: boolean;
  start?: number | string;
  loose?: boolean;
  header?: Cell[];
  rows?: Cell[][];
  align?: Array<"left" | "center" | "right" | null>;
  /** A formula that needs rows of its own within a text. */
  picture?: { lines: string[]; columns: number };
}
interface ListItem {
  raw: string;
  task?: boolean;
  checked?: boolean;
  tokens: Token[];
}
export interface Cell {
  text: string;
  tokens?: Token[];
}
export interface Paint {
  border: (text: string) => string;
  background: (text: string) => string;
  roles?: RowRole[];
  /**
   * Open frames: a labeled top rule and a bottom rule, without side borders,
   * padding or background, so a terminal selection copies only the content.
   */
  open?: boolean;
}
export const RESET = "\x1b[0m";
// Pi cannot split a grapheme, even if its spacing marks alone exceed the row. Trust wrapping only for
// standalone units of at most two columns. Check the actual rows: HTML and other transforms can add marks.
const COMPLEX_UNITS = /[^\x07\x1b\x20-\x7e\u2500-\u259f\u4e00-\u9fff\uff01-\uff60]/;
export function clampRows(tui: Tui, lines: readonly string[], width: number, wrapped = false, margin?: number) {
  // Pi trims broken rows, so a space beyond the right margin means the row fit before padding.
  // A leading mark can join the left margin and change that measurement. Only trust a known base character there.
  const spare = wrapped && margin !== undefined && " ".repeat(margin + 1);
  let out: string[] | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (spare && line.endsWith(spare) && (!margin || /[\x20-\x7e\u4e00-\u9fff]/.test(line.charAt(margin)))) continue;
    if (wrapped && !COMPLEX_UNITS.test(line)) continue;
    if (line.includes("\x1b_G") || line.includes("\x1b]1337;File=") || tui.visibleWidth(line) <= width) continue;
    out ??= lines.slice();
    // Pi cuts between two styles by what stands there alone. In the whole row a mark can join the blank before it.
    let room = Math.max(0, width);
    do out[i] = tui.truncateToWidth(line, room, "");
    while (room-- > 0 && tui.visibleWidth(out[i]!) > width);
  }
  return out ?? lines;
}

/** A framed text; `code` says where it is from if it is code. */
interface PanelBlock {
  width: number;
  label: string;
  content: string[];
  paint: Paint;
  center?: boolean;
  code?: Omit<DrawnCode, "lines">;
}

/** A row of a panel: a line of its content from one letter to another. */
interface WrappedRow {
  row: string;
  columns: number;
  line: number;
  from: number;
  to: number;
}

function wrapContent(tui: Tui, content: string[], width: number): WrappedRow[] {
  return content.flatMap((text, line) => {
    const columns = tui.visibleWidth(text);
    let to = 0;
    return literalRows(tui, text, width, columns).map(({ row, letters }) => {
      const from = to;
      to += letters;
      return { row, columns: row === text ? columns : tui.visibleWidth(row), line, from, to };
    });
  });
}

export const mark = (roles: RowRole[] | undefined, role: RowRole): string =>
  roles ? roleMarker(roles.push(role) - 1) : "";

const SEQUENCES = /(\x1b(?:\[[\x20-\x3f]*[\x40-\x7e]|[\]_][^\x07\x1b]*(?:\x07|\x1b\\)))/;
const LINK = "\x1b]8;",
  LINK_END = "\x1b]8;;\x1b\\";
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function openStyles(tui: Tui, row: string): string {
  // Pi puts them before the first character of the line after a break.
  return row.includes("\x1b")
    ? (tui.wrapTextWithAnsi(`${row}\nx`, Number.MAX_SAFE_INTEGER).at(-1) ?? "x").slice(0, -1)
    : "";
}

/** A row of a wrapped line, and how many letters of the line it stands for, with those too wide to be drawn. */
interface LiteralRow {
  row: string;
  letters: number;
}

export const literalLines = (tui: Tui, line: string, width: number): string[] =>
  literalRows(tui, line, width, tui.visibleWidth(line)).map(({ row }) => row);

// Wrap code once, preserving indentation and reopening only active styles. Rescanning long lines is quadratic.
function literalRows(tui: Tui, line: string, width: number, columns: number): LiteralRow[] {
  width = Math.max(1, width);
  if (columns <= width) return [{ row: line, letters: line.length }];
  const rows: LiteralRow[] = [];
  let row = "",
    used = 0,
    letters = 0;
  const wrap = () => {
    const styles = openStyles(tui, row);
    rows.push({ row: row + (styles.includes(LINK) ? LINK_END : "") + RESET, letters });
    row = styles;
    used = letters = 0;
  };
  line.split(SEQUENCES).forEach((part, index) => {
    if (index % 2) row += part;
    else if (/^[\x20-\x7e]*$/.test(part)) {
      for (let at = 0; at < part.length;) {
        if (used >= width) wrap();
        const piece = part.slice(at, at + width - used);
        row += piece;
        used += piece.length;
        letters += piece.length;
        at += piece.length;
      }
    } else {
      for (const { segment } of graphemes.segment(part)) {
        const columns = tui.visibleWidth(segment);
        if (used && used + columns > width) wrap();
        // A character wider than the whole row leaves it empty.
        if (columns <= width) row += segment;
        used += columns;
        letters += segment.length;
      }
    }
  });
  if (used) wrap();
  return rows;
}

/** What stands before a title, by its level and the room there is. */
export function headingPrefix(level: number, width: number): string {
  if (width >= 12) return ["", "", "▌ ", "  ▸ ", "    · ", "      › "][level - 1] ?? "";
  return level >= 3 && width >= 5 ? "› " : "";
}

export function heading(
  tui: Tui,
  theme: MarkdownTheme,
  title: { level: number; lines: string[]; width: number; roles: RowRole[] },
): string[] {
  const { level, roles, width } = title;
  const titles = [...title.lines];
  while (titles.length && !tui.visibleWidth(titles.at(-1) ?? "")) titles.pop();
  const prefix = headingPrefix(level, width);
  const indent = " ".repeat(tui.visibleWidth(prefix));
  const lines = titles
    .flatMap((line) => tui.wrapTextWithAnsi(line, Math.max(1, width - indent.length)))
    .map((line, index) => theme.heading(index === 0 ? prefix : indent) + line);
  if (level <= 2 && width >= 4) {
    lines.push(mark(roles, { kind: "rule" }) + theme.heading((level === 1 ? "═" : "─").repeat(Math.min(width, 80))));
  }
  return lines;
}

/** Marks a row of a panel with the part of the code it shows, `offset` columns further on. */
function codeMarker({ code, content, paint: { roles } }: PanelBlock): (part: WrappedRow, offset: number) => string {
  if (!code || !roles) return () => "";
  const drawn = { ...code, lines: content.map((line) => stripVTControlCharacters(line)) };
  return ({ columns, from, line, to }, offset) =>
    mark(roles, { kind: "code", code: drawn, line, from, to, offset, width: columns });
}

function panelIndent(rows: WrappedRow[], width: number, center?: boolean): number {
  if (!center) return 0;
  const columns = rows.reduce((max, row) => Math.max(max, row.columns), 0);
  return Math.floor(Math.max(0, width - columns) / 2);
}

function openPanel(tui: Tui, block: PanelBlock): string[] {
  const { width, label, content, paint } = block;
  const wrapped = wrapContent(tui, content, width);
  const indent = " ".repeat(panelIndent(wrapped, width, block.center));
  const [name = "", ...rest] = wrapLine(label, width - 4);
  const top = `── ${name} ${"─".repeat(Math.max(0, width - cellWidth(name) - 4))}`;
  const rule = mark(paint.roles, { kind: "rule" });
  const code = codeMarker(block);
  return [
    rule + paint.border(top),
    ...rest.map((row) => rule + paint.border(`   ${row}`)),
    ...wrapped.map((part) => code(part, indent.length) + (part.row && indent + part.row)),
    rule + paint.border("─".repeat(width)),
  ];
}

/** Framed text blocks. Pixel-image reservation rows must never pass here. */
export function panel(tui: Tui, block: PanelBlock): string[] {
  const { width, label, content, paint } = block;
  if (width >= 8 && paint.open) return openPanel(tui, block);
  const code = codeMarker(block);
  if (width < 8) return wrapContent(tui, content, width).map((part) => code(part, 0) + part.row);
  const inner = width - 4;
  const wrapped = wrapContent(tui, content, inner);
  const left = panelIndent(wrapped, inner, block.center);
  const [name = "", ...rest] = wrapLine(label, width - 5);
  const top = `╭─ ${name} ${"─".repeat(Math.max(0, width - cellWidth(name) - 5))}╮`;
  const rule = mark(paint.roles, { kind: "rule" });
  const side = paint.border("│");
  const row = (part: WrappedRow) => {
    const text = " ".repeat(left) + part.row;
    const padding = " ".repeat(Math.max(0, inner - left - part.columns));
    return code(part, 2 + left) + side + paint.background(" " + text + RESET + padding + " ") + side;
  };
  return [
    rule + paint.border(top),
    ...rest.map((part) => rule + paint.border(`│  ${pad(part, width - 5)} │`)),
    ...wrapped.map(row),
    rule + paint.border("╰" + "─".repeat(width - 2) + "╯"),
  ];
}

/** Prose wraps at words, as in Pi's own lists, also in HTML. Code, tables and quotes are laid out and only cut. */
const PROSE = new Set(["text", "paragraph", "html"]);

interface ListContext {
  tui: Tui;
  width: number;
  theme: MarkdownTheme;
  render: (token: Token, width: number) => string[];
  preserve: boolean;
}
interface ItemPosition {
  token: Token;
  item: ListItem;
  index: number;
  depth: number;
  baseIndent: number;
}

function listMarker(context: ListContext, position: ItemPosition): string {
  const { token, item, index, depth } = position;
  if (item.task && !context.preserve) return item.checked ? "☑" : "☐";
  const original = /^(?: {0,3})(\d{1,9}[.)]|[-+*])(?:[ \t]+|$)/.exec(item.raw)?.[1];
  const start = typeof token.start === "number" ? token.start : 1;
  let bullet: string;
  if (context.preserve && original) bullet = original;
  else if (token.ordered) bullet = `${start + index}.`;
  else bullet = "•◦▪".charAt(depth % 3);
  if (!item.task) return bullet;
  return `${bullet} [${item.checked ? "x" : " "}]`;
}

function itemLines(context: ListContext, position: ItemPosition): string[] {
  const { tui, width, theme, render } = context;
  const indent = " ".repeat(Math.min(position.baseIndent, Math.max(0, width - 5)));
  let prefix = indent + theme.listBullet(listMarker(context, position) + " ");
  // As with the bar of a quote in Pi: a row wider than its place wraps again in every quote around it, and then their
  // number grows with each level.
  if (tui.visibleWidth(prefix) >= width) prefix = "";
  const prefixWidth = tui.visibleWidth(prefix);
  const available = Math.max(1, width - prefixWidth);
  const continuation = " ".repeat(prefixWidth);
  const lines: string[] = [];
  let started = false;
  for (const child of position.item.tokens) {
    if (child.type === "list") {
      if (!started) {
        lines.push(prefix);
        started = true;
      }
      lines.push(...listLines(context, child, position.depth + 1, prefixWidth));
      continue;
    }
    for (const line of render(child, available)) {
      for (const part of PROSE.has(child.type)
        ? tui.wrapTextWithAnsi(line, available)
        : literalLines(tui, line, available)) {
        lines.push((started ? continuation : prefix) + part);
        started = true;
      }
    }
  }
  if (!started) lines.push(prefix);
  return lines;
}

function listLines(context: ListContext, token: Token, depth: number, baseIndent: number): string[] {
  const items = token.items ?? [];
  return items.flatMap((item, index) => {
    const lines = itemLines(context, { token, item, index, depth, baseIndent });
    if (token.loose && index < items.length - 1) lines.push("");
    return lines;
  });
}

export function list(context: ListContext, token: Token): string[] {
  return listLines(context, token, 0, 0);
}
