import type { ContextCategoryItem, ContextCategoryRow, TurnSummary } from "../protocol/snapshot.ts";
import { systemCategory } from "./context-labels.ts";
import type { Items } from "./rows.ts";

export const FILTERS = [
  { id: "all", label: "All" },
  { id: "harness", label: "Harness" },
  { id: "user", label: "User" },
  { id: "assistant", label: "Assistant" },
  { id: "thinking", label: "Thinking" },
  { id: "tools", label: "Tools" },
  { id: "injected", label: "Injected" },
  { id: "compaction", label: "Compaction" },
] as const;
export type InspectorFilter = (typeof FILTERS)[number]["id"];

type Block = { kind: "context"; id: string; title: string; tokens: number; isHarness: boolean; isEphemeral: boolean };
export type InspectorItem = Block | { kind: "turn"; id: string; turn: TurnSummary };

const TURN_ONLY_FILTERS: ReadonlySet<InspectorFilter> = new Set<InspectorFilter>([
  "user",
  "assistant",
  "thinking",
  "compaction",
]);
const COMPACTION_ROLES: ReadonlySet<string> = new Set(["compactionsummary", "branchsummary", "compaction"]);
const HARNESS_ROLES: ReadonlySet<string> = new Set(["custom", "bashexecution", "system"]);

const injectedTurn = (turn: TurnSummary): boolean =>
  turn.isHarnessInjected || turn.isEphemeral || turn.harnessInjectionCount !== 0;

const TURN_FILTERS: Readonly<Record<InspectorFilter, (turn: TurnSummary, role: string) => boolean>> = {
  all: () => true,
  harness: (turn, role) => injectedTurn(turn) || HARNESS_ROLES.has(role),
  injected: (turn) => injectedTurn(turn),
  user: (_turn, role) => role === "user",
  assistant: (_turn, role) => role === "assistant",
  thinking: (turn) => turn.tokens.reasoning > 0,
  tools: (turn, role) => turn.toolCount > 0 || role === "toolresult",
  compaction: (_turn, role) => COMPACTION_ROLES.has(role),
};

function contextItemListed(
  cat: ContextCategoryRow,
  ci: ContextCategoryItem,
  filter: InspectorFilter,
  q: string,
): boolean {
  const injected = ci.isHarness || ci.isEphemeral;
  const key = cat.key;
  if (!injected && !systemCategory(key)) return false;
  if (filter === "tools" && key !== "tool_defs") return false;
  if (filter === "injected" && !injected) return false;
  return !q || `${ci.name} ${ci.badge} ${cat.label}`.toLowerCase().includes(q);
}

function turnListed(turn: TurnSummary, filter: InspectorFilter, q: string): boolean {
  if (!TURN_FILTERS[filter](turn, turn.role.toLowerCase())) return false;
  return (
    !q ||
    `${turn.role} ${turn.customType ?? ""} ${turn.model ?? ""} ${turn.preview} #${turn.turnIndex}`
      .toLowerCase()
      .includes(q)
  );
}

// Unfiltered rows address the protocol window directly. A search stores just matching positions, extended on append.
export class InspectorItems implements Items<InspectorItem> {
  #categories: readonly ContextCategoryRow[] = [];
  #blocks: Block[] = [];
  #turns: readonly TurnSummary[] = [];
  #scanned = 0;
  #matches: number[] | undefined;
  #filter: InspectorFilter = "all";
  #query = "";

  get filter() {
    return this.#filter;
  }
  get firstTurn() {
    return this.#blocks.length;
  }
  get length() {
    return this.firstTurn + (this.#matches?.length ?? this.#turns.length);
  }

  filterBy(filter: InspectorFilter, search: string) {
    const query = search.trim().toLowerCase();
    if (filter === this.#filter && query === this.#query) return;
    this.#filter = filter;
    this.#query = query;
    this.#indexContext();
    this.#indexTurns(0);
  }

  update(categories: readonly ContextCategoryRow[], turns: readonly TurnSummary[], removed: readonly TurnSummary[]) {
    const previous = this.firstTurn;
    if (this.#categories !== categories) {
      this.#categories = categories;
      this.#indexContext();
    }
    let gone = removed.length;
    if (this.#matches) gone = removed.reduce((n, turn) => n + Number(turnListed(turn, this.#filter, this.#query)), 0);
    this.show(turns, removed.length > 0);
    return { previous, gone };
  }

  show(turns: readonly TurnSummary[], trimmed = false) {
    const start = trimmed || this.#turns !== turns ? 0 : this.#scanned;
    this.#turns = turns;
    if (!start || this.#scanned !== turns.length) this.#indexTurns(start);
  }

  #indexContext() {
    this.#blocks = [];
    if (TURN_ONLY_FILTERS.has(this.#filter)) return;
    for (const cat of this.#categories)
      for (const item of cat.items) {
        if (contextItemListed(cat, item, this.#filter, this.#query)) {
          const { blockId: id, name: title, tokens, isHarness, isEphemeral } = item;
          this.#blocks.push({ kind: "context", id, title, tokens, isHarness, isEphemeral });
        }
      }
  }

  #indexTurns(start: number) {
    this.#scanned = this.#turns.length;
    if (this.#filter === "all" && !this.#query) {
      this.#matches = undefined;
      return;
    }
    if (!start) this.#matches = [];
    for (let i = start; i < this.#turns.length; i++) {
      const turn = this.#turns[i];
      if (turn && turnListed(turn, this.#filter, this.#query)) this.#matches?.push(i);
    }
  }

  #turn(position: number) {
    const i = position - this.firstTurn;
    const index = this.#matches ? this.#matches[i] : i;
    return index === undefined ? undefined : this.#turns[index];
  }

  at(position: number): InspectorItem | undefined {
    if (position < this.firstTurn) return this.#blocks[position];
    const turn = this.#turn(position);
    return turn ? { kind: "turn", id: turn.entryId, turn } : undefined;
  }

  nearest(target: number): number | undefined {
    if (this.firstTurn >= this.length) return;
    let low = this.firstTurn,
      high = this.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const turn = this.#turn(mid);
      if (turn && turn.turnIndex < target) low = mid + 1;
      else high = mid;
    }
    const before = this.#turn(low - 1),
      after = this.#turn(low);
    return before && (!after || target - before.turnIndex <= after.turnIndex - target) ? low - 1 : low;
  }
}
