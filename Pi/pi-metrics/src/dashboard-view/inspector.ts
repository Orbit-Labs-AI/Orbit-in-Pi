import type { ContextBlockInspection, TurnInspection } from "../protocol/inspection.ts";
import type { Question } from "../protocol/questions.ts";
import type { TurnSummary } from "../protocol/snapshot.ts";
import { equivalentNote } from "../usage/totals.ts";
import { field, padCells, sanitizeInline, withoutLastGrapheme } from "./cells.ts";
import { Table } from "./columns.ts";
import { addedBy } from "./context-labels.ts";
import type { DashboardHost, Frame, Hint, Tab, Update } from "./contract.ts";
import { fmtClock, fmtMs, fmtRate, fmtTok, fmtUsd } from "./format.ts";
import { Detail, History } from "./history.ts";
import { FILTERS, InspectorItems, type InspectorFilter, type InspectorItem } from "./inspector-items.ts";
import { cacheWord, type Palette } from "./palette.ts";
import { Reader } from "./reader.ts";
import { chipBar, Line, Selection, type Row } from "./rows.ts";
import { groupWidth, tiles } from "./sheet.ts";

/** From this width on the list and the reader stand side by side. */
const SPLIT = 88;
const BETWEEN = 4;
type Target = Extract<Question, { kind: "turn" | "context" }>;

const ROLES = new Map([
  ["user", "User"],
  ["assistant", "Assistant"],
  ["toolResult", "Tool"],
]);

function roleOf(turn: Pick<TurnSummary, "role"> & Partial<TurnSummary>): string {
  if (turn.isEphemeral) return "Hook";
  if (turn.isHarnessInjected || turn.role === "custom") return "Harness";
  return ROLES.get(turn.role) ?? "Summary";
}

const tokensOf = ({ tokens: t }: Pick<TurnSummary, "tokens">): number =>
  t.input + t.output + t.cacheRead + t.cacheWrite;

/** What the session keeps of a turn, whether it was only listed or is being read. */
function turnTiles(turn: TurnSummary | TurnInspection, cols: number, p: Palette): string[] {
  const { tokens, ttftMs, effTps, costUsd } = turn;
  const clock = fmtClock(turn.timestampMs);
  const total = tokensOf(turn);
  const parts = [`${fmtTok(tokens.input)} in`, `${fmtTok(tokens.output)} out`];
  const cached = [
    tokens.cacheRead > 0 && `${fmtTok(tokens.cacheRead)} cached`,
    tokens.cacheWrite > 0 && `${fmtTok(tokens.cacheWrite)} written`,
  ].filter(Boolean);
  const added = "harnessInjectionCount" in turn ? turn.harnessInjectionCount : 0;
  return tiles(
    [
      {
        name: `Turn ${turn.turnIndex}`,
        value: roleOf(turn),
        remarks: [turn.model && `${clock}  ${field(turn, turn.model)}`, clock],
      },
      total > 0
        ? {
            name: "Tokens",
            value: fmtTok(total),
            remarks: [
              tokens.reasoning > 0 && `${parts.join(", ")}, ${fmtTok(tokens.reasoning)} thinking`,
              parts.join(", "),
            ],
          }
        : added > 0 && { name: "Added", value: String(added), remarks: ["by extensions and Pi"] },
      costUsd > 0 && {
        name: `Cost${equivalentNote({ cost: costUsd, equivalentCost: turn.equivalentCost })}`,
        value: fmtUsd(costUsd),
        remarks: [cached.join(", "), cached[0]],
      },
      ttftMs !== null && {
        name: effTps === null ? "TTFT" : "Speed",
        value: effTps === null ? fmtMs(ttftMs) : fmtRate(effTps),
        remarks: [effTps !== null && `TTFT ${fmtMs(ttftMs)}`],
      },
    ],
    cols,
    p,
  );
}

function blockTiles(
  block: Extract<InspectorItem, { kind: "context" }> | ContextBlockInspection,
  cols: number,
  p: Palette,
): string[] {
  const by = addedBy(block);
  const read = "rawChars" in block;
  return tiles(
    [
      {
        name: "Context",
        value: by === "hook" ? "Hook" : by ? "Harness" : "System",
        remarks: [by === "hook" ? "for one request" : "in every request"],
      },
      { name: "Tokens", value: fmtTok(block.tokens), remarks: [read && `${block.rawChars} characters`] },
      read && block.cacheStatus !== "unknown" && { name: "Cache", value: cacheWord(p, block.cacheStatus) },
    ],
    cols,
    p,
  );
}

