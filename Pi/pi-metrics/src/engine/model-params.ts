import type { ModelCost } from "@earendil-works/pi-ai";
import { positive } from "../numbers.ts";
import type { PiModel, PiView } from "../pi-view.ts";
import type { DashboardModelParams, DashboardModelRates } from "../protocol/snapshot.ts";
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
): Omit<DashboardModelParams, "billing"> {
  const { model, settings, context: ctx } = pi;
  const { responseModel, providerThinkingLevel, costSource } = usage;
  const selected = model && (ctx?.modelRegistry.find(model.provider, model.id) ?? model);
  const schedule = selected && scheduleOf(selected, responseModel, catalog);
  return {
    provider: model?.provider ?? null,
    id: model?.id ?? null,
    responseModel,
    thinkingLevel: pi.thinkingLevel ?? null,
    providerThinkingLevel,
    contextWindow: model?.contextWindow ?? context?.contextWindow ?? null,
    maxTokens: model?.maxTokens ?? null,
    reserveTokens: pi.reserveTokens,
    costSource,
    rates: schedule ? ratesAt(schedule, context?.tokens ?? 0) : null,
    promptCache: model ? promptCache(model) : null,
    inputModalities: model?.input ? [...model.input] : null,
    inputLimits: model ? inputLimits(model) : null,
    settings: {
      codemodeMode: settings?.codemode?.mode ?? null,
      cacheWarming: settings?.cacheWarming ?? null,
      autoCompaction: settings?.compaction?.enabled ?? null,
    },
  };
}
