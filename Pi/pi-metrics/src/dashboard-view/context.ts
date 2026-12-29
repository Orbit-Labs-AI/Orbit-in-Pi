import { clean } from "../format.ts";
import type { Column } from "../kit/layout/columns.ts";
import type { Line } from "../kit/layout/line.ts";
import { List } from "../kit/layout/list.ts";
import type { Look } from "../kit/layout/look.ts";
import type { Reading } from "../kit/layout/reader.ts";
import type { Action } from "../kit/layout/view.ts";
import { plural } from "../kit/text.ts";
import type {
  ContextCategoryItem,
  ContextCategoryRow,
  ContextContents,
  ContextDeferredRow,
  DashboardSnapshot,
} from "../protocol/snapshot.ts";
import { cacheMark, type Mark } from "./colors.ts";
import type { Preview, Surroundings, Tab, Update } from "./contract.ts";
import { flow, tiles } from "./figures.ts";
import { fmtPct, fmtTok } from "./format.ts";
import { Detail, Glance } from "./history.ts";
import { belowFigures, FOLD, foldAction, folds, previewOf, tableBlocks, type Block } from "./list-tab.ts";
import { barText, paintBar } from "./meters.ts";
import {
  absentTokens,
  addedBy,
  categoryCache,
  contextFill,
  deferredCount,
  textCache,
  tokenScale,
  tokensOf,
} from "./parts.ts";

/** The key of what the model could load and has not. */
const DEFERRED = "deferred:";

interface Row {
  readonly id: string;
  readonly name: string;
  readonly characters: number;
  /** The category it is, or belongs to. */
  readonly group: string;
  readonly category?: ContextCategoryRow;
  readonly deferred?: ContextDeferredRow;
  /** A text of a category, which can be read. */
  readonly item?: ContextCategoryItem;
  /** What would be loaded, and what it is. */
  readonly absent?: string;
}

const rowOfText = (group: string, item: ContextCategoryItem): Row => {
  const badge = clean(item.badge);
  // Under "System Prompt" nobody has to be told that a text is of the system.
  const tag = addedBy(item) ?? (group.includes(badge) ? "" : badge);
  const name = clean(item.name);
  return { id: item.blockId, name: tag ? `${name} (${tag})` : name, characters: item.rawChars, group, item };
};

/** The largest category first, with its texts where it is open; what is not loaded comes last. */
function contentRows({ categories, deferred }: ContextContents, open: ReadonlySet<string>): Row[] {
  const sorted = categories.toSorted((a, b) => b.rawChars - a.rawChars || a.label.localeCompare(b.label));
  return [
    ...sorted.flatMap((category): Row[] => [
      { id: category.key, name: category.label, characters: category.rawChars, group: category.key, category },
      ...(open.has(category.key) ? category.items.map((item) => rowOfText(category.key, item)) : []),
    ]),
    ...deferred.flatMap((row): Row[] => {
      const id = DEFERRED + row.key;
      const texts = row.items.map(({ name, badge, rawChars }, at): Row => ({
        id: `${id}:${at}`,
        name: clean(name),
        characters: rawChars,
        group: id,
        absent: clean(badge),
      }));
      return [
        { id, name: row.label, characters: row.rawChars, group: id, deferred: row },
        ...(open.has(id) ? texts : []),
      ];
    }),
  ];
}

const isGroup = ({ category, deferred }: Row): boolean => Boolean(category ?? deferred);

/** What the context consists of, and each text of it. */
export class Context implements Tab {
  readonly label = "Context";
  readonly about = "what fills the context, and every text in it";
  readonly beside = 112;
  readonly #detail: Detail<{ kind: "context"; blockId: string }>;
  readonly #glance = new Glance();
  readonly #open = new Set<string>();
  readonly #list: List<Row>;
  readonly #look: Look;
  readonly #tables = new WeakMap<object, { scale: number; blocks: readonly Block[] }>();
  #snap: DashboardSnapshot | undefined;
  #rows: readonly Row[] = [];
  #scale = 1;
  #largest = 1;