export class Inspector implements Tab {
  readonly label = "Inspector";
  readonly short = "Ins";
  readonly hints: readonly Hint[] = [
    ["↑↓", "select"],
    ["Enter", "read"],
    ["f", "filter"],
    ["/", "search"],
    ["x", "fold"],
    ["w", "wrap"],
    ["Esc", "back"],
  ];
  readonly #detail: Detail<Target>;
  readonly #history: History<"turns">;
  readonly #items = new InspectorItems();
  readonly #selection = new Selection();
  readonly #reader = new Reader();
  #search = "";
  #editing = false;
  #focus = false;

  constructor(host: DashboardHost) {
    this.#detail = new Detail(host);
    this.#history = new History(host, "turns");
  }

  receive({ snapshot, trim }: Update) {
    this.#history.update(snapshot.turns, snapshot.listTotals.turns);
    const removed = this.#history.reading ? [] : (trim?.turns ?? []);
    const { previous, gone } = this.#items.update(snapshot.context.categories, this.#history.items, removed);
    if (this.#selection.index >= previous && (previous || gone)) {
      this.#selection.index = this.#items.firstTurn + Math.max(0, this.#selection.index - previous - gone);
    }
  }

  enter() {
    if (!this.#detail.target) this.#inspect(false);
  }

  readContext(blockId: string) {
    this.#editing = false;
    this.#search = "";
    this.#items.filterBy("all", "");
    this.#detail.open = true;
    this.#focus = true;
    this.#reader.reset();
    this.#detail.load({ kind: "context", blockId });
  }

  #inspect(open: boolean) {
    const index = this.#selection.at(this.#items.length);
    const item = this.#items.at(index);
    if (!item) return;
    this.#selection.index = index;
    this.#reader.reset();
    if (open) this.#detail.open = true;
    const previous = this.#detail.target;
    const id = previous?.kind === "turn" ? previous.entryId : previous?.blockId;
    if (previous?.kind === item.kind && id === item.id && this.#detail.value) return;
    this.#detail.load(
      item.kind === "turn" ? { kind: "turn", entryId: item.id } : { kind: "context", blockId: item.id },
    );
  }

