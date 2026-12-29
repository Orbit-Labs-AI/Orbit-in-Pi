import type { ContextCategoryItem, ContextCategoryRow, ContextContents, TurnSummary } from "../protocol/snapshot.ts";
import { systemCategory } from "./parts.ts";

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

/** A text every request begins with, or a turn of the session. */
export type InspectorItem =
  | { readonly id: string; readonly text: ContextCategoryItem; readonly turn?: undefined }
  | { readonly id: string; readonly turn: TurnSummary; readonly text?: undefined };

const TURN_ONLY: ReadonlySet<InspectorFilter> = new Set<InspectorFilter>([
  "user",
  "assistant",
  "thinking",
  "compaction",
]);
const COMPACTION_ROLES: ReadonlySet<string> = new Set(["compactionsummary", "branchsummary", "compaction"]);
const HARNESS_ROLES: ReadonlySet<string> = new Set(["custom", "bashexecution", "system"]);

const isInjected = (turn: TurnSummary): boolean =>
  turn.isHarnessInjected || turn.isEphemeral || turn.harnessInjectionCount !== 0;

const TURN_FILTERS: Readonly<Record<InspectorFilter, (turn: TurnSummary, role: string) => boolean>> = {
  all: () => true,
  harness: (turn, role) => isInjected(turn) || HARNESS_ROLES.has(role),
  injected: (turn) => isInjected(turn),
  user: (_turn, role) => role === "user",
  assistant: (_turn, role) => role === "assistant",
  thinking: (turn) => turn.tokens.reasoning > 0,
  tools: (turn, role) => turn.toolCount > 0 || role === "toolresult",
  compaction: (_turn, role) => COMPACTION_ROLES.has(role),
};

function isTextListed(
  { key, label }: ContextCategoryRow,
  text: ContextCategoryItem,
  filter: InspectorFilter,
  query: string,
): boolean {
  const injected = text.isHarness || text.isEphemeral;
  if (!injected && !systemCategory(key)) return false;
  if (filter === "tools" && key !== "tool_defs") return false;
  if (filter === "injected" && !injected) return false;
  return !query || `${text.name} ${text.badge} ${label}`.toLowerCase().includes(query);
}

function isTurnListed(turn: TurnSummary, filter: InspectorFilter, query: string): boolean {
  if (!TURN_FILTERS[filter](turn, turn.role.toLowerCase())) return false;
  if (!query) return true;
  const { role, customType, model, preview, turnIndex } = turn;
  return `${role} ${customType ?? ""} ${model ?? ""} ${preview} #${turnIndex}`.toLowerCase().includes(query);
}

/** The texts every request begins with, and then the turns, as far as the filter and the search let them through. */
export function inspectorItems(
  { categories }: ContextContents,
  turns: readonly TurnSummary[],
  filter: InspectorFilter,
  search: string,
): InspectorItem[] {
  const query = search.trim().toLowerCase();
  const items: InspectorItem[] = [];
  for (const category of TURN_ONLY.has(filter) ? [] : categories)
    for (const text of category.items)
      if (isTextListed(category, text, filter, query)) items.push({ id: `text:${text.blockId}`, text });
  for (const turn of turns) if (isTurnListed(turn, filter, query)) items.push({ id: turn.entryId, turn });
  return items;
}
