import { patchMethods } from "../host/patch.ts";
import { selectedRows, type Selection, type DrawnScreen } from "../host/selected-rows.ts";
import { PLACEHOLDER, PLACEHOLDER_CELLS, PLACEHOLDER_RUN, placements, imageIdAt } from "../terminal/kitty-wire.ts";

type Tui = Pick<typeof import("@earendil-works/pi-tui"), "TuiAltScreen" | "stripTerminalSequences" | "visibleWidth">;

export type RowRole =
  | { kind: "rule" }
  | { kind: "quote" }
  | { kind: "code"; text: string; continued: boolean; offset: number }
  | { kind: "table"; cells: readonly string[]; continued: boolean };
type PlacedRole =
  | Exclude<RowRole, { kind: "code" }>
  | (Extract<RowRole, { kind: "code" }> & { column: number; width: number });

interface SelectedRow {
  line: string;
  start: number;
  end: number;
  text: string;
  position?: number;
}

const MARKER = /\x1b\]5379;(\d+)\x07/g;
const QUOTE_BARS = /^\s*(?:│ ?)+/;

/** A zero-width marker that attaches `roles[index]` to the row it starts; removed before the row is displayed. */
export const roleMarker = (index: number): string => `\x1b]5379;${index}\x07`;

export class CopyRoles {
  readonly #tui: Tui;
  readonly #rows = new WeakMap<readonly string[], readonly PlacedRole[][]>();
  readonly #formulas = new Map<number, { source: string; display: boolean }>();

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
            if (role.kind !== "code") {
              placed.push(role);
              return "";
            }
            const before = row.slice(0, at).replace(MARKER, "");
            const column = this.#tui.visibleWidth(this.#tui.stripTerminalSequences(before)) + role.offset;
            placed.push({ ...role, column, width: this.#tui.visibleWidth(role.text) });
            return "";
          });
          if (placed.length) tagged[i + shared] = placed;
          return cleaned;
        });
    const result = shared && previous ? previous.slice(0, shared).concat(tail) : tail;
    if (tagged.length) this.#rows.set(result, tagged);
    return result;
  }

  formula(id: number, source: string, display: boolean): void {
    this.#formulas.set(id, { source, display });
  }

  forget(id: number) {
    this.#formulas.delete(id);
  }

  text(rows: readonly SelectedRow[], screen?: DrawnScreen, selection?: Selection): string {
    const drawn = selection ? selectedRows(screen?.currentLayout?.root, selection, this.#rows) : undefined;
    const out: string[] = [];
    const emitted = new Map<number, number>();
    let codeOpen = false,
      tableOpen = false;
    for (const row of rows) {
      const { value: roles = [], left = 0 } = drawn?.get(row.position ?? -1) ?? {};
      if (!row.text.includes(PLACEHOLDER)) emitted.clear();
      if (roles.some((role) => role.kind === "rule")) {
        codeOpen = false;
        tableOpen = false;
        continue;
      }
      const cells = roles.find((role): role is Extract<PlacedRole, { kind: "table" }> => role.kind === "table");
      if (cells) {
        if (!cells.continued || !tableOpen) out.push(cells.cells.map((cell) => this.#cellText(cell)).join("\t"));
        tableOpen = true;
        codeOpen = false;
        continue;
      }
      tableOpen = false;
      const text = this.#withFormulas(row, emitted);
      if (text === undefined) continue;
      const code = roles.find((role): role is Extract<PlacedRole, { kind: "code" }> => role.kind === "code");
      if (code) {
        const from = code.column + left;
        const whole = row.start <= from && row.end >= from + code.width;
        const piece = whole ? code.text : text.slice(Math.max(0, from - row.start));
        if (code.continued && codeOpen) out[out.length - 1] += piece;
        else out.push(piece);
        codeOpen = true;
        continue;
      }
      codeOpen = false;
      out.push(roles.some((role) => role.kind === "quote") ? text.replace(QUOTE_BARS, "") : text);
    }
    return out.join("\n");
  }

  #cellText(cell: string): string {
    const latex = cell.replace(PLACEHOLDER_RUN, (run) => {
      const formula = this.#formulas.get(imageIdAt(run) ?? 0);
      return formula ? `$${formula.source}$` : "";
    });
    return this.#tui.stripTerminalSequences(latex).trim();
  }

  /** Replace formula placeholder cells with their LaTeX; undefined drops a row that only repeats a display formula. */
  #withFormulas(row: SelectedRow, emitted: Map<number, number>): string | undefined {
    if (!row.text.includes(PLACEHOLDER)) return row.text;
    const replacements: string[] = [];
    let repeatsOnly = true;
    for (const { id, row: part, cells, at } of placements(row.line)) {
      const start = this.#tui.visibleWidth(this.#tui.stripTerminalSequences(row.line.slice(0, at)));
      if (start + this.#tui.visibleWidth(cells) <= row.start || start >= row.end) continue;
      const formula = this.#formulas.get(id);
      if (!formula) {
        replacements.push("");
        continue;
      }
      const prior = emitted.get(id);
      if (formula.display && part !== undefined) emitted.set(id, part);
      if (formula.display && prior !== undefined && part === prior + 1) {
        replacements.push("");
        continue;
      }
      repeatsOnly = false;
      replacements.push(formula.display ? `$$${formula.source}$$` : `$${formula.source}$`);
    }
    let index = 0;
    const text = row.text.replace(PLACEHOLDER_CELLS, () => replacements[index++] ?? "");
    if (!text.trim()) return repeatsOnly ? undefined : "";
    return /^\s*\$\$[\s\S]*\$\$\s*$/.test(text) ? text.trim() : text;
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