  constructor(around: Surroundings) {
    this.#look = around.look;
    this.#detail = new Detail(around);
    const isOpen = (row: Row): boolean => this.#open.has(row.id);
    this.#list = new List<Row>(
      {
        ...around,
        // Enter and a tap unfold a category: there is nothing in it to read but its texts.
        open: (view, above) => {
          const row = this.#list.selected;
          if (row && isGroup(row)) this.#fold(row, !isOpen(row));
          else around.open(view, above);
        },
      },
      {
        title: this.label,
        items: () => this.#rows,
        id: ({ id }) => id,
        columns: this.#columns(isOpen),
        empty: "Nothing yet.",
        detail: (row) => this.#read(row),
        actions: (row) => (row && isGroup(row) ? [foldAction(isOpen(row), () => this.press("space"))] : []),
      },
    );
  }

  get actions(): readonly Action[] {
    return this.#list.actions;
  }

  receive({ snapshot }: Update): void {
    if (this.#snap?.contents === snapshot.contents && this.#snap.context === snapshot.context) return;
    const { contents } = snapshot;
    if (this.#snap?.contents !== contents) {
      this.#detail.forget();
      this.#rows = contentRows(contents, this.#open);
      this.#largest = Math.max(1, ...contents.categories.map(({ rawChars }) => rawChars));
    }
    this.#snap = snapshot;
    this.#scale = tokenScale(snapshot);
  }

  press(key: string, text = ""): boolean {
    const row = this.#list.selected;
    const open = row && isGroup(row) ? folds(key, this.#open.has(row.id)) : undefined;
    if (row && open !== undefined) this.#fold(row, open);
    else if (key === "left" && row && row.id !== row.group) {
      this.#list.select(row.group);
      this.#fold({ ...row, id: row.group }, false);
    } else return key === "left" || this.#list.press(key, text);
    return true;
  }

  scroll(rows: number): void {
    this.#list.scroll(rows);
  }

  draw(width: number, rows: number, look: Look): Line[] {
    return belowFigures((room) => this.#figures(room, look), this.#list, width, rows, look);
  }

  preview(): Preview | undefined {
    return previewOf(
      this.#list,
      this.#glance,
      ({ id }) => id,
      (row) => this.#read(row),
    );
  }

  #fold({ id }: Pick<Row, "id">, isOpen: boolean): void {
    if (isOpen) this.#open.add(id);
    else this.#open.delete(id);
    if (this.#snap) this.#rows = contentRows(this.#snap.contents, this.#open);
  }

  #columns(isOpen: (row: Row) => boolean): Column<Row>[] {
    const look = this.#look;
    const isLoaded = ({ absent, deferred }: Row): boolean => absent === undefined && !deferred;
    const name = (row: Row): string => {
      if (!isGroup(row)) return `${FOLD.none}${FOLD.none}${row.name}`;
      return (isOpen(row) ? FOLD.open : FOLD.closed) + (row.deferred ? `Not loaded: ${row.name}` : row.name);
    };
    return [
      {
        head: "contents",
        min: 14,
        lines: 2,
        cell: name,
        paint: (text, row) => look.fg(isLoaded(row) ? "text" : "muted", text),
      },
      { head: "tokens", align: "right", cell: ({ characters }) => fmtTok(this.#tokens(characters)) },
      {
        head: "",
        fill: 32,
        min: 10,
        rank: 3,
        cell: (row, width) => (isLoaded(row) ? barText(row.characters / this.#largest, width) : ""),
        paint: (text) => paintBar(text, look),
      },
      { head: "share", align: "right", rank: 1, cell: (row) => (isLoaded(row) ? this.#share(row) : "") },
      { head: "characters", align: "right", rank: 4, cell: ({ characters }) => fmtTok(characters) },
      {
        head: "cache",
        rank: 2,
        cell: (row) => this.#cache(row)[1],
        paint: (text, row) => look.fg(this.#cache(row)[0], text),
      },
    ];
  }

  #tokens(characters: number): number {
    return tokensOf(characters, this.#scale);
  }

  #share({ characters }: Row): string {
    const used = this.#snap?.context.usedTokens;
    return used ? fmtPct((this.#tokens(characters) / used) * 100, 1) : "";
  }

  #cache({ item, category }: Row): Mark {
    const snap = this.#snap;
    if (snap && item) return textCache(item, snap);
    return snap && category ? categoryCache(category, snap) : cacheMark("unknown");
  }

  #figures(width: number, look: Look): string[] {
    const snap = this.#snap;
    if (!snap) return [];
    const { isEstimated, remainingTokens, toCompactionTokens, cacheBoundaryTokens } = snap.context;
    const { deferred } = snap.contents;
    const { used, win, pct } = contextFill(snap);
    const absent = absentTokens(snap);
    return tiles(
      [
        win > 0 && {
          name: "Left",
          value: fmtTok(remainingTokens ?? win - used),
          color: pct !== null && pct >= 75 ? "warning" : undefined,
          remarks: [toCompactionTokens !== null && `compacts in ${fmtTok(toCompactionTokens)}`],
        },
        {
          name: isEstimated ? "Used, estimated" : "Used",
          value: `${isEstimated ? "≈" : ""}${fmtTok(used)}`,
          remarks: [win > 0 && `${fmtPct(pct, 1)} of ${fmtTok(win)}`],
        },
        cacheBoundaryTokens !== null && {
          name: "Cached",
          value: `~${fmtTok(cacheBoundaryTokens)}`,
          remarks: ["of it, from the start"],
        },
        absent > 0 && { name: "Not loaded", value: `~${fmtTok(absent)}`, remarks: [deferredCount(deferred)] },
      ],
      width,
      look,
      true,
    );
  }

  #read(row: Row): Reading {
    const { category, deferred, item, absent } = row;
    if (category ?? deferred) return this.#readGroup(row);
    const tokens = `${fmtTok(this.#tokens(row.characters))} tokens`;
    const characters = `${row.characters.toLocaleString("en-US")} characters`;
    if (!item)
      return {
        title: row.name,
        head: [(width, look) => flow([absent, tokens, characters], width, look)],
        body: "Not loaded. The model knows its name and what it is for, and can load the rest by itself.",
      };
    const answer = this.#detail.of({ kind: "context", blockId: item.blockId });
    const facts = [addedBy(item) ?? "system", tokens, characters, this.#cache(row), answer?.sourcePath];
    return {
      title: clean(item.name),
      head: [(width, look) => flow(facts, width, look)],
      body: answer === undefined ? "Reading…" : (answer?.content ?? "It is not in the context any more."),
    };
  }

  /** The texts of a category, the largest first. */
  #readGroup({ category, deferred, name, characters }: Row): Reading {
    const { items } = category ?? deferred ?? { items: [] };
    const facts = [
      `${fmtTok(this.#tokens(characters))} tokens`,
      `${characters.toLocaleString("en-US")} characters`,
      plural(items.length, "text"),
    ];
    return {
      title: name,
      head: [(width, look) => flow(facts, width, look)],
      body: items.length ? this.#largestFirst(items) : "It has no parts of its own.",
    };
  }

  #largestFirst(items: ContextCategoryRow["items"] | ContextDeferredRow["items"]): readonly Block[] {
    const known = this.#tables.get(items);
    if (known?.scale === this.#scale) return known.blocks;
    const texts = [...items].sort((a, b) => b.rawChars - a.rawChars);
    const columns: Column<(typeof texts)[number]>[] = [
      { head: "largest first", min: 14, cell: ({ name }) => clean(name) },
      { head: "tokens", align: "right", cell: ({ rawChars }) => fmtTok(this.#tokens(rawChars)) },
    ];
    const blocks = tableBlocks(columns, texts, true);
    this.#tables.set(items, { scale: this.#scale, blocks });
    return blocks;
  }
}
