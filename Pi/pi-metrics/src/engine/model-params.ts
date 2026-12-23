import { getSupportedThinkingLevels, type ModelCost } from "@earendil-works/pi-ai";
import { positive } from "../numbers.ts";
import type { PiModel, PiView } from "../pi-view.ts";
import type { DashboardModelParams, DashboardModelRates } from "../protocol/snapshot.ts";
import { isSubscription } from "../usage/billing.ts";
import { lifetimeMs } from "../usage/cache-health.ts";
import { activeRates, hasPrice, type PriceCatalog } from "../usage/catalog.ts";
import type { SessionUsage } from "./session-usage.ts";

function promptCache({ promptCache: cache }: PiModel): DashboardModelParams["promptCache"] {
  const shortTtlMs = lifetimeMs(cache?.short);
  const longTtlMs = lifetimeMs(cache?.long);
  return shortTtlMs === null && longTtlMs === null ? null : { shortTtlMs, longTtlMs };
}

function inputLimits({ inputLimits: limits }: PiModel): DashboardModelParams["inputLimits"] {
  if (!limits) return null;
  return {
    maxRequestBytes: positive(limits.maxRequestBytes),
    imagesPerMessage: positive(limits.images?.maxPerMessage),
    imagesPerRequest: positive(limits.images?.maxPerRequest),
  };
}

function ratesAt(schedule: ModelCost, prompt: number): DashboardModelRates {
  const { rates, tierAbove } = activeRates(schedule, prompt);
  const { input, output, cacheRead, cacheWrite } = rates;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    cacheWrite1h: input > 0 ? input * 2 : null,
    imageOutput: schedule.imageOutput ?? null,
    activeTierAbove: tierAbove,
    tiers: (schedule.tiers ?? []).map((tier) => ({
      inputTokensAbove: tier.inputTokensAbove,
      input: tier.input,
      output: tier.output,
      cacheRead: tier.cacheRead,
      cacheWrite: tier.cacheWrite,
      active: tier.inputTokensAbove === tierAbove,
    })),
  };
}

/** The model's own prices, or those of the model that answered when a router chose another. */
function scheduleOf(model: PiModel, responseModel: string | null, catalog: PriceCatalog): ModelCost | undefined {
  const { provider, id, api, cost } = model;
  const billing = { provider, model: id, api };
  const routed = responseModel && responseModel !== id ? catalog.rates({ ...billing, responseModel }) : undefined;
  return routed ?? (hasPrice(cost) ? cost : catalog.rates(billing));
}

export function modelParams(
  pi: PiView,
  usage: SessionUsage,
  catalog: PriceCatalog,
  context: { readonly tokens: number | null; readonly contextWindow: number } | null,
): DashboardModelParams {
  const { model, settings, context: ctx } = pi;
  const { responseModel, providerThinkingLevel, costSource } = usage;
  const level = pi.thinkingLevel ?? null;
  const schedule = model && scheduleOf(model, responseModel, catalog);
  const budgets: Readonly<Record<string, number | undefined>> = settings?.thinkingBudgets ?? {};
  return {
    provider: model?.provider ?? null,
    id: model?.id ?? null,
    name: model?.name ?? null,
    responseModel,
    api: model?.api ?? null,
    thinkingLevel: level,
    providerThinkingLevel,
    thinkingBudget: budgets[level ?? ""] ?? null,
    contextWindow: model?.contextWindow ?? context?.contextWindow ?? null,
    maxTokens: model?.maxTokens ?? null,
    reserveTokens: pi.reserveTokens,
    isSubscription: model !== undefined && isSubscription(model, ctx?.modelRegistry),
    costSource,
    rates: schedule ? ratesAt(schedule, context?.tokens ?? 0) : null,
    promptCache: model ? promptCache(model) : null,
    inputModalities: model?.input ? [...model.input] : null,
    thinkingLevels: model ? getSupportedThinkingLevels(model) : null,
    inputLimits: model ? inputLimits(model) : null,
    settings: {
      codemodeMode: settings?.codemode?.mode ?? null,
      cacheWarming: settings?.cacheWarming ?? null,
      autoCompaction: settings?.compaction?.enabled ?? null,
    },
  };
}
