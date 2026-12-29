import type { MarkdownTheme } from "@earendil-works/pi-tui";
import { cellWidth } from "../kit/layout/cells.ts";
import { PLACEHOLDER } from "../terminal/kitty-wire.ts";
import { mark, RESET, type Cell, type Token, type Tui } from "./layout.ts";
import type { RowRole } from "./selection.ts";

type Align = NonNullable<Token["align"]>[number];

interface TableLayout {
  data: string[][];
  measured: number[][];
  widths: number[];
  align: readonly Align[];
  theme: MarkdownTheme;
  roles?: RowRole[];
}

interface TableOptions {
  width: number;
  theme: MarkdownTheme;
  /** Draws the content of a cell; its column gets at least this width if it needs it. */
  inline: (tokens: Token[], width: number) => string;
  open?: boolean;
  roles?: RowRole[];
}

interface CellLine {
  value: string;
  columns: number;
}

/** A longer word may be broken: a path or an address would take the place of all other columns. */
const LONGEST_WORD = 16;
/** Text without blanks between its words, such as Chinese, gets lines of so many cells at least. */
const UNSPACED = 8;
/** The columns between two cells of an open table, and between the name and the value in a record. */
const GAP = 2;
/** The names in a record take no more than this share of the width, and leave a value this many columns. */
const NAME_SHARE = 0.4;
const MIN_VALUE = 12;

const DASH = /^[-–—]*$/;
const SIGN = "[-+−±~≈<>≤≥]?\\s?(?:\\p{Sc}\\s?)?[-+−]?";
const AMOUNT = "(?:\\d{1,3}(?:[.,'’\\s]\\d{3})+(?:[.,]\\d+)?|\\d+(?:[.,]\\d+)?)(?:[eE][-+−]?\\d+)?";
const UNIT = "(?:\\s?(?:[%‰×]|\\p{Sc}|[\\p{L}°µ][\\p{L}/²³]{0,3}))?";
const NUMBER = new RegExp(`^${SIGN}${AMOUNT}${UNIT}$`, "u");
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/u;

/** A formula is drawn for the share of the width its column would get, and may take all of it. */
const hasFormula = (tokens: readonly Token[] = []): boolean =>
  tokens.some(({ tokens: inner, type }) => type === "latex" || hasFormula(inner));

/** What a cell says, without its formulas: how wide they get is not known before they are drawn. */
function textOf(cell: Cell | undefined): string {
  const read = (tokens: readonly Token[]): string =>
    tokens.map(({ text = "", tokens: inner, type }) => (inner ? read(inner) : type === "latex" ? "" : text)).join("");
  return (cell?.tokens ? read(cell.tokens) : (cell?.text ?? "")).trim();
}

/** The columns a text needs so that nothing in it is broken that should stay whole. */
function floorOf(text: string): number {
  if (NUMBER.test(text)) return cellWidth(text);
  let floor = 0;
  for (const word of text.split(/\s+/)) {
    const parts = word.split(CJK);
    const cells = Math.max(...parts.map((part) => Math.min(cellWidth(part), LONGEST_WORD)));
    floor = Math.max(floor, cells, parts.length > 1 ? Math.min(cellWidth(word), UNSPACED) : 0);
  }
  return floor;
}

/** Every value in it is a number, so that its ends belong below each other. */
function isNumeric(values: readonly string[]): boolean {
  const said = values.filter((value) => !DASH.test(value));
  return said.length > 0 && said.every((value) => NUMBER.test(value));
}

function cellLines(tui: Tui, value: string, columns: number, width: number): CellLine[] {
  if (columns <= width && !/[\r\n]/.test(value)) return [{ value, columns }];
  return tui.wrapTextWithAnsi(value, width).map((line) => {
    const clipped = tui.truncateToWidth(line, width, "");
    return { value: clipped, columns: tui.visibleWidth(clipped) };
  });
}

