import { patchMethods } from "../host/patch.ts";
import { selectedRows, type Selection, type DrawnScreen } from "../host/selected-rows.ts";
import { PICTURE_CELLS, PLACEHOLDER, PLACEHOLDER_RUN, placements, unfolded } from "../terminal/kitty-wire.ts";

type Tui = Pick<
  typeof import("@earendil-works/pi-tui"),
  "TuiAltScreen" | "sliceByColumn" | "stripTerminalSequences" | "visibleWidth"
>;

export type RowRole =
  | { kind: "rule" }
  | { kind: "quote" }
  | { kind: "code"; text: string; continued: boolean; offset: number; width: number }
  /** `columns` has where the text of each cell begins and ends in this line of the row. */
  | { kind: "table"; cells: readonly string[]; columns: readonly (readonly [number, number])[]; continued: boolean };
type Placed<Kind> = Extract<RowRole, { kind: Kind }> & { column: number };
type PlacedRole = Exclude<RowRole, { kind: "code" | "table" }> | Placed<"code"> | Placed<"table">;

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
const QUOTE_BARS = /^\s*(?:│ ?)+/;
const PUNCTUATION = /^\s*\p{P}*\s*$/u;

/** Adds a row. One that only goes on with a tall formula has at most the punctuation that belongs behind it. */
function append(out: string[], text: string, goesOn: boolean): void {
  if (goesOn && out.length && PUNCTUATION.test(text)) out[out.length - 1] += text.trim();
  else out.push(text);
}

/** A zero-width marker that attaches `roles[index]` to the row it starts; removed before the row is displayed. */
export const roleMarker = (index: number): string => `\x1b]5379;${index}\x07`;

export class CopyRoles {
  readonly #tui: Tui;
  readonly #rows = new WeakMap<readonly string[], readonly PlacedRole[][]>();
  readonly #formulas = new Map<number, { latex: string; tall: boolean }>();

  constructor(tui: Tui) {
    this.#tui = tui;
  }

  clean(
    rows: readonly string[],
    roles: readonly RowRole[],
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
            if (role.kind !== "code" && role.kind !== "table") {
              placed.push(role);
              return "";
            }
            const before = row.slice(0, at).replace(MARKER, "");
            const column = this.#tui.visibleWidth(this.#tui.stripTerminalSequences(before));
            placed.push({ ...role, column: role.kind === "code" ? column + role.offset : column });
            return "";
          });
          if (placed.length) tagged[i + shared] = placed;
          return cleaned;
        });
    const result = shared && previous ? previous.slice(0, shared).concat(tail) : tail;
    if (tagged.length) this.#rows.set(result, tagged);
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
    let codeOpen = false;
    let chosen: SelectedCells | undefined;
    for (const row of rows) {
      const { value: roles = [], left = 0 } = drawn?.get(row.position ?? -1) ?? {};
      if (!row.text.includes(PLACEHOLDER)) emitted.clear();
      const cells = roles.find((role): role is Placed<"table"> => role.kind === "table");
      if (chosen && !cells?.continued) {
        this.#addCells(out, chosen);
        chosen = undefined;
      }
      if (cells || roles.some((role) => role.kind === "rule")) {
        if (cells) chosen = this.#choose(cells, row, left, chosen);
        codeOpen = false;
        continue;
      }
      const code = roles.find((role): role is Placed<"code"> => role.kind === "code");
      if (code) {
        const from = code.column + left;
        const whole = row.start <= from && row.end >= from + code.width;
        const piece = whole ? code.text : row.text.slice(Math.max(0, from - row.start));
        if (code.continued && codeOpen) out[out.length - 1] += piece;
        else out.push(piece);
        codeOpen = true;
        continue;
      }
      codeOpen = false;
      const quoted = roles.some((role) => role.kind === "quote");
      this.#addRow(out, quoted ? { ...row, text: row.text.replace(QUOTE_BARS, "") } : row, emitted);
    }
    if (chosen) this.#addCells(out, chosen);
    return out.join("\n");
  }

  /** The cells whose text the selection touches in a line of a row, together with those in its lines before. */
  #choose(role: Placed<"table">, row: SelectedRow, left: number, before?: SelectedCells): SelectedCells | undefined {
    let chosen = before;
    for (const [index, [from, to]] of role.columns.entries()) {
      const start = Math.max(from + role.column + left, row.start);
      const end = Math.min(to + role.column + left, row.end);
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
  #addCells(out: string[], { cells, first, last, lines, parts }: SelectedCells): void {
    const textOf = (cell: string, index: number): string => {
      if (lines > 1) return this.#cellText(cell);
      const text: string[] = [];
      const part = parts.get(first + index);
      if (part) this.#addRow(text, part, new Map());
      return text.join(" ").trim();
    };
    out.push(
      cells
        .slice(first, last + 1)
        .map(textOf)
        .join("\t"),
    );
  }

  #cellText(cell: string): string {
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
        return (
          roles.text(
            rows.map((row, index) => ({ ...row, text: lines[index]! })),
            this,
            selection,
          ) || text
        );
      } finally {
        capture = outer;
      }
    },
  }));
}
