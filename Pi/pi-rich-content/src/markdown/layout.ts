import { stripVTControlCharacters } from "node:util";
import type { MarkdownTheme } from "@earendil-works/pi-tui";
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
  tokens?: Token[];
  items?: ListItem[];
  ordered?: boolean;
  start?: number | string;
  loose?: boolean;
  header?: Cell[];
  rows?: Cell[][];
  align?: Array<"left" | "center" | "right" | null>;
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

/** Panel options: `roles` collects what each row stands for when copied, `code` marks the content rows as code. */
interface PanelOptions {
  center?: boolean;
  breathingRoom?: boolean;
  roles?: RowRole[];
  code?: boolean;
}

interface PanelBlock extends PanelOptions {
  width: number;
  label: string;
  content: string[];
  paint: Paint;
}

function wrapContent(tui: Tui, content: string[], width: number) {
  return content.flatMap((line) =>
    literalLines(tui, line, width).map((row, index) => ({
      row,
      text: stripVTControlCharacters(row),
      continued: index > 0,
    })),
  );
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
export function literalLines(tui: Tui, line: string, width: number): string[] {
  width = Math.max(1, width);
  if (tui.visibleWidth(line) <= width) return [line];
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

export function heading(
  tui: Tui,
  theme: MarkdownTheme,
  title: { level: number; lines: string[]; width: number },
): string[] {
  const { level, width } = title;
  const titles = [...title.lines];
  while (titles.length && !tui.visibleWidth(titles.at(-1) ?? "")) titles.pop();
  const desired = ["", "", "▌ ", "  ▸ ", "    · ", "      › "][level - 1] ?? "";
  let prefix = "";
  if (width >= 12) prefix = desired;
  else if (level >= 3 && width >= 5) prefix = "› ";
  const indent = " ".repeat(tui.visibleWidth(prefix));
  const lines = titles
    .flatMap((line) => tui.wrapTextWithAnsi(line, Math.max(1, width - indent.length)))
    .map((line, index) => theme.heading(index === 0 ? prefix : indent) + line);
  if (level <= 2 && width >= 4) {
    lines.push(theme.heading((level === 1 ? "═" : "─").repeat(Math.min(width, 80))));
  }
  return lines;
}

function openPanel(tui: Tui, options: PanelBlock): string[] {
  const { width, label, content, paint } = options;
  const wrapped = wrapContent(tui, content, width);
  const blockWidth = Math.max(0, ...wrapped.map((part) => tui.visibleWidth(part.row)));
  const indent = options.center ? " ".repeat(Math.floor(Math.max(0, width - blockWidth) / 2)) : "";
  const name = tui.truncateToWidth(label, Math.max(0, width - 4), "…");
  const top = `── ${name} ${"─".repeat(Math.max(0, width - tui.visibleWidth(name) - 4))}`;
  const row = (part: ReturnType<typeof wrapContent>[number]) => {
    const role = options.code
      ? marker(options, { kind: "code", text: part.text, continued: part.continued, offset: indent.length })
      : "";
    return role + (part.row ? indent + part.row : part.row);
  };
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
  const blockWidth = Math.max(0, ...wrapped.map((part) => tui.visibleWidth(part.row)));
  const left = options.center ? Math.floor(Math.max(0, inner - blockWidth) / 2) : 0;
  const name = tui.truncateToWidth(label, Math.max(0, width - 6), "…");
  const top = `╭─ ${name} ${"─".repeat(Math.max(0, width - tui.visibleWidth(name) - 5))}╮`;
  const row = (part: ReturnType<typeof wrapContent>[number]) => {
    const text = " ".repeat(left) + part.row;
    const padding = " ".repeat(Math.max(0, inner - tui.visibleWidth(text)));
    const role = options.code
      ? marker(options, { kind: "code", text: part.text, continued: part.continued, offset: 2 + left })
      : "";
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
  widths: number[];
  align: Token["align"];
  theme: MarkdownTheme;
  roles?: RowRole[];
}

interface TableOptions {
  width: number;
  theme: MarkdownTheme;
  inline: (tokens: Token[]) => string;
  open?: boolean;
  roles?: RowRole[];
}

const tableRole = (layout: TableLayout, role: RowRole) => (layout.roles ? roleMarker(layout.roles.push(role) - 1) : "");

function alignedCell(tui: Tui, layout: TableLayout, cell: { raw: string; column: number; header: boolean }) {
  const { raw, column, header } = cell;
  const width = layout.widths[column]!;
  const value = tui.truncateToWidth(raw, width, "");
  const spare = Math.max(0, width - tui.visibleWidth(value));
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

function tableRows(
  tui: Tui,
  layout: TableLayout,
  join: (cells: ReturnType<typeof alignedCell>[]) => string,
  separator: () => string,
): string[] {
  const result: string[] = [];
  layout.data.forEach((row, rowIndex) => {
    const cells = row.map((value, column) => tui.wrapTextWithAnsi(value, layout.widths[column]!));
    const height = Math.max(...cells.map((cell) => cell.length));
    for (let line = 0; line < height; line++) {
      result.push(
        tableRole(layout, { kind: "table", cells: row, continued: line > 0 }) +
          join(
            cells.map((cell, column) =>
              alignedCell(tui, layout, { raw: cell[line] ?? "", column, header: rowIndex === 0 }),
            ),
          ),
      );
    }
    if (rowIndex === 0) result.push(separator());
  });
  return result;
}

/** Open tables: columns separated by spaces and a ruled header, so a copied row is plain text. */
function openTable(tui: Tui, layout: TableLayout): string[] {
  return tableRows(
    tui,
    layout,
    (cells) =>
      cells
        .map((cell, index) => cell.left + cell.value + (index === cells.length - 1 ? "" : cell.right))
        .join("  ")
        .trimEnd(),
    () =>
      tableRole(layout, { kind: "rule" }) +
      layout.theme.codeBlockBorder(layout.widths.map((size) => "─".repeat(size)).join("  ")),
  );
}

function boxedTable(tui: Tui, layout: TableLayout): string[] {
  const border = (left: string, middle: string, right: string) =>
    tableRole(layout, { kind: "rule" }) +
    layout.theme.codeBlockBorder(left + layout.widths.map((size) => "─".repeat(size + 2)).join(middle) + right);
  const bar = layout.theme.codeBlockBorder("│");
  return [
    border("╭", "┬", "╮"),
    ...tableRows(
      tui,
      layout,
      (cells) => bar + cells.map((cell) => ` ${cell.left}${cell.value}${cell.right} `).join(bar) + bar,
      () => border("├", "┼", "┤"),
    ),
    border("╰", "┴", "╯"),
  ];
}

export function table(tui: Tui, token: Token, options: TableOptions): string[] {
  const { width, theme, inline, open = false } = options;
  const header = token.header ?? [];
  const count = header.length;
  if (!count) return [];
  const labels = header.map((cell) => inline(cell.tokens ?? []));
  const data = [
    labels,
    ...(token.rows ?? []).map((row) => header.map((_, column) => inline(row[column]?.tokens ?? []))),
  ];
  const budget = width - 3 * count - 1;
  if (budget < count * 2) {
    // A narrow viewport should show structured records, not raw Markdown pipes.
    const records = data.length > 1 ? data.slice(1) : [new Array<string>(count).fill("")];
    return records.flatMap((row, index) => [
      ...(index ? [""] : []),
      ...row.flatMap((cell, column) =>
        tui.wrapTextWithAnsi(`${theme.bold(labels[column]!)}: ${cell}`, Math.max(1, width)),
      ),
    ]);
  }
  const natural = header.map((_, column) => Math.max(2, ...data.map((row) => tui.visibleWidth(row[column]!))));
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
  const layout = { data, widths, align: token.align, theme, roles: options.roles };
  return open ? openTable(tui, layout) : boxedTable(tui, layout);
}