function alignedCell(layout: TableLayout, line: CellLine | undefined, column: number, isName: boolean) {
  const value = line?.value ?? "";
  const spare = Math.max(0, layout.widths[column]! - (line?.columns ?? 0));
  const alignment = layout.align[column];
  let left = 0;
  if (alignment === "right") left = spare;
  else if (alignment === "center") left = Math.floor(spare / 2);
  return {
    left: " ".repeat(left),
    value: (isName ? layout.theme.bold(value) : value) + RESET,
    right: " ".repeat(spare - left),
  };
}

interface TableFrame {
  /** The columns before the first cell, and between two. */
  readonly edge: number;
  readonly gap: number;
  /** Whether a cell names what others hold. */
  isName(row: number, column: number): boolean;
  join(cells: ReturnType<typeof alignedCell>[]): string;
  separator?(): string;
}

function tableRows(tui: Tui, layout: TableLayout, { edge, gap, isName, join, separator }: TableFrame): string[] {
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
      const drawn = cells.map((cell, column) => alignedCell(layout, cell[line], column, isName(rowIndex, column)));
      const columns = drawn.map(({ left }, column) => {
        // An empty cell has no text to select. It is where its text would begin.
        const empty = !line && !layout.measured[rowIndex]![column];
        const from = starts[column]! + (empty ? 0 : left.length);
        return [from, from + (empty ? layout.widths[column]! : (cells[column]![line]?.columns ?? 0))] as const;
      });
      result.push(mark(layout.roles, { kind: "table", cells: row, columns, continued: line > 0 }) + join(drawn));
    }
    if (rowIndex === 0 && separator) result.push(separator());
  });
  return result;
}

const spaced: TableFrame["join"] = (cells) =>
  cells
    .map((cell, index) => cell.left + cell.value + (index === cells.length - 1 ? "" : cell.right))
    .join(" ".repeat(GAP))
    .trimEnd();

/** Open tables: columns separated by spaces, so that a copied row is plain text, and one rule below the header: a short one below each title looks like the bar of a fraction. */
function openTable(tui: Tui, layout: TableLayout): string[] {
  return tableRows(tui, layout, {
    edge: 0,
    gap: GAP,
    isName: (row) => row === 0,
    join: spaced,
    separator: () =>
      mark(layout.roles, { kind: "rule" }) +
      layout.theme.codeBlockBorder(layout.widths.map((size) => "─".repeat(size)).join("─".repeat(GAP))),
  });
}

function boxedTable(tui: Tui, layout: TableLayout): string[] {
  const border = (left: string, middle: string, right: string) =>
    mark(layout.roles, { kind: "rule" }) +
    layout.theme.codeBlockBorder(left + layout.widths.map((size) => "─".repeat(size + 2)).join(middle) + right);
  const bar = layout.theme.codeBlockBorder("│");
  return [
    border("╭", "┬", "╮"),
    ...tableRows(tui, layout, {
      edge: 2,
      gap: 3,
      isName: (row) => row === 0,
      join: (cells) => bar + cells.map((cell) => ` ${cell.left}${cell.value}${cell.right} `).join(bar) + bar,
      separator: () => border("├", "┼", "┤"),
    }),
    border("╰", "┴", "╯"),
  ];
}

type Range = readonly [from: number, to: number];

/**
 * One row of the table below another, each value beside its name: for a width that would break the numbers and titles of
 * the table. It says the same in the same order: the names of the first record are the row above all others, and those of
 * the others are only drawn.
 */
