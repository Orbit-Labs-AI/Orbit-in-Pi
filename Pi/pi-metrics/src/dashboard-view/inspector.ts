import { clean } from "../format.ts";
import { cellWidth, shorten } from "../kit/layout/cells.ts";
import type { Column } from "../kit/layout/columns.ts";
import { Line } from "../kit/layout/line.ts";
import { List } from "../kit/layout/list.ts";
import type { Look } from "../kit/layout/look.ts";
import { pack } from "../kit/layout/pack.ts";
import type { Reading } from "../kit/layout/reader.ts";
import type { Action } from "../kit/layout/view.ts";
import type { DashboardSnapshot } from "../protocol/snapshot.ts";
import type { Preview, Surroundings, Tab, Update } from "./contract.ts";
import { flow } from "./figures.ts";
import { fmtTok, fmtUsd } from "./format.ts";
import { Detail, Glance, History, type Toward } from "./history.ts";
import { FILTERS, inspectorItems, type InspectorFilter, type InspectorItem } from "./inspector-items.ts";
import { PagedList, previewOf } from "./list-tab.ts";
import { addedBy, textCache, tokenScale, tokensOf } from "./parts.ts";
import { roleOf, TurnReader, turnTokens } from "./turn-reader.ts";

/** From here on the filters have a row of their own. */
const FILTERED = 12;
const AIRY = 16;
/** So near the edge of what is here, a whole page leads to the next one. */
const PAGE = 8;
const TOWARD: Readonly<Record<string, Toward>> = {
  home: "oldest",
  up: "older",
  pageUp: "older",
  down: "newer",
  pageDown: "newer",
  end: "latest",
};

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function withoutLastCharacter(text: string): string {
  const last = GRAPHEMES.segment(text).containing(text.length - 1);
  return last ? text.slice(0, last.index) : text;
}

const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** Every turn of the session with all it holds, and the texts that stand before them in each request. */
export class Inspector implements Tab {
  readonly label = "Inspector";
  readonly about = "every turn with its texts, thinking and tools";
  readonly beside = 100;
  readonly #around: Surroundings;
  readonly #texts: Detail<{ kind: "context"; blockId: string }>;
  readonly #turns: TurnReader;
  readonly #glance = new Glance();
  readonly #history: History<"turns">;
  readonly #list: PagedList<InspectorItem>;
  #snap: DashboardSnapshot | undefined;
  #items: readonly InspectorItem[] = [];
  #scale = 1;
  #filter: InspectorFilter = "all";
  #search = "";
  /** What is typed; undefined while nothing is. */
  #typed: string | undefined;

