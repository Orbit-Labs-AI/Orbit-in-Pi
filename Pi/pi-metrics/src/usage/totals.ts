import type { Usage } from "@earendil-works/pi-ai";
import type { ContextUsage } from "@earendil-works/pi-coding-agent";
import { amount, isAmount } from "../numbers.ts";

export interface Totals {
  input: number;
  output: number;
  /** Part of the output, never added to it. */
  reasoning: number;
  imageOutput: number;
  cacheRead: number;
  cacheWrite: number;
  /** Part of the cache writes. */
  cacheWrite1h: number;
  totalTokens: number;
  cost: number;
  /** The part of the cost estimated at API rates for work a plan covers: not a charge. */
  equivalentCost?: number;
}

const KEYS = [
  "input",
  "output",
  "reasoning",
  "imageOutput",
  "cacheRead",
  "cacheWrite",
  "cacheWrite1h",
  "totalTokens",
  "cost",
] as const satisfies readonly (keyof Totals)[];

export function emptyTotals(): Totals {
  return {
    input: 0,
    output: 0,
    reasoning: 0,
    imageOutput: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    totalTokens: 0,
    cost: 0,
  };
}

export function addTotals(target: Totals, more: Totals): void {
  for (const key of KEYS) target[key] += more[key];
  if (more.equivalentCost) target.equivalentCost = (target.equivalentCost ?? 0) + more.equivalentCost;
}

export function sumTotals(...parts: readonly Totals[]): Totals {
  const sum = emptyTotals();
  for (const part of parts) addTotals(sum, part);
  return sum;
}

/** Takes an amount back out; rounding never leaves less than nothing. */
export function subtractTotals(target: Totals, amount: Totals): void {
  for (const key of KEYS) target[key] = Math.max(0, target[key] - amount[key]);
  if (amount.equivalentCost) target.equivalentCost = Math.max(0, (target.equivalentCost ?? 0) - amount.equivalentCost);
}

/** Adds how far a source grew since it was counted last, and remembers it as counted. */
export function addGrowth(target: Totals, counted: Totals, now: Totals): void {
  for (const key of KEYS) {
    const growth = Math.max(0, now[key] - counted[key]);
    target[key] += growth;
    counted[key] += growth;
  }
  const estimated = (now.equivalentCost ?? 0) - (counted.equivalentCost ?? 0);
  if (estimated > 0) {
    target.equivalentCost = (target.equivalentCost ?? 0) + estimated;
    counted.equivalentCost = now.equivalentCost;
  }
}

/** Takes the larger of each figure: two sources that report the same work at different times. True when one rose. */
export function raiseTotals(target: Totals, other: Totals): boolean {
  let raised = false;
  const raise = (key: keyof Totals, value: number): void => {
    if (value <= (target[key] ?? 0)) return;
    target[key] = value;
    raised = true;
  };
  for (const key of KEYS) if (key !== "totalTokens") raise(key, other[key]);
  raise("equivalentCost", other.equivalentCost ?? 0);
  raise(
    "totalTokens",
    Math.max(other.totalTokens, target.input + target.output + target.cacheRead + target.cacheWrite),
  );
  return raised;
}

export function sameTotals(a: Totals, b: Totals): boolean {
  return KEYS.every((key) => a[key] === b[key]) && a.equivalentCost === b.equivalentCost;
}

export function hasUsage(totals: Totals): boolean {
  return KEYS.some((key) => totals[key] > 0);
}

type Prompt = Pick<Totals, "input" | "cacheRead" | "cacheWrite">;

export function promptTokens({ input, cacheRead, cacheWrite }: Prompt): number {
  return input + cacheRead + cacheWrite;
}

/** The share of the prompt that came from the cache, from 0 to 100; null without a prompt. */
export function cacheHit(prompt: Prompt): number | null {
  const tokens = promptTokens(prompt);
  return tokens > 0 ? (prompt.cacheRead / tokens) * 100 : null;
}

type Price = Pick<Totals, "cost" | "equivalentCost">;

const dollars = (value: number): string => "$" + Number(value.toFixed(6));

/** The value at API rates includes the work covered by a plan. Only the rest is metered. */
export function formatCost({ cost, equivalentCost = 0 }: Price, money = dollars): string {
  if (!(equivalentCost > 0)) return money(cost);
  return `${money(Math.max(0, cost - equivalentCost))} · PLAN ≈${money(equivalentCost)}`;
}

/** Alongside a dashboard value that includes both parts. */
export function equivalentNote({ cost, equivalentCost = 0 }: Price): string {
  if (!(equivalentCost > 0)) return "";
  return equivalentCost >= cost - 1e-9 ? " on plan" : ` (COST ${formatCost({ cost, equivalentCost })})`;
}

export function shareOf(tokens: number | null, contextWindow: number): ContextUsage {
  return { tokens, contextWindow, percent: tokens === null ? null : (tokens / contextWindow) * 100 };
}

export function cleanContext(usage: ContextUsage | null | undefined): ContextUsage | null {
  if (!usage || !amount(usage.contextWindow)) return null;
  const { tokens, contextWindow, percent } = usage;
  return { tokens: isAmount(tokens) ? tokens : null, contextWindow, percent: isAmount(percent) ? percent : null };
}

export function contextTokens(usage: Partial<Usage> = {}): number {
  const { totalTokens, input, output, cacheRead, cacheWrite } = usage;
  return amount(totalTokens) || amount(input) + amount(output) + amount(cacheRead) + amount(cacheWrite);
}
