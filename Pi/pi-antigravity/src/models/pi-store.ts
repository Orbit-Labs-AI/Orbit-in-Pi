import { join } from "node:path";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { HOST_JSON_BYTES, readJsonRecord } from "../kit/json.ts";
import { fileStamp } from "../state/files.ts";
import { asNonNegInt, asString, finiteNumber, plainObject } from "../values.ts";
import { slugify } from "./slug.ts";
import type { ModelPricing } from "./types.ts";

interface KnownModel {
  readonly pricing: ModelPricing;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
}

const PROVIDERS = ["google", "anthropic"] as const;
const builtin = new Map(
  PROVIDERS.flatMap((provider) => getBuiltinModels(provider).map((model) => [slugify(model.id), model] as const)),
);
let cached: { file: string; stamp: string; models: ReadonlyMap<string, KnownModel> } | undefined;

/** Only Pi's Google and Anthropic chat catalogs price AGY turns. They do not add models to AGY. */
export function builtinPrice(id: string): ModelPricing | undefined {
  return builtin.get(slugify(id))?.cost;
}

function rates(raw: unknown): ModelPricing | undefined {
  const cost = plainObject(raw);
  const [input, output] = [finiteNumber(cost?.input), finiteNumber(cost?.output)];
  const [cacheRead, cacheWrite] = [finiteNumber(cost?.cacheRead) ?? 0, finiteNumber(cost?.cacheWrite) ?? 0];
  if (input === undefined || output === undefined || Math.min(input, output, cacheRead, cacheWrite) < 0)
    return undefined;
  return { input, output, cacheRead, cacheWrite };
}

/** A model entry with a price; Pi's list has some without. */
function knownModel(raw: Record<string, unknown>): KnownModel | undefined {
  const base = rates(raw.cost);
  if (!base || !(base.input || base.output)) return undefined;
  const listed = plainObject(raw.cost)?.tiers;
  const tiers = (Array.isArray(listed) ? listed : []).flatMap((item: unknown) => {
    const inputTokensAbove = asNonNegInt(plainObject(item)?.inputTokensAbove);
    const tier = rates(item);
    return tier && inputTokensAbove !== undefined ? [{ ...tier, inputTokensAbove }] : [];
  });
  const [contextWindow, maxTokens] = [asNonNegInt(raw.contextWindow), asNonNegInt(raw.maxTokens)];
  return {
    pricing: tiers.length ? { ...base, tiers } : base,
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxTokens ? { maxTokens } : {}),
  };
}

/** Pi saves one entry per provider, including non-chat models and models with the same ID on other services. */
function readModels(file: string): ReadonlyMap<string, KnownModel> {
  const store = readJsonRecord(file, HOST_JSON_BYTES);
  const models = new Map<string, KnownModel>();
  for (const provider of PROVIDERS) {
    const entries = plainObject(store[provider])?.models;
    if (!Array.isArray(entries)) continue;
    for (const raw of entries) {
      const record = plainObject(raw);
      const id = asString(record?.id);
      if (!record || !id || (record.type !== undefined && record.type !== "chat")) continue;
      if (!id.startsWith(provider === "anthropic" ? "claude-" : "gemini-")) continue;
      const model = knownModel(record);
      if (model) models.set(slugify(id), model);
    }
  }
  return models;
}

export function storedModel(
  id: string,
  file: string = join(getAgentDir(), "models-store.json"),
): KnownModel | undefined {
  const stamp = fileStamp(file);
  if (!stamp) {
    cached = undefined;
    return undefined;
  }
  if (cached?.file !== file || cached.stamp !== stamp) cached = { file, stamp, models: readModels(file) };
  return cached.models.get(slugify(id));
}
