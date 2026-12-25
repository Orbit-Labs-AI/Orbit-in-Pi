import { stripVTControlCharacters } from "node:util";
import type { MarkdownTheme } from "@earendil-works/pi-tui";
import { PLACEHOLDER } from "../terminal/kitty-wire.ts";
import { roleMarker, type RowRole } from "./selection.ts";

type Tui = Pick<typeof import("@earendil-works/pi-tui"), "visibleWidth" | "truncateToWidth" | "wrapTextWithAnsi">;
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
interface Cell {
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
const RESET = "\x1b[0m";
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
    out[i] = tui.truncateToWidth(line, Math.max(0, width), "");
  }
  return out ?? lines;
}

/** Panel options: `roles` collects what each row stands for when copied, `code` marks the content rows as code. */
interface PanelOptions {
  center?: boolean;
  breathingRoom?: boolean;
  roles?: RowRole[];
  code?: true | readonly string[];
}

interface PanelBlock extends PanelOptions {
  width: number;
  label: string;
  content: string[];
  paint: Paint;
}

function wrapContent(tui: Tui, content: string[], width: number) {
  return content.flatMap((line, lineIndex) => {
    const columns = tui.visibleWidth(line);
    return literalLines(tui, line, width, columns).map((row, index) => ({
      row,
      columns: row === line ? columns : tui.visibleWidth(row),
      continued: index > 0,
      lineIndex,
    }));
  });
}

function marker(options: PanelOptions, role: RowRole): string {
  return options.roles ? roleMarker(options.roles.push(role) - 1) : "";
}

const withRoles = (options: PanelOptions, paint: Paint): PanelOptions =>
  options.roles || !paint.roles ? options : { ...options, roles: paint.roles };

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

