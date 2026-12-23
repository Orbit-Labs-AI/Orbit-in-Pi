import { statSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { HOST_JSON_BYTES, readJsonRecord } from "../kit/json.ts";
import { asNonNegInt, asString, finiteNumber, plainObject } from "../values.ts";
import { slugify } from "./slug.ts";
import type { ModelPricing } from "./types.ts";

interface KnownModel {
  readonly pricing: ModelPricing;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
}

const MAX_DEPTH = 5;
let cached: { file: string; mtimeMs: number; models: ReadonlyMap<string, KnownModel> } | undefined;

/** A model entry with a price; Pi's list has some without. */
function knownModel(raw: Record<string, unknown>): KnownModel | undefined {
  const cost = plainObject(raw.cost);
  const [input, output] = [finiteNumber(cost?.input), finiteNumber(cost?.output)];
  if (input === undefined || output === undefined || !(input > 0 || output > 0)) return undefined;
  const [contextWindow, maxTokens] = [asNonNegInt(raw.contextWindow), asNonNegInt(raw.maxTokens)];
  return {
    pricing: {
      input,
      output,
      cacheRead: finiteNumber(cost?.cacheRead) ?? 0,
      cacheWrite: finiteNumber(cost?.cacheWrite) ?? 0,
    },
    ...(contextWindow ? { contextWindow } : {}),
    ...(maxTokens ? { maxTokens } : {}),
  };
}

function collect(node: unknown, depth: number, models: Map<string, KnownModel>): void {
  if (depth > MAX_DEPTH || typeof node !== "object" || node === null) return;
  const record = plainObject(node);
  const id = asString(record?.id);
  const model = record && id ? knownModel(record) : undefined;
  if (id && model && !models.has(slugify(id))) models.set(slugify(id), model);
  for (const child of Object.values(node)) collect(child, depth + 1, models);
}

/** The priced models of Pi's own models-store.json, for models this package has no price for. */
export function piStoreModels(
  file: string = join(getAgentDir(), "models-store.json"),
): ReadonlyMap<string, KnownModel> {
  const mtimeMs = statSync(file, { throwIfNoEntry: false })?.mtimeMs;
  if (mtimeMs === undefined) return new Map();
  if (cached?.file !== file || cached.mtimeMs !== mtimeMs) {
    const models = new Map<string, KnownModel>();
    collect(readJsonRecord(file, HOST_JSON_BYTES), 0, models);
    cached = { file, mtimeMs, models };
  }
  return cached.models;
}
