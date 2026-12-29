import { patchMethods } from "../host/patch.ts";
import { selectedRows, type Selection, type DrawnScreen } from "../host/selected-rows.ts";
import { PICTURE_CELLS, PLACEHOLDER, PLACEHOLDER_RUN, placements, unfolded } from "../terminal/kitty-wire.ts";
import { WrittenCode, type DrawnCode } from "./written-code.ts";

type Tui = Pick<
  typeof import("@earendil-works/pi-tui"),
  "TuiAltScreen" | "sliceByColumn" | "stripTerminalSequences" | "visibleWidth"
>;

export type RowRole =
  | { kind: "rule" }
  | { kind: "quote" }
  /** A line of code from one letter to another, in so many columns behind `offset` others. */
  | { kind: "code"; code: DrawnCode; line: number; from: number; to: number; offset: number; width: number }
  | TableRow;
interface Cells {
  readonly cells: readonly string[];
  /** Where the text of each cell begins and ends in this line of the row, or all of an empty cell. */
  readonly columns: readonly (readonly [number, number])[];
}
interface TableRow extends Cells {
  readonly kind: "table";
  readonly continued: boolean;
  /** A record shows just one column at a time, not a full set of empty positions for every field. */
  readonly firstColumn?: number;
  /** The row above this one, where a table without room for its columns has its titles beside the values. */
  readonly titles?: Cells | undefined;
}
type Placed<Kind> = Extract<RowRole, { kind: Kind }> & { column: number };
type PlacedRole =
  | Exclude<RowRole, { kind: "quote" | "code" | "table" }>
  | Placed<"quote">
  | Placed<"code">
  | Placed<"table">;
/** What each row of a component stands for. */
type Roles = readonly PlacedRole[][];
type CodeReader = ReturnType<WrittenCode["next"]>;

interface SelectedRow {
  line: string;
  start: number;
  end: number;
  text: string;
  position?: number;
}

/** What is selected of a row of a table: its cells from the first to the last, over so many of its lines. */
interface SelectedCells {
  readonly cells: readonly string[];
  /** The selected parts of the cells in the first of these lines. */
  readonly parts: Map<number, SelectedRow>;
  first: number;
  last: number;
  lines: number;
}

const MARKER = /\x1b\]5379;(\d+)\x07/g;
/** What Pi draws before each line of a quotation. */
const BAR = "│ ";
const PUNCTUATION = /^\s*\p{P}*\s*$/u;

const isCode = (role: PlacedRole): role is Placed<"code"> => role.kind === "code";

/** Adds a row. One that only goes on with a tall formula has at most the punctuation that belongs behind it. */
function append(out: string[], text: string, goesOn: boolean): void {
  if (goesOn && out.length && PUNCTUATION.test(text)) out[out.length - 1] += text.trim();
  else out.push(text);
}

/** What the rows that were drawn of a text stand for. */
const drawnRoles = new WeakMap<readonly string[], readonly PlacedRole[][]>();
const originals = new WeakMap<Roles, { source: string; reader: CopyRoles }>();
export const rolesOf = (rows: readonly string[]): readonly PlacedRole[][] => drawnRoles.get(rows) ?? [];

/** The columns of a row in which its text stands: no rule, no frame and no bar of a quotation. */
export function textColumns(roles: readonly PlacedRole[], width: number): (readonly [number, number])[] {
  if (roles.some(({ kind }) => kind === "rule")) return [];
  const columns: (readonly [number, number])[] = [];
  let from = 0;
  for (const role of roles) {
    if (role.kind === "table") return role.columns.map((ends) => [role.column + ends[0], role.column + ends[1]]);
    if (role.kind === "code") return [[role.column, role.column + role.width]];
    if (role.kind !== "quote") continue;
    if (role.column > from) columns.push([from, role.column]);
    from = role.column + BAR.length;
  }
  return [...columns, [from, Math.max(from, width)]];
}

/** A zero-width marker that attaches `roles[index]` to the row it starts; removed before the row is displayed. */
export const roleMarker = (index: number): string => `\x1b]5379;${index}\x07`;

export class CopyRoles {
  readonly #tui: Tui;
  readonly #rows = drawnRoles;
  readonly #formulas = new Map<number, { latex: string; tall: boolean }>();

  constructor(tui: Tui) {
    this.#tui = tui;
  }

  /** Takes the markers out of the rows drawn of a source, and notes what they say. */
  clean(
    rows: readonly string[],
    { roles, source }: { roles: readonly RowRole[]; source: string },
    previous?: readonly string[],
    shared = 0,
  ): readonly string[] {
    const kept = previous && shared ? this.#rows.get(previous)?.slice(0, shared) : undefined;
    const tagged = kept ?? [];
    const tail = !rows.some((row) => row.includes("\x1b]5379;"))
      ? rows
      : rows.map((row, i) => {
          if (!row.includes("\x1b]5379;")) return row;
          const placed: PlacedRole[] = [];
          const cleaned = row.replace(MARKER, (_marker, index: string, at: number) => {
            const role = roles[Number(index)];
            if (!role) return "";
            if (role.kind === "rule") {
              placed.push(role);
              return "";
            }
            const plain = (part: string): string => this.#tui.stripTerminalSequences(part.replace(MARKER, ""));
            // Where a quotation has no room for its bar, Pi draws none.
            if (role.kind === "quote" && !plain(row.slice(at)).startsWith(BAR)) return "";
            const column = this.#tui.visibleWidth(plain(row.slice(0, at)));
            placed.push({ ...role, column: role.kind === "code" ? column + role.offset : column });
            return "";
          });
          if (placed.length) tagged[i + shared] = placed;
          return cleaned;
        });
    const result = shared && previous ? previous.slice(0, shared).concat(tail) : tail;
    if (tagged.length) {
      this.#rows.set(result, tagged);
      originals.set(tagged, { source, reader: this });
    }
    return result;
  }

