import { plural } from "../kit/text.ts";
import type {
  ContextCategoryItem,
  ContextCategoryRow,
  ContextDeferredRow,
  DashboardSnapshot,
} from "../protocol/snapshot.ts";
import { cacheMark, type Mark } from "./colors.ts";

/** What Pi and its extensions put into every request, unlike what was said in the session. */
const SYSTEM: ReadonlySet<string> = new Set([
  "system_prompt",
  "rules_context",
  "skills",
  "tool_defs",
  "harness_injected",
]);

export const systemCategory = (key: string): boolean => SYSTEM.has(key);

/** Who added a text: a hook for one request, the harness for good, or neither. */
export function addedBy({ isEphemeral, isHarness }: { isEphemeral?: boolean; isHarness?: boolean }) {
  return isEphemeral ? "hook" : isHarness ? "harness" : undefined;
}

export function contextFill(snap: DashboardSnapshot): { used: number; win: number; pct: number | null } {
  const { context, model } = snap;
  const used = context.usedTokens ?? 0;
  const win = context.contextWindow ?? model.contextWindow ?? 0;
  return { used, win, pct: context.percent ?? (win > 0 ? (used / win) * 100 : null) };
}

const estimated = (characters: number): number => Math.ceil(characters / 4);

/** What makes the lengths of all texts add up to the tokens that the provider counted. */
export function tokenScale({ context, contents }: DashboardSnapshot): number {
  const sum = contents.categories.reduce((total, { rawChars }) => total + estimated(rawChars), 0);
  // Before the first request Pi counts 0, which is the size of no text.
  return context.usedTokens && sum > 0 ? context.usedTokens / sum : 1;
}

export const tokensOf = (characters: number, scale: number): number => Math.round(estimated(characters) * scale);

/** The size of what the model could load and has not. */
export function absentTokens(snap: DashboardSnapshot): number {
  const scale = tokenScale(snap);
  return snap.contents.deferred.reduce((sum, { rawChars }) => sum + tokensOf(rawChars, scale), 0);
}

/** What the request before this one had too is in the cache, once a reply has read from that. */
export function textCache({ isShared }: ContextCategoryItem, { context }: DashboardSnapshot): Mark {
  return cacheMark(isShared && context.cacheBoundaryTokens !== null ? "cached" : "fresh");
}

export function categoryCache({ shared, items }: ContextCategoryRow, { context }: DashboardSnapshot): Mark {
  if (!shared || context.cacheBoundaryTokens === null) return cacheMark("fresh");
  return cacheMark(shared < items.length ? "mixed" : "cached");
}

export function deferredCount(rows: readonly ContextDeferredRow[]): string {
  const badges = rows.flatMap(({ items }) => items.map(({ badge }) => badge));
  const skills = badges.filter((badge) => badge === "skill").length;
  const prompts = badges.filter((badge) => badge === "prompt").length;
  const tools = badges.length - skills - prompts;
  const words = [
    tools > 0 && plural(tools, "tool"),
    skills > 0 && plural(skills, "skill"),
    prompts > 0 && plural(prompts, "prompt"),
  ];
  return words.filter(Boolean).join(", ");
}
