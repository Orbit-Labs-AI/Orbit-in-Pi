import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { UsagePart } from "../contract/usage-marker.ts";
import type { ModelBreakdownRow } from "../protocol/snapshot.ts";
import { BillingTrail, isPlaceholder, replyBilling, type Billing } from "../usage/billing.ts";
import type { PriceCatalog } from "../usage/catalog.ts";
import { chargeFor, partCost, type Charge, type CostSource } from "../usage/cost.ts";
import { addTotals, emptyTotals, promptTokens, sumTotals, type Totals } from "../usage/totals.ts";

type RowUsage = Pick<Totals, "input" | "output" | "reasoning" | "cacheRead" | "cacheWrite">;

/** What Pi itself asked for: replies, summaries, and the requests that keep the cache warm. */
function isOwnRequest(entry: SessionEntry): boolean {
  if (entry.type === "message") return entry.message.role === "assistant";
  if (entry.type === "usage") return entry.kind === "cache_warm";
  return entry.type === "compaction" || entry.type === "branch_summary";
}

/** The usage of a whole session: each entry once, priced for the model that made it, with a row for every model. */
export class SessionUsage {
  readonly native = emptyTotals();
  /** The part of it that is Pi's own. */
  readonly main = emptyTotals();
  /** What the latest reply says of its price and of the model that made it. */
  costSource: CostSource = "unknown";
  responseModel: string | null = null;
  providerThinkingLevel: string | null = null;
  readonly #catalog: PriceCatalog;
  readonly #trail = new BillingTrail();
  readonly #rows = new Map<string, ModelBreakdownRow>();

  constructor(catalog: PriceCatalog) {
    this.#catalog = catalog;
  }

  get rows(): ModelBreakdownRow[] {
    return [...this.#rows.values()].map((row) => ({ ...row })).sort((a, b) => b.costUsd - a.costUsd);
  }

  add(entry: SessionEntry): Charge | undefined {
    const billed = this.#trail.follow(entry);
    if (!billed) return undefined;
    const { usage, billing } = billed;
    const charge = chargeFor(usage, billing, this.#catalog);
    addTotals(this.native, charge.totals);
    if (isOwnRequest(entry)) addTotals(this.main, charge.totals);
    if (billing?.parts) this.#addParts(billing.parts, charge.totals);
    else this.#addRow(billing, charge.totals, charge.totals.cost, charge.totals.equivalentCost);
    return charge;
  }

  pass(entryId: string): void {
    this.#trail.adopt(entryId);
  }

  /** What a reply on the branch tells of the model behind it; one that tells nothing clears what the last one said. */
  describe({ responseModel, ...message }: AssistantMessage, source: CostSource): void {
    const { providerThinkingLevel: level } = message as { providerThinkingLevel?: unknown };
    this.costSource = source;
    this.responseModel = responseModel || null;
    this.providerThinkingLevel = typeof level === "string" ? level : null;
  }

  /** Another model was chosen, and has not answered yet. */
  forgetReply(): void {
    this.responseModel = null;
    this.providerThinkingLevel = null;
  }

  with(message: AssistantMessage): Totals {
    if (isPlaceholder(message) || !message.usage) return this.native;
    return sumTotals(this.native, chargeFor(message.usage, replyBilling(message), this.#catalog).totals);
  }

  addCacheMiss(provider: string, model: string, cost: number): void {
    const row = this.#rows.get(`${provider}\0${model}`);
    if (row) row.cacheMissExtraUsd += cost;
  }

  /** A row for each model that made a part of a reply; its cost is divided as their prices are, or else their tokens. */
  #addParts(parts: readonly UsagePart[], { cost, equivalentCost = 0 }: Totals): void {
    const prices = parts.map((part) => partCost(part, this.#catalog).total);
    const tokens = parts.map((part) => promptTokens(part) + part.output);
    const weights = [prices, tokens].find((list) => list.some((weight) => weight > 0)) ?? parts.map(() => 1);
    const whole = weights.reduce((sum, weight) => sum + weight, 0);
    for (const [at, part] of parts.entries()) {
      const share = (weights[at] ?? 0) / whole;
      this.#addRow(part, part, cost * share, equivalentCost * share);
    }
  }

  /** Usage that names no model has a row too, so that the rows add up to the totals. */
  #addRow(billing: Billing | undefined, usage: RowUsage, cost: number, equivalentCost = 0): void {
    const { provider = "other", api } = billing ?? {};
    const model = billing?.responseModel ?? billing?.model ?? "tool and summary usage";
    const key = `${provider}\0${model}`;
    const row = this.#rows.get(key) ?? this.#newRow({ provider, model, ...(api ? { api } : {}) });
    this.#rows.set(key, row);
    row.requests++;
    for (const field of ["input", "output", "reasoning", "cacheRead", "cacheWrite"] as const)
      row[field] += usage[field];
    row.costUsd += cost;
    if (equivalentCost) row.equivalentCost = (row.equivalentCost ?? 0) + equivalentCost;
  }

  #newRow(billing: Billing & { provider: string; model: string }): ModelBreakdownRow {
    const { provider, model } = billing;
    const rates = this.#catalog.rates(billing);
    return {
      provider,
      model,
      requests: 0,
      input: 0,
      output: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      costUsd: 0,
      cacheMissExtraUsd: 0,
      rates: rates
        ? { input: rates.input, output: rates.output, cacheRead: rates.cacheRead, cacheWrite: rates.cacheWrite }
        : null,
    };
  }
}