  /** What a picture stands for. One with several rows is copied once. */
  formula(id: number, latex: string, tall: boolean): void {
    this.#formulas.set(id, { latex, tall });
  }

  forget(id: number) {
    this.#formulas.delete(id);
  }

  text(rows: readonly SelectedRow[], screen?: DrawnScreen, selection?: Selection): string {
    const drawn = selection ? selectedRows(screen?.currentLayout?.root, selection, this.#rows) : undefined;
    const out: string[] = [];
    const emitted = new Map<number, number>();
    const readers = new Map<Roles, readonly CodeReader[]>();
    let codeOpen = false;
    let titles: SelectedCells | undefined;
    let chosen: SelectedCells | undefined;
    for (const row of rows) {
      const { value: roles = [], left = 0, values = [], index = 0 } = drawn?.get(row.position ?? -1) ?? {};
      if (!row.text.includes(PLACEHOLDER)) emitted.clear();
      const cells = roles.find((role): role is Placed<"table"> => role.kind === "table");
      if (!cells?.continued) {
        this.#addCells(out, titles, chosen);
        titles = chosen = undefined;
      }
      if (cells || roles.some((role) => role.kind === "rule")) {
        if (cells) {
          const start = left + cells.column;
          titles = cells.titles && this.#choose(cells.titles, row, start, titles, cells.firstColumn);
          chosen = this.#choose(cells, row, start, chosen, cells.firstColumn);
        }
        codeOpen = false;
        continue;
      }
      const code = roles.find(isCode);
      if (code) {
        if (!readers.has(values)) readers.set(values, this.#readers(values));
        const piece = readers.get(values)![index]!(code.line, ...this.#letters(code, row, left));
        if (code.from && codeOpen) out[out.length - 1] += piece;
        else out.push(piece);
        codeOpen = true;
        continue;
      }
      codeOpen = false;
      const quoted = roles.some((role) => role.kind === "quote");
      this.#addRow(out, quoted ? this.#withoutBars(row, roles, left) : row, emitted);
    }
    this.#addCells(out, titles, chosen);
    return out.join("\n");
  }

  /** What is selected of a row between two of its columns. */
  #selected({ end, line, start }: SelectedRow, from: number, to: number): string {
    const first = Math.max(from, start);
    const count = Math.max(0, Math.min(to, end) - first);
    return this.#tui.stripTerminalSequences(this.#tui.sliceByColumn(line, first, count, true));
  }

  /** A row of a quotation without its bars, nor the margin before them. */
  #withoutBars(row: SelectedRow, roles: readonly PlacedRole[], left: number): SelectedRow {
    const parts = textColumns(roles, this.#tui.visibleWidth(row.line) - left).map(([from, to]) =>
      this.#selected(row, from + left, to + left),
    );
    const text = parts.filter((part, index) => index === parts.length - 1 || part.trim()).join("");
    return { ...row, text: text.trimEnd() };
  }

  /** For each row of a component with code, what tells how its line was written. */
  #readers(roles: Roles): readonly CodeReader[] {
    const source = new WrittenCode(originals.get(roles)?.source ?? "");
    let reader: CodeReader;
    return roles.map((placed) => {
      const code = placed.find(isCode);
      if (code && !code.line && !code.from) reader = source.next(code.code);
      return reader;
    });
  }

