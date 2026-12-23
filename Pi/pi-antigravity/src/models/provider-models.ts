import type { ThinkingLevelMap } from "@earendil-works/pi-ai";
import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { EFFORTS, type AgyEffort } from "../agy/types.ts";
import { PROVIDER_API } from "../identity.ts";
import type { ModelCatalogEntry } from "./types.ts";

/** Exactly the levels AGY has, as Pi's own Google catalogs list them; an invented `max` would show a wrong level in Pi. */
function thinkingLevelMapFor(efforts: readonly AgyEffort[]): ThinkingLevelMap {
  const levels = ["off", "minimal", ...EFFORTS];
  return Object.fromEntries(levels.map((level) => [level, efforts.some((effort) => effort === level) ? level : null]));
}

/** Orchestrators sort below the other models of an account, and accounts one after another. */
export function toProviderModels(
  entries: readonly ModelCatalogEntry[],
  account: { readonly name?: string | undefined; readonly rank: number },
): ProviderModelConfig[] {
  return entries.map(({ efforts, isOrchestrator, ...model }) => {
    const label = [isOrchestrator ? "orchestrator" : undefined, account.name].filter(Boolean).join(" · ");
    const rank = account.rank + Number(isOrchestrator);
    return {
      id: model.id,
      name: model.displayName,
      api: PROVIDER_API,
      reasoning: Boolean(efforts),
      ...(efforts ? { thinkingLevelMap: thinkingLevelMapFor(efforts) } : {}),
      input: ["text", "image"],
      inputLimits: model.inputLimits,
      cost: { ...model.pricing },
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
      ...(label ? { label } : {}),
      ...(rank ? { rank } : {}),
    };
  });
}