  #filter(filter: InspectorFilter, search: string, inspect: boolean) {
    this.#search = search;
    this.#selection.index = 0;
    this.#items.filterBy(filter, search);
    if (inspect) this.#inspect(false);
  }

  capture(key: string): boolean {
    if (!this.#editing) return false;
    const filter = this.#items.filter;
    if (key === "escape" || key === "enter") {
      this.#editing = false;
      this.#filter(filter, key === "escape" ? "" : this.#search, key === "enter");
    } else if (key === "backspace") this.#filter(filter, withoutLastGrapheme(this.#search), false);
    else if (key === "space" || key === " ") this.#filter(filter, this.#search + " ", false);
    else if ([...key].length === 1) {
      const clean = sanitizeInline(key);
      if (clean) this.#filter(filter, this.#search + clean, false);
    }
    return true;
  }

  prompt(p: Palette) {
    return this.#editing ? p.accent(`Search: ${this.#search}▏`) + p.muted("  (Enter apply · Esc cancel)") : undefined;
  }

  #near(absolute: number, inspect: boolean) {
    this.#items.show(this.#history.items);
    const index = this.#items.nearest(absolute);
    if (index === undefined) return;
    this.#selection.index = index;
    if (inspect) this.#inspect(false);
  }

  #move(key: string, split: boolean) {
    const history = this.#history;
    const index = this.#selection.index;
    const step = key === "pageUp" || key === "pageDown" ? 8 : 1;
    const older = (key === "up" || key === "pageUp") && index <= this.#items.firstTurn;
    if (history.first > 0 && (key === "home" || older)) {
      history.go(key === "home" ? 0 : history.first - step, "older", (_, target) => this.#near(target, split));
    } else if (key === "end" && history.resume()) {
      this.#near(Number.MAX_SAFE_INTEGER, split);
    } else if (
      history.reading &&
      (key === "down" || key === "pageDown") &&
      (index >= this.#items.length - 1 || this.#items.firstTurn === this.#items.length)
    ) {
      history.go(history.last + step, "newer", (_, target) => this.#near(target, split));
    } else if (this.#selection.move(key, this.#items.length, 8) && split) this.#inspect(false);
  }

  press(key: string, columns: number) {
    switch (key) {
      case "/":
        this.#editing = true;
        return;
      case "w":
        return this.#reader.wrap();
      case "x":
        return this.#reader.fold(this.#detail.value);
      case "f": {
        const next = (FILTERS.findIndex((f) => f.id === this.#items.filter) + 1) % FILTERS.length;
        return this.#filter(FILTERS[next]?.id ?? "all", this.#search, true);
      }
    }
    const split = columns >= SPLIT;
    const reading = split ? this.#focus : this.#detail.open;
    if (key === "escape") {
      if (this.#search) this.#filter(this.#items.filter, "", false);
      else if (reading) {
        this.#detail.open = false;
        this.#focus = false;
      }
    } else if (split && (key === "left" || key === "right")) this.#focus = key === "right";
    else if (reading) this.#reader.move(key);
    else if (key === "enter") {
      if (split) this.#focus = true;
      this.#inspect(true);
    } else this.#move(key, split);
  }

  #chips(cols: number, p: Palette): Line {
    const chips = FILTERS.map(({ id, label }) => ({
      label,
      on: this.#items.filter === id,
      click: () => this.#filter(id, this.#search, true),
    }));
    const bar = chipBar("Show", chips, cols, p);
    const search = `  /${sanitizeInline(this.#search)}`;
    return this.#search && bar.columns + search.length <= cols ? bar.add(p.accent(search)) : bar;
  }

  #name(item: InspectorItem, p: Palette): string {
    if (item.kind === "context") {
      const by = addedBy(item) ?? "system";
      return `     ${p.muted(padCells(by[0]?.toUpperCase() + by.slice(1), 10))} ${p.fg2(field(item, item.title))}`;
    }
    const { turn } = item;
    const said = field(turn, turn.preview || turn.customType || turn.role);
    return `${p.muted(String(turn.turnIndex).padEnd(4))} ${p.muted(padCells(roleOf(turn), 10))} ${p.fg2(said)}`;
  }

  /** The rows of the list below its head. */
  #list(cols: number, rows: number, split: boolean, p: Palette): Line[] {
    const table = new Table<InspectorItem>(cols, p, Number.POSITIVE_INFINITY, [
      {
        head: "tokens",
        width: 8,
        cell: (item) => {
          const tokens = item.kind === "context" ? item.tokens : tokensOf(item.turn);
          return tokens ? p.fg2(fmtTok(tokens)) : "";
        },
      },
      {
        head: "cost",
        width: 9,
        cell: (item) => (item.kind === "turn" && item.turn.costUsd > 0 ? p.fg(fmtUsd(item.turn.costUsd)) : ""),
      },
    ]);
    const { note } = this.#history;
    const title = note ? `Turns ${note}` : "Turns and context";
    const lines = [new Line().add(table.head(title))];
    if (!this.#items.length) return [...lines, new Line().add(p.muted("  Nothing like that."))];
    return [
      ...lines,
      ...this.#selection.draw(
        p,
        this.#items,
        rows - 1,
        (item) => table.row(this.#name(item, p), item),
        (index) => {
          this.#selection.index = index;
          this.#inspect(!split);
        },
      ),
    ];
  }

  /** What is read, or else what is selected. */
  #figures(reading: boolean, cols: number, p: Palette): string[] {
    const { value } = this.#detail;
    if (reading && value) return "blockId" in value ? blockTiles(value, cols, p) : turnTiles(value, cols, p);
    const item = this.#items.at(this.#selection.at(this.#items.length));
    if (!item) return [];
    return item.kind === "context" ? blockTiles(item, cols, p) : turnTiles(item.turn, cols, p);
  }

  draw({ cols, bodyRows, p }: Frame): Row[] {
    const split = cols >= SPLIT;
    const reading = split || this.#detail.open;
    const figures = this.#figures(reading, cols, p);
    const top: Row[] = [...(figures.length ? [...figures, ""] : []), this.#chips(cols, p), ""];
    const rows = Math.max(3, bodyRows - top.length);
    if (!reading) return [...top, ...this.#list(cols, rows, false, p)];
    const half = groupWidth(cols) === cols ? Math.floor((cols - BETWEEN) / 2) : groupWidth(cols);
    const width = split ? half : cols;
    const { value, loading } = this.#detail;
    const title = value ? ("blockId" in value ? field(value, value.title) : `Turn ${value.turnIndex}`) : "Text";
    const head = split && this.#focus ? p.accent(`› ${title}`) : p.fg(p.bold(title));
    const text = [padCells(head, width), ...this.#reader.draw(value, loading, width, rows - 1, p)];
    if (!split) return [...top, ...text];
    const list = this.#list(half, rows, true, p);
    return [
      ...top,
      ...Array.from({ length: Math.max(list.length, text.length) }, (_, i) => {
        const line = list[i] ?? new Line();
        return line.add(" ".repeat(Math.max(0, half + BETWEEN - line.columns)) + (text[i] ?? ""));
      }),
    ];
  }
}
