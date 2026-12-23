import type { Model, ModelCost, ModelCostRates, Usage } from "@earendil-works/pi-ai";
import { amount, average, positive } from "../numbers.ts";
import { activeRates } from "./catalog.ts";
import { cacheHit, promptTokens, type Totals } from "./totals.ts";

/** Fewer missed tokens than this are rounding of the provider's cache blocks. */
const NOISE_TOKENS = 1024;
const DEFAULT_TTL_MS = 5 * 60 * 1000;

/** Pi keeps the lifetimes of caches in seconds. */
export const lifetimeMs = (seconds: unknown): number | null => (positive(seconds) ?? 0) * 1000 || null;

export const cacheTtlMs = (model?: Pick<Model<string>, "promptCache">): number =>
  lifetimeMs(model?.promptCache?.short) ?? DEFAULT_TTL_MS;

export type CacheMiss = "eviction" | "partial" | "idle_ttl" | "model_switch";
export type CacheStatus = "cached" | "fresh" | "mixed" | "unknown" | CacheMiss;

interface CachedPrompt {
  /** `provider/model`: every model has a cache of its own. */
  readonly model: string;
  readonly at: number;
  readonly tokens: Pick<Totals, "input" | "cacheRead" | "cacheWrite">;
  readonly cost: Pick<Usage["cost"], "input" | "cacheRead" | "cacheWrite">;
  readonly rates: ModelCost | undefined;
  readonly ttlMs: number;
}

export interface CacheStep {
  readonly status: CacheStatus;
  readonly missedTokens: number;
  readonly missedCost: number;
}

interface PreviousPrompt {
  readonly model: string;
  readonly at: number;
  readonly tokens: number;
  /** Whether the provider ever reported cache tokens; one that does not cannot miss. */
  readonly reportsCache: boolean;
}

function missPrice({ tokens, cost }: CachedPrompt, rates: ModelCostRates | undefined): number {
  const paidTokens = tokens.input + tokens.cacheWrite;
  const paid = paidTokens > 0 ? (cost.input + cost.cacheWrite) / paidTokens : 0;
  const read = tokens.cacheRead > 0 ? cost.cacheRead / tokens.cacheRead : amount(rates?.cacheRead) / 1_000_000;
  return Math.max(0, paid - read);
}

/** What the prompt had cost without a cache. A write costs more than plain input, which later reads have to earn back. */
function costWithoutCache({ tokens, cost }: CachedPrompt, rates: ModelCostRates | undefined): number {
  const paid = tokens.input > 0 ? cost.input / tokens.input : 0;
  const rate = rates ? amount(rates.input) / 1_000_000 : paid;
  return rate > 0
    ? cost.input + (tokens.cacheRead + tokens.cacheWrite) * rate
    : cost.input + cost.cacheRead + cost.cacheWrite;
}

function missReason(prompt: CachedPrompt, previous: PreviousPrompt): CacheMiss {
  if (prompt.model !== previous.model) return "model_switch";
  if (prompt.at - previous.at > prompt.ttlMs) return "idle_ttl";
  return prompt.tokens.cacheRead === 0 ? "eviction" : "partial";
}

/** Whether each request found the prefix it shares with the one before in the cache, and what that saved or cost. */
export class CacheHealth {
  latestHit: number | null = null;
  lastCallAt: number | null = null;
  savings = 0;
  withoutCache = 0;
  wasteTokens = 0;
  waste = 0;
  hits = 0;
  compared = 0;
  readonly misses: Record<CacheMiss, number> = { eviction: 0, partial: 0, idle_ttl: 0, model_switch: 0 };
  readonly #read: Pick<Totals, "input" | "cacheRead" | "cacheWrite"> = { input: 0, cacheRead: 0, cacheWrite: 0 };
  #prefixShares = 0;
  #previous: PreviousPrompt | undefined;

  get cumulativeHit(): number | null {
    return cacheHit(this.#read);
  }

  get prefixHit(): number | null {
    return average(this.#prefixShares, this.compared);
  }

  /** The conversation was replaced by a summary, so the next prompt shares nothing with the last. */
  forget(): void {
    this.#previous = undefined;
  }

  /** Pi kept the cache alive with a request of its own. */
  warm(model: string, tokens: CachedPrompt["tokens"], at: number): void {
    const size = promptTokens(tokens);
    if (size > 0) this.#previous = { model, at, tokens: size, reportsCache: true };
  }

  observe(prompt: CachedPrompt): CacheStep {
    const { model, at, tokens, cost } = prompt;
    const size = promptTokens(tokens);
    if (!size) return { status: "unknown", missedTokens: 0, missedCost: 0 };
    const rates = prompt.rates && activeRates(prompt.rates, size).rates;
    const withoutCache = costWithoutCache(prompt, rates);
    this.latestHit = cacheHit(tokens);
    this.lastCallAt = at;
    this.savings += withoutCache - (cost.input + cost.cacheRead + cost.cacheWrite);
    this.withoutCache += withoutCache;
    for (const key of ["input", "cacheRead", "cacheWrite"] as const) this.#read[key] += tokens[key];

    const previous = this.#previous;
    const reportsCache = tokens.cacheRead + tokens.cacheWrite > 0 || (previous?.reportsCache ?? false);
    this.#previous = { model, at, tokens: size, reportsCache };
    const missedTokens = previous && reportsCache ? this.#missed(Math.min(previous.tokens, size), tokens.cacheRead) : 0;
    if (!previous || !missedTokens)
      return { status: tokens.cacheRead > 0 ? "cached" : "fresh", missedTokens: 0, missedCost: 0 };
    const missedCost = missedTokens * missPrice(prompt, rates);
    const status = missReason(prompt, previous);
    this.wasteTokens += missedTokens;
    this.waste += missedCost;
    this.misses[status]++;
    return { status, missedTokens, missedCost };
  }

  #missed(prefix: number, read: number): number {
    this.compared++;
    this.#prefixShares += Math.min(100, (read / prefix) * 100);
    if (prefix - read > NOISE_TOKENS) return prefix - read;
    this.hits++;
    return 0;
  }
}
