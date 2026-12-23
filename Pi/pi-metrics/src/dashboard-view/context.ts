import type { ContextCategoryRow, ContextDeferredRow, DashboardSnapshot } from "../protocol/snapshot.ts";
import { field } from "./cells.ts";
import { Table } from "./columns.ts";
import { addedBy, contextFill } from "./context-labels.ts";
import type { Frame, Hint, Tab, Update } from "./contract.ts";
import { fmtPct, fmtTok } from "./format.ts";
import { page } from "./list.ts";
import { hBar } from "./meters.ts";
import { cacheWord, type Palette } from "./palette.ts";
import { fold, Selection, type Row } from "./rows.ts";
import { tiles } from "./sheet.ts";

type ContextItem = ContextCategoryRow["items"][number];
type FlattenedContextRow =
  | { kind: "category"; category: ContextCategoryRow; expanded: boolean }
  | { kind: "item"; categoryKey: string; parent: number; item: ContextItem };

/** What a row says of a category, of a text in it, or of what is not loaded. */
interface Part {
  readonly tokens: number;
  readonly pct?: number;
  readonly rawChars?: number;
  readonly word: string;
}

function partTable(cols: number, p: Palette, largest: number): Table<Part> {
  return new Table<Part>(cols, p, 40, [
    { head: "tokens", width: 9, cell: ({ tokens }) => p.fg(fmtTok(tokens)) },
    { head: "", cell: ({ tokens }, width) => hBar(tokens / largest, width, p.fg2, p.faint) },
    { head: "share", width: 8, cell: ({ pct }) => (pct === undefined ? "" : p.fg2(fmtPct(pct, 1))) },
    {
      head: "characters",
      width: 12,
      from: 84,
      cell: ({ rawChars }) => (rawChars === undefined ? "" : p.fg2(fmtTok(rawChars))),
    },
    { head: "cache", width: 14, words: true, from: 62, cell: ({ word }) => word },
  ]);
}

function contextTiles(snap: DashboardSnapshot, cols: number, p: Palette): string[] {
  const { calibrated, remainingTokens, toCompactionTokens, cacheBoundaryTokens, deferred } = snap.context;
  const { used, win, pct } = contextFill(snap);
  const waiting = deferred.reduce((sum, { tokens }) => sum + tokens, 0);
  const count = deferred.reduce((sum, row) => sum + row.count, 0);
  return tiles(
    [
      win > 0 && {
        name: "Left",
        value: fmtTok(remainingTokens ?? win - used),
        tone: pct !== null && pct >= 75 ? "warn" : undefined,
        remarks: [toCompactionTokens !== null && `compacts in ${fmtTok(toCompactionTokens)}`],
      },
      {
        name: calibrated ? "Used" : "Used, estimated",
        value: fmtTok(used),
        remarks: [win > 0 && `${fmtPct(pct, 1)} of ${fmtTok(win)}`],
      },
      cacheBoundaryTokens !== null && {
        name: "Cached",
        value: `~${fmtTok(cacheBoundaryTokens)}`,
        remarks: ["of it, from the start", "from the start"],
      },
      waiting > 0 && { name: "Not loaded", value: fmtTok(waiting), remarks: [`${count} tools`] },
    ],
    cols,
    p,
  );
}

/** The rows in order. Only categories are indexed: thousands of texts in an unfolded one stay in the snapshot. */
class Categories {
  readonly expanded = new Set<string>();
  #ordered: ContextCategoryRow[] = [];
  #source?: readonly ContextCategoryRow[];
  length = 0;
  largest = 1;

