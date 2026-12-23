import type { Usage } from "@earendil-works/pi-ai";
import type { UsagePart } from "../contract/usage-marker.ts";
import { amount, isAmount } from "../numbers.ts";
import type { Billing } from "./billing.ts";
import { priceTokens, type PriceCatalog } from "./catalog.ts";
import { hasUsage, promptTokens, type Totals } from "./totals.ts";

type Cost = Usage["cost"];

/** Who set the price: the provider, Pi's model catalog, or an estimate at API rates. */
export type CostSource = "provider" | "catalog" | "fallback" | "unknown";

interface PricedUsage {
  readonly usage: Usage;
  readonly source: CostSource;
}

export interface Charge {
  readonly totals: Totals;
  readonly cost: Cost;
  readonly source: CostSource;
}

const NO_COST: Readonly<Cost> = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

export function cleanUsage(usage: Usage): Usage {
  const { cost, reasoning, cacheWrite1h, imageOutput } = usage;
  const output = amount(usage.output);
  return {
    input: amount(usage.input),
    output,
    cacheRead: amount(usage.cacheRead),
    cacheWrite: amount(usage.cacheWrite),
    totalTokens: amount(usage.totalTokens),
    cost: {
      input: amount(cost?.input),
      output: amount(cost?.output),
      cacheRead: amount(cost?.cacheRead),
      cacheWrite: amount(cost?.cacheWrite),
      total: amount(cost?.total),
    },
    ...(isAmount(reasoning) ? { reasoning } : {}),
    ...(isAmount(cacheWrite1h) ? { cacheWrite1h } : {}),
    // More image tokens than output would bill text at the rate of images.
    ...(isAmount(imageOutput) && imageOutput <= output ? { imageOutput } : {}),
  };
}

/** A part's own price, spread over input, output and cache as its model's rates would be, or the price at those rates. */
export function partCost(part: UsagePart, catalog: PriceCatalog): Cost {
  const rates = catalog.partRates(part);
  const usage = { ...part, imageOutput: 0, totalTokens: promptTokens(part) + part.output, cost: NO_COST };
  const estimate = rates ? priceTokens(usage, rates) : NO_COST;
  if (!part.costUsd) return estimate;
  if (!estimate.total) return { ...NO_COST, total: part.costUsd };
  const scale = part.costUsd / estimate.total;
  return {
    input: estimate.input * scale,
    output: estimate.output * scale,
    cacheRead: estimate.cacheRead * scale,
    cacheWrite: estimate.cacheWrite * scale,
    total: part.costUsd,
  };
}

function sumCosts(costs: readonly Cost[]): Cost {
  const sum = (key: keyof typeof NO_COST): number => costs.reduce((total, cost) => total + amount(cost[key]), 0);
  return {
    input: sum("input"),
    output: sum("output"),
    cacheRead: sum("cacheRead"),
    cacheWrite: sum("cacheWrite"),
    total: sum("total"),
  };
}

function estimatedCost(usage: Usage, billing: Billing, catalog: PriceCatalog): Cost | undefined {
  if (billing.parts)
    return catalog.estimates(billing) ? sumCosts(billing.parts.map((part) => partCost(part, catalog))) : undefined;
  const rates = catalog.estimate(billing);
  return rates && priceTokens(usage, rates);
}

export function pricedUsage(raw: Usage, billing: Billing | undefined, catalog: PriceCatalog): PricedUsage {
  const usage = cleanUsage(raw);
  // Nothing, when the provider says so, is the price of a free model and not a missing one.
  if (raw.cost?.totalFromProvider === true) return { usage, source: "provider" };
  if (usage.cost.total > 0) return { usage, source: "catalog" };
  const used = promptTokens(usage) + usage.output > 0;
  const cost = billing && used ? estimatedCost(usage, billing, catalog) : undefined;
  return cost?.total ? { usage: { ...usage, cost }, source: "fallback" } : { usage, source: "unknown" };
}

export function chargeFor(raw: Usage, billing: Billing | undefined, catalog: PriceCatalog): Charge {
  const { usage, source } = pricedUsage(raw, billing, catalog);
  const { input, output, cacheRead, cacheWrite, reasoning = 0, imageOutput = 0, cacheWrite1h = 0, cost } = usage;
  const equivalent =
    source === "fallback" || (source === "catalog" && billing !== undefined && catalog.isPlan(billing));
  return {
    totals: {
      input,
      output,
      reasoning,
      imageOutput,
      cacheRead,
      cacheWrite,
      cacheWrite1h: Math.min(cacheWrite, cacheWrite1h),
      totalTokens: input + output + cacheRead + cacheWrite,
      cost: cost.total,
      ...(equivalent ? { equivalentCost: cost.total } : {}),
    },
    cost,
    source,
  };
}

interface TotalsOf {
  readonly provider: string | null;
  readonly model: string | null;
  /** The requests the tokens were added up over: a tier follows the prompt of one of them. */
  readonly turns?: number;
  readonly costFromProvider?: boolean | undefined;
}

export function pricedTotals(
  tokens: Totals,
  { provider, model, turns = 1, costFromProvider }: TotalsOf,
  catalog: PriceCatalog,
): Totals {
  if (costFromProvider || !provider) return tokens;
  if (tokens.cost > 0) return catalog.isPlan({ provider }) ? { ...tokens, equivalentCost: tokens.cost } : tokens;
  const rates = model && hasUsage(tokens) ? catalog.estimate({ provider, model }) : undefined;
  if (!rates) return tokens;
  const cost = priceTokens({ ...tokens, cost: NO_COST }, rates, promptTokens(tokens) / Math.max(1, turns)).total;
  return cost > 0 ? { ...tokens, cost, equivalentCost: cost } : tokens;
}