function records(tui: Tui, header: readonly Cell[], rows: readonly Cell[][], options: TableOptions): string[] {
  const { inline, roles, theme, width } = options;
  const names = header.map((cell) => inline(cell.tokens ?? [], width));
  const widest = Math.max(...names.map((name) => tui.visibleWidth(name)));
  const beside = Math.min(widest, Math.floor(width * NAME_SHARE));
  const isBeside = width - beside - GAP >= MIN_VALUE;
  const nameWidth = isBeside ? beside : width;
  const indent = isBeside ? beside + GAP : Math.min(GAP, width - 1);
  const room = width - indent;
  return (rows.length ? rows : [[]]).flatMap((row, record) => {
    const cells = header.map((_, column) => inline(row[column]?.tokens ?? [], room));
    const drawn: string[] = [];
    const draw = (text: string, firstColumn = 0, name?: Range, value?: Range) => {
      const titles = { cells: names, columns: name ? [name] : [] };
      const values = { cells, columns: value ? [value] : [], titles: record ? undefined : titles };
      drawn.push(
        mark(roles, { kind: "table", firstColumn, continued: drawn.length > 0, ...(rows.length ? values : titles) }) +
          text,
      );
    };
    for (const [column, value] of cells.entries()) {
      const titles = cellLines(tui, names[column]!, columnsOf(tui, names[column]!), nameWidth);
      const columns = columnsOf(tui, value);
      const lines = rows.length ? cellLines(tui, value, columns, room) : [];
      const below = isBeside ? 0 : titles.length;
      for (let line = 0; line < Math.max(titles.length, below + lines.length); line++) {
        const [title, part] = [titles[line], lines[line - below]];
        const start = title ? theme.bold(title.value) + RESET : "";
        const blank = part?.columns ? " ".repeat(indent - (title?.columns ?? 0)) : "";
        draw(
          start + blank + (part?.value ?? "") + RESET,
          column,
          title && [0, title.columns || nameWidth],
          part && [indent, indent + (columns ? part.columns : room)],
        );
      }
    }
    // It belongs to the table: what follows an empty row of its own would be another block.
    if (record < rows.length - 1) draw("");
    return drawn;
  });
}

/** A formula with rows of its own gives its cell several lines. */
const columnsOf = (tui: Tui, cell: string): number =>
  cell.includes(PLACEHOLDER)
    ? Math.max(...cell.split("\n").map((line) => tui.visibleWidth(line)))
    : tui.visibleWidth(cell);

/** Every column begins with what it needs, and the narrowest ones get what is left first. */
function shareOut(floors: readonly number[], natural: readonly number[], budget: number): number[] {
  const widths = floors.map((floor, column) => Math.min(floor, natural[column]!));
  let left = budget - widths.reduce((sum, width) => sum + width, 0);
  while (left > 0) {
    const open = widths.flatMap((width, column) => (width < natural[column]! ? [column] : []));
    if (!open.length) break;
    const least = Math.min(...open.map((column) => widths[column]!));
    for (const column of open) {
      if (widths[column] !== least || !left) continue;
      widths[column] = least + 1;
      left--;
    }
  }
  return widths;
}

export function table(tui: Tui, token: Token, options: TableOptions): string[] {
  const { width, theme, inline, open = false, roles } = options;
  const header = token.header ?? [];
  const rows = token.rows ?? [];
  const count = header.length;
  if (!count) return [];
  const budget = width - (open ? GAP * (count - 1) : 3 * count + 1);
  const share = Math.floor(budget / count);
  const columns = header.map((title, column) => {
    const cells = rows.map((row) => row[column]);
    const values = cells.map(textOf);
    const marked = token.align?.[column];
    const drawn = [title, ...cells].some((cell) => hasFormula(cell?.tokens)) ? share : 0;
    const floor = Math.max(2, drawn, floorOf(textOf(title)), ...values.map(floorOf));
    return { floor, align: marked ?? (isNumeric(values) ? ("right" as const) : null) };
  });
  const floors = columns.map(({ floor }) => floor);
  if (floors.reduce((sum, floor) => sum + floor, 0) > budget) return records(tui, header, rows, options);
  const data = [header, ...rows].map((row) => header.map((_, column) => inline(row[column]?.tokens ?? [], share)));
  const measured = data.map((row) => row.map((cell) => columnsOf(tui, cell)));
  const natural = header.map((_, column) => Math.max(2, ...measured.map((row) => row[column]!)));
  const layout: TableLayout = {
    data,
    measured,
    widths: shareOut(floors, natural, budget),
    align: columns.map(({ align }) => align),
    theme,
    roles,
  };
  return open ? openTable(tui, layout) : boxedTable(tui, layout);
}