// Wrap code once, preserving indentation and reopening only active styles. Rescanning long lines is quadratic.
export function literalLines(tui: Tui, line: string, width: number, columns = tui.visibleWidth(line)): string[] {
  width = Math.max(1, width);
  if (columns <= width) return [line];
  const rows: string[] = [];
  let row = "",
    used = 0;
  const wrap = () => {
    const styles = openStyles(tui, row);
    rows.push(row + (styles.includes(LINK) ? LINK_END : "") + RESET);
    row = styles;
    used = 0;
  };
  line.split(SEQUENCES).forEach((part, index) => {
    if (index % 2) row += part;
    else if (/^[\x20-\x7e]*$/.test(part)) {
      for (let at = 0; at < part.length;) {
        if (used >= width) wrap();
        const piece = part.slice(at, at + width - used);
        row += piece;
        used += piece.length;
        at += piece.length;
      }
    } else {
      for (const { segment } of graphemes.segment(part)) {
        const columns = tui.visibleWidth(segment);
        if (used && used + columns > width) wrap();
        // A character wider than the whole row leaves it empty.
        if (columns <= width) row += segment;
        used += columns;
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
    lines.push(
      marker({ roles }, { kind: "rule" }) + theme.heading((level === 1 ? "═" : "─").repeat(Math.min(width, 80))),
    );
  }
  return lines;
}

type WrappedRow = ReturnType<typeof wrapContent>[number];

function codeMarker(options: PanelOptions, part: WrappedRow, offset: number): string {
  if (!options.code || !options.roles) return "";
  const shown = stripVTControlCharacters(part.row);
  const raw = options.code === true ? undefined : options.code[part.lineIndex];
  return marker(options, {
    kind: "code",
    text: raw?.replaceAll("\t", "   ") === shown ? raw : shown,
    continued: part.continued,
    width: part.columns,
    offset,
  });
}

function panelIndent(rows: WrappedRow[], width: number, center?: boolean): number {
  if (!center) return 0;
  const columns = rows.reduce((max, row) => Math.max(max, row.columns), 0);
  return Math.floor(Math.max(0, width - columns) / 2);
}

function openPanel(tui: Tui, options: PanelBlock): string[] {
  const { width, label, content, paint } = options;
  const wrapped = wrapContent(tui, content, width);
  const indent = " ".repeat(panelIndent(wrapped, width, options.center));
  const name = tui.truncateToWidth(label, Math.max(0, width - 4), "…");
  const top = `── ${name} ${"─".repeat(Math.max(0, width - tui.visibleWidth(name) - 4))}`;
  const row = (part: WrappedRow) =>
    codeMarker(options, part, indent.length) + (part.row ? indent + part.row : part.row);
  return [
    marker(options, { kind: "rule" }) + paint.border(top),
    ...wrapped.map(row),
    marker(options, { kind: "rule" }) + paint.border("─".repeat(width)),
  ];
}

/** Framed text blocks. Pixel-image reservation rows must never pass here. */
export function panel(tui: Tui, block: PanelBlock): string[] {
  const { width, label, content, paint } = block;
  if (width < 8) return content.flatMap((line) => literalLines(tui, line, width));
  const options = withRoles(block, paint);
  if (paint.open) return openPanel(tui, { ...block, roles: options.roles });
  const inner = width - 4;
  const wrapped = wrapContent(tui, content, inner);
  const left = panelIndent(wrapped, inner, options.center);
  const name = tui.truncateToWidth(label, Math.max(0, width - 6), "…");
  const top = `╭─ ${name} ${"─".repeat(Math.max(0, width - tui.visibleWidth(name) - 5))}╮`;
  const row = (part: WrappedRow) => {
    const text = " ".repeat(left) + part.row;
    const padding = " ".repeat(Math.max(0, inner - left - part.columns));
    const role = codeMarker(options, part, 2 + left);
    return role + paint.border("│") + paint.background(" " + text + RESET + padding + " ") + paint.border("│");
  };
  const blank = () =>
    marker(options, { kind: "rule" }) + paint.border("│") + paint.background(" ".repeat(width - 2)) + paint.border("│");
  return [
    marker(options, { kind: "rule" }) + paint.border(top),
    ...(options.breathingRoom ? [blank()] : []),
    ...wrapped.map(row),
    ...(options.breathingRoom ? [blank()] : []),
    marker(options, { kind: "rule" }) + paint.border("╰" + "─".repeat(width - 2) + "╯"),
  ];
}

/** Prose wraps at words, as in Pi's own lists. Code, tables and quotes are laid out already and are only cut. */
const PROSE = new Set(["text", "paragraph"]);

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
  const prefix = indent + theme.listBullet(listMarker(context, position) + " ");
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

interface TableLayout {
  data: string[][];
  measured: number[][];
  widths: number[];
  align: Token["align"];
  theme: MarkdownTheme;
  roles?: RowRole[];
}

interface TableOptions {
  width: number;
  theme: MarkdownTheme;
  /** Draws the content of a cell, `led` behind a label; its column gets at least this width if it needs it. */
  inline: (tokens: Token[], width: number, led?: boolean) => string;
  open?: boolean;
  roles?: RowRole[];
}

const tableRole = (layout: TableLayout, role: RowRole) => (layout.roles ? roleMarker(layout.roles.push(role) - 1) : "");

interface CellLine {
  value: string;
  columns: number;
}

function cellLines(tui: Tui, value: string, columns: number, width: number): CellLine[] {
  if (columns <= width && !/[\r\n]/.test(value)) return [{ value, columns }];
  return tui.wrapTextWithAnsi(value, width).map((line) => {
    const clipped = tui.truncateToWidth(line, width, "");
    return { value: clipped, columns: tui.visibleWidth(clipped) };
  });
}

function alignedCell(layout: TableLayout, line: CellLine | undefined, column: number, header: boolean) {
  const value = line?.value ?? "";
  const spare = Math.max(0, layout.widths[column]! - (line?.columns ?? 0));
  const alignment = layout.align?.[column];
  let left = 0;
  if (alignment === "right") left = spare;
  else if (alignment === "center") left = Math.floor(spare / 2);
  return {
    left: " ".repeat(left),
    value: (header ? layout.theme.bold(value) : value) + RESET,
    right: " ".repeat(spare - left),
  };
}

interface TableFrame {
  /** The columns before the first cell, and between two. */
  readonly edge: number;
  readonly gap: number;
  join(cells: ReturnType<typeof alignedCell>[]): string;
  separator(): string;
}

function tableRows(tui: Tui, layout: TableLayout, { edge, gap, join, separator }: TableFrame): string[] {
  const result: string[] = [];
  const starts: number[] = [];
  let next = edge;
  for (const width of layout.widths) {
    starts.push(next);
    next += width + gap;
  }
  layout.data.forEach((row, rowIndex) => {
    const cells = row.map((value, column) =>
      cellLines(tui, value, layout.measured[rowIndex]![column]!, layout.widths[column]!),
    );
    const height = Math.max(...cells.map((cell) => cell.length));
    for (let line = 0; line < height; line++) {
      const drawn = cells.map((cell, column) => alignedCell(layout, cell[line], column, rowIndex === 0));
      const columns = drawn.map(({ left }, column) => {
        const from = starts[column]! + left.length;
        return [from, from + (cells[column]![line]?.columns ?? 0)] as const;
      });
      result.push(tableRole(layout, { kind: "table", cells: row, columns, continued: line > 0 }) + join(drawn));
    }
    if (rowIndex === 0) result.push(separator());
  });
  return result;
}

/** Open tables: columns separated by spaces, so that a copied row is plain text, and one rule below the header: a short one below each title looks like the bar of a fraction. */
function openTable(tui: Tui, layout: TableLayout): string[] {
  return tableRows(tui, layout, {
    edge: 0,
    gap: 2,
    join: (cells) =>
      cells
        .map((cell, index) => cell.left + cell.value + (index === cells.length - 1 ? "" : cell.right))
        .join("  ")
        .trimEnd(),
    separator: () =>
      tableRole(layout, { kind: "rule" }) +
      layout.theme.codeBlockBorder(layout.widths.map((size) => "─".repeat(size)).join("──")),
  });
}

function boxedTable(tui: Tui, layout: TableLayout): string[] {
  const border = (left: string, middle: string, right: string) =>
    tableRole(layout, { kind: "rule" }) +
    layout.theme.codeBlockBorder(left + layout.widths.map((size) => "─".repeat(size + 2)).join(middle) + right);
  const bar = layout.theme.codeBlockBorder("│");
  return [
    border("╭", "┬", "╮"),
    ...tableRows(tui, layout, {
      edge: 2,
      gap: 3,
      join: (cells) => bar + cells.map((cell) => ` ${cell.left}${cell.value}${cell.right} `).join(bar) + bar,
      separator: () => border("├", "┼", "┤"),
    }),
    border("╰", "┴", "╯"),
  ];
}

export function table(tui: Tui, token: Token, options: TableOptions): string[] {
  const { width, theme, inline, open = false } = options;
  const header = token.header ?? [];
  const count = header.length;
  if (!count) return [];
  const budget = width - 3 * count - 1;
  const narrow = budget < count * 2;
  const share = narrow ? width : Math.floor(budget / count);
  const labels = header.map((cell) => inline(cell.tokens ?? [], share));
  const data = [
    labels,
    ...(token.rows ?? []).map((row) => header.map((_, column) => inline(row[column]?.tokens ?? [], share, narrow))),
  ];
  if (narrow) {
    // A narrow viewport should show structured records, not raw Markdown pipes.
    const records = data.length > 1 ? data.slice(1) : [new Array<string>(count).fill("")];
    return records.flatMap((row, index) => [
      ...(index ? [""] : []),
      ...row.flatMap((cell, column) =>
        tui.wrapTextWithAnsi(`${theme.bold(labels[column]!)}: ${cell}`, Math.max(1, width)),
      ),
    ]);
  }
  // A formula with rows of its own gives its cell several lines.
  const columnsOf = (cell: string) =>
    cell.includes(PLACEHOLDER)
      ? Math.max(...cell.split("\n").map((line) => tui.visibleWidth(line)))
      : tui.visibleWidth(cell);
  const measured = data.map((row) => row.map(columnsOf));
  const natural = header.map((_, column) => Math.max(2, ...measured.map((row) => row[column]!)));
  const widths = new Array<number>(count).fill(2);
  let remaining = budget - count * 2;
  while (remaining > 0) {
    let grew = false;
    for (let column = 0; column < count && remaining > 0; column++) {
      const current = widths[column]!;
      if (current < natural[column]!) {
        widths[column] = current + 1;
        remaining--;
        grew = true;
      }
    }
    if (!grew) break;
  }
  const layout = { data, measured, widths, align: token.align, theme, roles: options.roles };
  return open ? openTable(tui, layout) : boxedTable(tui, layout);
}