  constructor(around: Surroundings) {
    this.#around = around;
    this.#texts = new Detail(around);
    this.#turns = new TurnReader(around);
    this.#history = new History(around, "turns");
    this.#list = new PagedList<InspectorItem>(
      around,
      {
        title: this.label,
        items: () => this.#items,
        id: ({ id }) => id,
        columns: this.#columns(),
        empty: "Nothing like that.",
        detail: (item) => this.#read(item),
      },
      (key) => this.#turnPage(key),
    );
  }

  get typing(): boolean {
    return this.#typed !== undefined;
  }

  get actions(): readonly Action[] {
    if (this.typing)
      return [
        { key: "enter", label: "search", run: () => this.press("enter", "") },
        { key: "escape", label: "cancel", run: () => this.press("escape", "") },
      ];
    const next = FILTERS[(FILTERS.findIndex(({ id }) => id === this.#filter) + 1) % FILTERS.length]!;
    return [
      ...this.#list.actions,
      ...(this.#search ? [{ key: "escape", label: "end the search", run: () => void this.press("escape", "") }] : []),
      { key: "/", label: "search", rank: 1, run: () => void (this.#typed = this.#search) },
      {
        key: "f",
        label: next.id === "all" ? "show all" : `only ${next.label.toLowerCase()}`,
        rank: 2,
        run: () => this.#show(next.id, this.#search),
      },
    ];
  }

  receive({ snapshot, delta }: Update): void {
    if (delta.type === "live_tick") return;
    this.#turns.receive(delta);
    const before = this.#snap;
    const isFirst = before === undefined;
    this.#snap = snapshot;
    if (before?.contents !== snapshot.contents) this.#texts.forget();
    if (before?.context !== snapshot.context || before.contents !== snapshot.contents)
      this.#scale = tokenScale(snapshot);
    if (delta.type === "patch" && !delta.turnsAppend && !delta.contents) return;
    const isLast = this.#list.selected === this.#items.at(-1);
    this.#history.update(snapshot.turns, snapshot.listTotals.turns, delta.type === "snapshot");
    this.#collect();
    // Whoever looks at the latest turn goes on to the next one, unless it is being read.
    if (isFirst || (isLast && !this.#history.reading && this.#list.reading === undefined)) this.#toLast();
  }

  press(key: string, text: string): boolean {
    if (this.#typed !== undefined) return this.#type(key, text);
    if (key !== "escape" || !this.#search) return this.#list.press(key, text);
    this.#show(this.#filter, "");
    return true;
  }

  scroll(rows: number): void {
    this.#list.scroll(rows);
  }

  draw(width: number, rows: number, look: Look): Line[] {
    const top = [
      ...(this.typing || this.#search ? [this.#searchRow(width, look)] : []),
      ...(rows >= FILTERED ? [this.#filters(width, look)] : []),
      ...(rows >= AIRY ? [new Line()] : []),
    ];
    return [...top, ...this.#list.draw(width, rows - top.length, look)];
  }

  preview(): Preview | undefined {
    return previewOf(
      this.#list,
      this.#glance,
      ({ id }) => id,
      (item) => this.#read(item),
    );
  }

  #columns(): Column<InspectorItem>[] {
    const { look } = this.#around;
    const muted = (text: string): string => look.fg("muted", text);
    const history = this.#history;
    return [
      {
        head: "",
        align: "right",
        cell: ({ turn }) => (turn ? String(turn.turnIndex) : ""),
        paint: muted,
      },
      {
        head: "who",
        cell: ({ turn, text }) => (turn ? roleOf(turn) : capital(addedBy(text) ?? "system")),
        paint: muted,
      },
      {
        get head() {
          return history.reading ? "older turns, End: the latest" : "turns, context";
        },
        min: 12,
        lines: 1,
        cell: ({ turn, text }) => clean(turn ? turn.preview || turn.customType || turn.role : text.name),
      },
      {
        head: "tokens",
        align: "right",
        rank: 1,
        cell: ({ turn, text }) => {
          const tokens = turn ? turnTokens(turn) : this.#tokens(text.rawChars);
          return tokens ? fmtTok(tokens) : "";
        },
      },
      {
        head: "cost",
        align: "right",
        rank: 2,
        cell: ({ turn }) => (turn?.costUsd ? fmtUsd(turn.costUsd) : ""),
      },
    ];
  }

  #tokens(characters: number): number {
    return tokensOf(characters, this.#scale);
  }

  #collect(): void {
    if (!this.#snap) return;
    this.#items = inspectorItems(this.#snap.contents, this.#history.items, this.#filter, this.#typed ?? this.#search);
  }

  #toLast(): void {
    const last = this.#items.at(-1);
    if (last) this.#list.select(last.id);
  }

  #show(filter: InspectorFilter, search: string): void {
    this.#filter = filter;
    this.#search = search;
    this.#collect();
  }

  /** Beyond the first and the last turn that are here, further pages are asked for. */
  #turnPage(key: string): boolean {
    const toward = TOWARD[key];
    const { selected } = this.#list;
    if (!toward || !selected) return false;
    const history = this.#history;
    const near = key.startsWith("page") ? PAGE : 1;
    const first = toward === "older" ? this.#items.findIndex((item) => item.turn) : 0;
    const edge = toward === "older" ? this.#items.slice(first, first + near) : this.#items.slice(-near);
    return history.turn(toward, edge.includes(selected), (index) => {
      this.#collect();
      const id = history.items[index]?.entryId;
      if (id === undefined || !this.#list.select(id)) this.#toNearest(history.first + index);
    });
  }

  /** With a filter, the turn one wants to go to may not be listed. */
  #toNearest(turnIndex: number): void {
    const after = this.#items.find(({ turn }) => turn && turn.turnIndex >= turnIndex) ?? this.#items.at(-1);
    if (after) this.#list.select(after.id);
  }

  #type(key: string, text: string): boolean {
    const typed = this.#typed ?? "";
    if (key === "enter") this.#search = typed;
    if (key === "enter" || key === "escape") this.#typed = undefined;
    else if (key === "backspace") this.#typed = withoutLastCharacter(typed);
    else if (text) this.#typed = typed + (text.trim() ? clean(text) : " ");
    else if ([...key].length === 1) this.#typed = typed + clean(key);
    this.#collect();
    return true;
  }

  #searchRow(width: number, look: Look): Line {
    const text = look.fg("text", shorten(this.#typed ?? this.#search, width - 4 - Number(this.typing)));
    const cursor = this.typing ? `${look.cursor ?? ""}${look.fg("accent", "▏")}` : "";
    return new Line(`  ${look.fg("accent", "/")} ${text}${cursor}`);
  }

  #filters(width: number, look: Look): Line {
    const at = FILTERS.findIndex(({ id }) => id === this.#filter);
    const chips = FILTERS.map((filter, i) => ({ ...filter, ...(i === at ? {} : { rank: 1 + Math.abs(i - at) }) }));
    const more = (count: number): string => ` More ${count} `;
    const { rows, hidden } = pack(chips, width - 1, {
      width: ({ label }) => cellWidth(label) + 2,
      more: (count) => cellWidth(more(count)),
    });
    const line = new Line(" ");
    for (const { id, label } of rows[0] ?? []) {
      const text = ` ${label} `;
      const drawn =
        id === this.#filter ? look.bg("selectedBg", look.fg("accent", look.bold(text))) : look.fg("muted", text);
      line.add(drawn, () => this.#show(id, this.#search));
    }
    if (hidden.length) line.add(look.fg("accent", more(hidden.length)), () => this.#pickFilter());
    return line;
  }

  #pickFilter(): void {
    const around = this.#around;
    const list = new List<(typeof FILTERS)[number]>(around, {
      title: "Show only",
      items: () => FILTERS,
      id: ({ id }) => id,
      columns: [{ head: "", min: 10, cell: ({ label }) => label }],
      empty: "",
      choose: {
        label: "show",
        run: ({ id }) => {
          around.back();
          this.#show(id, this.#search);
        },
      },
    });
    list.select(this.#filter);
    around.open(list);
  }

  #read(item: InspectorItem): Reading {
    const { turn, text } = item;
    if (turn) return this.#turns.read(turn.entryId, turn);
    const answer = this.#texts.of({ kind: "context", blockId: text.blockId });
    const facts = [
      addedBy(text) === "hook" ? "for one request" : "in every request",
      `${fmtTok(this.#tokens(text.rawChars))} tokens`,
      `${text.rawChars.toLocaleString("en-US")} characters`,
      this.#snap && textCache(text, this.#snap),
      answer?.sourcePath,
    ];
    return {
      title: clean(text.name),
      head: [(width, look) => flow(facts, width, look)],
      body: answer === undefined ? "Reading…" : (answer?.content ?? "It is not in the context any more."),
    };
  }
}