  /** From which letter of its line to which one a row with code is selected. */
  #letters({ code, column, from, line, to, width }: Placed<"code">, row: SelectedRow, left: number): [number, number] {
    const shown = code.lines[line]!.slice(from, to);
    const before = (end: number): number => this.#tui.sliceByColumn(shown, 0, end - column - left, true).length;
    return [
      row.start > column + left ? from + before(row.start) : from,
      row.end < column + left + width ? from + before(row.end) : to,
    ];
  }

  /** The cells whose text the selection touches in a line of a row, together with those in its lines before. */
  #choose(
    role: Cells,
    row: SelectedRow,
    left: number,
    before: SelectedCells | undefined,
    firstColumn = 0,
  ): SelectedCells | undefined {
    let chosen = before;
    for (const [i, [from, to]] of role.columns.entries()) {
      const index = firstColumn + i;
      const start = Math.max(from + left, row.start);
      const end = Math.min(to + left, row.end);
      if (start >= end) continue;
      chosen ??= { cells: role.cells, parts: new Map(), first: index, last: index, lines: 0 };
      chosen.first = Math.min(chosen.first, index);
      chosen.last = Math.max(chosen.last, index);
      if (chosen.lines) continue;
      const text = this.#tui.stripTerminalSequences(this.#tui.sliceByColumn(row.line, start, end - start, true));
      chosen.parts.set(index, { ...row, start, end, text });
    }
    if (chosen) chosen.lines++;
    return chosen;
  }

  /** Adds cells with tabs between them. Those of a row with several lines are whole: its lines have parts of them all. */
  #addCells(out: string[], ...rows: readonly (SelectedCells | undefined)[]): void {
    for (const row of rows) if (row) out.push(this.#cellsText(row));
  }

  #cellsText({ cells, first, last, lines, parts }: SelectedCells): string {
    const textOf = (cell: string, index: number): string => {
      if (lines > 1) return this.cellText(cell);
      const text: string[] = [];
      const part = parts.get(first + index);
      if (part) this.#addRow(text, part, new Map());
      return text.join(" ").trim();
    };
    return cells
      .slice(first, last + 1)
      .map(textOf)
      .join("\t");
  }

  cellText(cell: string): string {
    const lines: string[] = [];
    for (const line of unfolded(cell).split("\n")) {
      let goesOn = false;
      const latex = line.replace(PLACEHOLDER_RUN, (run) => {
        const [placed] = placements(run);
        goesOn ||= Boolean(placed?.row);
        return placed && !placed.row ? (this.#formulas.get(placed.id)?.latex ?? "") : "";
      });
      append(lines, this.#tui.stripTerminalSequences(latex).trim(), goesOn);
    }
    // A copied row of a table is one line, however many rows its cells have.
    return lines.filter(Boolean).join(" ");
  }

  /** Adds a row with the LaTeX of its formulas. The rows of a tall one stand for it only once. */
  #addRow(out: string[], row: SelectedRow, emitted: Map<number, number>): void {
    if (!row.text.includes(PLACEHOLDER)) {
      out.push(row.text);
      return;
    }
    const replacements: string[] = [];
    let begins = false;
    let continues = false;
    for (const { id, row: part, cells, at } of placements(row.line)) {
      const start = this.#tui.visibleWidth(this.#tui.stripTerminalSequences(row.line.slice(0, at)));
      if (start + this.#tui.visibleWidth(cells) <= row.start || start >= row.end) continue;
      const formula = this.#formulas.get(id);
      const prior = emitted.get(id);
      if (formula?.tall && part !== undefined) emitted.set(id, part);
      const repeated = formula?.tall && prior !== undefined && part === prior + 1;
      if (repeated) continues = true;
      else if (formula) begins = true;
      replacements.push(repeated ? "" : (formula?.latex ?? ""));
    }
    let index = 0;
    const text = row.text.replace(PICTURE_CELLS, () => replacements[index++] ?? "");
    // A row of a diagram has no text at all.
    if (text.trim() || begins) append(out, /^\s*\$[\s\S]*\$\s*$/.test(text) ? text.trim() : text, continues && !begins);
  }
}

/** The same words as Copy, including a wrapped cell whose lines don't form one terminal selection. */
export function copiedCell(rows: readonly string[], first: number, column: number, titles = false): string | undefined {
  const roles = rolesOf(rows);
  const row = roles[first]?.find((role) => role.kind === "table");
  const cell = (titles ? row?.titles : row)?.cells[column];
  return cell !== undefined ? originals.get(roles)?.reader.cellText(cell) : undefined;
}

type SelectionColumns = (
  line: string,
  row: number,
  selection: Selection,
  minColumn?: number,
  maxColumn?: number,
) => { start: number; end: number };
interface AltScreenPrototype extends DrawnScreen {
  getActiveSelectionText(): string | undefined;
  getSelectionColumns: SelectionColumns;
}

export function installSelectionCopy(tui: Tui, roles: CopyRoles) {
  const prototype = tui.TuiAltScreen?.prototype as unknown as AltScreenPrototype | undefined;
  if (!prototype) return;
  let capture: { rows: Omit<SelectedRow, "text">[]; selection?: Selection } | undefined;
  // Let Pi do the hit testing. Its text extractor calls getSelectionColumns once per selected row.
  return patchMethods(prototype, { owner: "selection" }, (native) => ({
    getSelectionColumns(line, row, selection, minColumn, maxColumn) {
      const columns = native.getSelectionColumns.call(this, line, row, selection, minColumn, maxColumn);
      if (capture) {
        capture.selection = selection;
        capture.rows.push({ line, position: row, ...columns });
      }
      return columns;
    },
    getActiveSelectionText() {
      const outer = capture;
      capture = { rows: [] };
      try {
        const text = native.getActiveSelectionText.call(this);
        const { rows, selection } = capture;
        if (text === undefined || !rows.length) return text;
        const lines = text.split("\n");
        if (lines.length !== rows.length) return text;
        const selected = rows.map((row, index) => ({ ...row, text: lines[index]! }));
        // Of rows that are only drawn there is nothing to copy.
        return roles.text(selected, this, selection) || undefined;
      } finally {
        capture = outer;
      }
    },
  }));
}