  update(categories: readonly ContextCategoryRow[], selection: Selection) {
    if (this.#source === categories) return;
    const selected = this.at(selection.index);
    this.#source = categories;
    this.#ordered = [...categories].sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label));
    this.largest = Math.max(1, this.#ordered[0]?.tokens ?? 0);
    this.#count();
    selection.index = this.#position(selected) ?? selection.at(this.length);
  }

  #position(selected: FlattenedContextRow | undefined) {
    if (!selected) return;
    const key = selected.kind === "item" ? selected.categoryKey : selected.category.key;
    let row = 0;
    for (const category of this.#ordered) {
      if (category.key === key) {
        if (selected.kind === "category") return row;
        const child = category.items.findIndex((item) => item.blockId === selected.item.blockId);
        return row + 1 + child;
      }
      row += this.#size(category);
    }
    return;
  }

  at(index: number): FlattenedContextRow | undefined {
    const position = index;
    for (const category of this.#ordered) {
      const expanded = this.expanded.has(category.key);
      if (index === 0) return { kind: "category", category, expanded };
      index--;
      if (!expanded) continue;
      const item = category.items[index];
      if (item) return { kind: "item", categoryKey: category.key, parent: position - index - 1, item };
      index -= category.items.length;
    }
    return;
  }

  set(key: string, expanded: boolean) {
    if (expanded) this.expanded.add(key);
    else this.expanded.delete(key);
    this.#count();
  }

  #size(category: ContextCategoryRow) {
    return 1 + (this.expanded.has(category.key) ? category.items.length : 0);
  }

  #count() {
    this.length = this.#ordered.reduce((total, category) => total + this.#size(category), 0);
  }
}

export class Context implements Tab {
  readonly label = "Context";
  readonly short = "Ctx";
  readonly hints: readonly Hint[] = [
    ["↑↓", "select"],
    ["Space", "unfold"],
    ["Enter", "read a text"],
    ["q", "close"],
  ];
  readonly #read: (blockId: string) => void;
  readonly #rows = new Categories();
  readonly #selection = new Selection();

  constructor(read: (blockId: string) => void) {
    this.#read = read;
  }
  receive({ snapshot }: Update) {
    this.#rows.update(snapshot.context.categories, this.#selection);
  }

  #activate(row: FlattenedContextRow, key: string) {
    if (row.kind === "category") {
      this.#rows.set(row.category.key, key === "right" || (key !== "left" && !row.expanded));
    } else if (key === "enter") this.#read(row.item.blockId);
    else if (key === "left") {
      this.#rows.set(row.categoryKey, false);
      this.#selection.index = row.parent;
    }
  }

  press(key: string) {
    if (this.#selection.move(key, this.#rows.length, 6)) return;
    const row = this.#rows.at(this.#selection.index);
    if (row && ["space", "enter", "left", "right"].includes(key)) this.#activate(row, key);
  }

  #name(row: FlattenedContextRow, p: Palette): string {
    if (row.kind === "category") {
      const { category, expanded } = row;
      return `${p.muted(fold(category.items.length > 0, !expanded))} ${p.fg(field(category, category.label))}`;
    }
    const { item } = row;
    const badge = field(item, item.badge);
    // Under "System Prompt" nobody has to be told that a text is of the system.
    const tag = addedBy(item) ?? (row.categoryKey.includes(badge) ? "" : badge);
    return `    ${p.fg2(field(item, item.name))}${tag ? p.muted(`  ${tag}`) : ""}`;
  }

  draw(frame: Frame): Row[] {
    const { snap, cols, p } = frame;
    const table = partTable(cols, p, this.#rows.largest);
    const part = (row: ContextCategoryRow | ContextItem): Part => ({ ...row, word: cacheWord(p, row.cacheStatus) });
    const parts = new Map(
      snap.context.deferred.map((row: ContextDeferredRow) => [
        { tokens: row.tokens, word: p.muted(`${row.count} tools`) },
        row,
      ]),
    );
    const label = (item: Part): string => {
      const row = parts.get(item);
      return `  ${p.fg2(row ? field(row, row.label) : "")}`;
    };
    return page(
      frame,
      [...contextTiles(snap, cols, p), ""],
      {
        head: table.head("Contents"),
        items: this.#rows,
        selection: this.#selection,
        minimum: 6,
        empty: "Nothing yet.",
        render: (row) => table.row(this.#name(row, p), part(row.kind === "category" ? row.category : row.item)),
        click: (index, row) => {
          this.#selection.index = index;
          this.#activate(row, "enter");
        },
      },
      [table.group("Not loaded", [...parts.keys()], label, false)],
    );
  }
}
