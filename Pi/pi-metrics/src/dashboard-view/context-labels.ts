import type { DashboardSnapshot } from "../protocol/snapshot.ts";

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
  const ctx = snap.context;
  const used = ctx.usedTokens ?? 0;
  const win = ctx.contextWindow ?? snap.model.contextWindow ?? 0;
  return { used, win, pct: ctx.percent ?? (win > 0 ? (used / win) * 100 : null) };
}
