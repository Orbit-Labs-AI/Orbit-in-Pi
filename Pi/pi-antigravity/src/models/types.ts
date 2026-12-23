import type { Api, Model } from "@earendil-works/pi-ai";
import type { AgyEffort } from "../agy/types.ts";

/** Dollars for a million tokens at API prices. */
export interface ModelPricing {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

export interface ModelCatalogEntry {
  readonly id: string;
  /** Its id in AGY, without an effort. */
  readonly slug: string;
  readonly displayName: string;
  /** The efforts Pi's thinking level chooses from; a model without them has a fixed one. */
  readonly efforts?: readonly AgyEffort[];
  readonly contextWindow: number;
  readonly maxTokens: number;
  readonly pricing: ModelPricing;
  readonly isOrchestrator: boolean;
  readonly inputLimits: NonNullable<Model<Api>["inputLimits"]>;
}

export interface StepCostBreakdown {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  totalFromProvider: false;
}
