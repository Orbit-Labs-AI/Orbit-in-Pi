import type { ModelCost, ModelCostRates, Usage } from "@earendil-works/pi-ai";
import type { UsagePart } from "../contract/usage-marker.ts";
import { amount, isAmount } from "../numbers.ts";
import {
  isAntigravity,
  isGoogleSubscription,
  isPlanPrice,
  isPlanProvider,
  isSubscription,
  normalized,
  type Billing,
  type Registry,
} from "./billing.ts";
import { promptTokens } from "./totals.ts";

type FallbackModel = string | { readonly provider: string; readonly model: string; readonly cost?: ModelCost };

interface CatalogModel {
  readonly provider: string;
  readonly id: string;
  readonly cost?: ModelCost;
  readonly compat?: unknown;
}

/** Whose price counts when several providers offer a model: its maker's first, then that maker's account channels. */
const MAKERS = [
  "google",
  "anthropic",
  "openai",
  "google-vertex",
  "google-gemini-cli",
  "deepseek",
  "kimi-coding",
  "minimax-cn",
  "minimax",
  "xai",
  "mistral",
  "groq",
  "openrouter",
];

/** Names Antigravity gives the models behind its agents. */
const AGENT_MODELS: ReadonlyMap<string, string> = new Map([
  ["gemini-pro-orchestrator-neon", "gemini-4-neon"],
  ["gemini-pro-orchestrator", "gemini-4-carbon"],
  ["gemini-pro-orchestrator-carbon", "gemini-4-carbon"],
  ["gemini-pro-orchestrator-argon", "gemini-4-argon"],
  ["gemini-pro-orchestrator-hydrogen", "gemini-4-hydrogen"],
  ["gemini-flash-worker-agy", "gemini-3.8-flash"],
]);

const EFFORT = /-(?:low|medium|high|xhigh|max)$/;
const slug = (id: string): string =>
  normalized(id)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
const keyOf = (provider: string, id: string): string => `${provider}\0${normalized(id)}`;

/** The ids a model may be listed under: as given, without a "vendor/" before or an effort behind, or as the model an agent runs on. */
function modelNames(model: string): string[] {
  const raw = normalized(model);
  const bases = new Set([raw, raw.slice(raw.indexOf("/") + 1)]);
  const names = [...bases].flatMap((base) => {
    const plain = base.replace(EFFORT, "");
    const agent = first([base, plain, slug(base), slug(plain)], (name) => AGENT_MODELS.get(name));
    return [base, plain, agent ?? ""];
  });
  return [...new Set(names.filter(Boolean))];
}

function billedIds({ model, responseModel }: Billing): string[] {
  return [...new Set([responseModel?.trim() ?? "", model?.trim() ?? ""].filter(Boolean))];
}

function rankOf(provider: string): number {
  const maker = MAKERS.indexOf(provider);
  if (maker >= 0) return maker;
  const channelOf = MAKERS.findIndex((name) => provider.startsWith(`${name}-`));
  return MAKERS.length + (channelOf < 0 ? MAKERS.length : channelOf);
}

/** The makers a channel such as `anthropic-sub-1` belongs to; Pi Models names Kimi's by the company. */
function makersOf(provider: string): string[] {
  const company = /^([a-z0-9]+(?:-[a-z0-9]+)*?)-(?:sub|api)-\d+$/.exec(provider)?.[1];
  const makers = MAKERS.filter((maker) => provider.startsWith(`${maker}-`));
  return company === "kimi" ? ["kimi-coding", ...makers] : makers;
}

class BestPrices {
  readonly #byName = new Map<string, { rank: number; cost: ModelCost }>();

  offer(name: string, rank: number, cost: ModelCost): void {
    const best = this.#byName.get(name);
    if (name && (!best || rank < best.rank)) this.#byName.set(name, { rank, cost });
  }

  get(name: string): ModelCost | undefined {
    return this.#byName.get(name)?.cost;
  }
}

class CatalogIndex {
  readonly #exact = new Map<string, ModelCost>();
  readonly #byId = new BestPrices();
  readonly #bySlug = new BestPrices();
  readonly #fallbacks = new Map<string, readonly FallbackModel[]>();

  constructor(models: readonly CatalogModel[]) {
    for (const model of models) this.#add(model);
  }

  #add({ provider, id, cost, compat }: CatalogModel): void {
    const [owner, name] = [normalized(provider), normalized(id)];
    if (!owner || !name) return;
    const key = keyOf(owner, name);
    const fallbacks = (compat as { allowedFallbackModels?: readonly FallbackModel[] } | undefined)
      ?.allowedFallbackModels;
    if (fallbacks?.length && !this.#fallbacks.has(key)) this.#fallbacks.set(key, fallbacks);
    if (!hasPrice(cost)) return;
    if (!this.#exact.has(key)) this.#exact.set(key, cost);
    const rank = rankOf(owner);
    this.#byId.offer(name, rank, cost);
    this.#bySlug.offer(slug(name), rank, cost);
  }

  /**
   * The rates for a reply. A model a router chose is priced as that model: by its provider, by the fallbacks the
   * requested model allows, by any provider when `anywhere` is set, and only then as the requested one.
   */
  rates(billing: Billing, anywhere: boolean): ModelCost | undefined {
    const provider = normalized(billing.provider);
    const requested = billing.model?.trim() ?? "";
    const ids = billedIds(billing);
    const routed = ids.length > 1 ? ids[0] : undefined;
    const named = (list: readonly string[]): ModelCost | undefined => (anywhere ? this.#anyProvider(list) : undefined);
    if (!provider) return named(ids);
    if (routed === undefined) return this.#own(provider, ids) ?? this.#fallback(provider, requested) ?? named(ids);
    return (
      this.#own(provider, [routed]) ??
      this.#fallback(provider, requested, routed) ??
      named([routed]) ??
      this.#own(provider, [requested])
    );
  }

  makerRates(billing: Billing): ModelCost | undefined {
    for (const provider of makersOf(normalized(billing.provider))) {
      const rates = this.rates({ ...billing, provider }, false);
      if (rates) return rates;
    }
    return undefined;
  }

  #own(provider: string, ids: readonly string[]): ModelCost | undefined {
    return first(ids, (id) => this.#exact.get(keyOf(provider, id)));
  }

  #fallback(provider: string, requested: string, routed?: string): ModelCost | undefined {
    return first(this.#fallbacks.get(keyOf(provider, requested)) ?? [], (fallback) => {
      const listed = typeof fallback === "string" ? { provider, model: fallback, cost: undefined } : fallback;
      const id = normalized(listed.model);
      if (!id || (routed && normalized(routed) !== id)) return undefined;
      if (hasPrice(listed.cost)) return listed.cost;
      const owner = normalized(listed.provider) || provider;
      return this.#exact.get(keyOf(owner, id)) ?? this.#byId.get(id) ?? this.#bySlug.get(slug(id));
    });
  }

  #anyProvider(ids: readonly string[]): ModelCost | undefined {
    const names = ids.flatMap(modelNames);
    return first(names, (name) =>
      first(
        ["", "-preview", "-latest"],
        (suffix) => this.#byId.get(name + suffix) ?? this.#bySlug.get(slug(name) + suffix),
      ),
    );
  }
}

function first<T, R>(items: Iterable<T>, find: (item: T) => R | undefined): R | undefined {
  for (const item of items) {
    const found = find(item);
    if (found !== undefined) return found;
  }
  return undefined;
}

const MILLION = 1_000_000;

export function activeRates(schedule: ModelCost, prompt: number): { rates: ModelCostRates; tierAbove: number | null } {
  let rates: ModelCostRates = schedule;
  let tierAbove: number | null = null;
  for (const tier of schedule.tiers ?? []) {
    if (!isAmount(tier.inputTokensAbove) || prompt <= tier.inputTokensAbove) continue;
    if (tierAbove !== null && tier.inputTokensAbove <= tierAbove) continue;
    rates = tier;
    tierAbove = tier.inputTokensAbove;
  }
  return { rates, tierAbove };
}

const charges = (rates: ModelCostRates | undefined): boolean =>
  rates !== undefined &&
  [rates.input, rates.output, rates.cacheRead, rates.cacheWrite].some((rate) => amount(rate) > 0);

/** Whether a schedule has any price; image models charge for nothing but image output. */
export function hasPrice(schedule: ModelCost | undefined): schedule is ModelCost {
  if (!schedule) return false;
  return charges(schedule) || amount(schedule.imageOutput) > 0 || (schedule.tiers?.some(charges) ?? false);
}

/**
 * What tokens cost, as Pi's own calculateCost reckons it. A tier follows the prompt of one request, so usage summed over
 * several gives the prompt of one of them as `tierPrompt`.
 */
export function priceTokens(usage: Usage, schedule: ModelCost, tierPrompt?: number): Usage["cost"] {
  const input = amount(usage.input);
  const output = amount(usage.output);
  const cacheRead = amount(usage.cacheRead);
  const cacheWrite = amount(usage.cacheWrite);
  const { rates } = activeRates(schedule, tierPrompt ?? promptTokens({ input, cacheRead, cacheWrite }));
  const longWrite = Math.min(cacheWrite, amount(usage.cacheWrite1h));
  const imageRate = isAmount(schedule.imageOutput) ? schedule.imageOutput : undefined;
  const images =
    imageRate === undefined ? 0 : Math.min(output, isAmount(usage.imageOutput) ? usage.imageOutput : output);
  const cost = {
    input: (amount(rates.input) / MILLION) * input,
    output: (amount(rates.output) * (output - images) + (imageRate ?? 0) * images) / MILLION,
    cacheRead: (amount(rates.cacheRead) / MILLION) * cacheRead,
    // A write kept for an hour costs twice the input rate.
    cacheWrite: (amount(rates.cacheWrite) * (cacheWrite - longWrite) + amount(rates.input) * 2 * longWrite) / MILLION,
  };
  return { ...cost, total: cost.input + cost.output + cost.cacheRead + cost.cacheWrite };
}

const MISS_TTL_MS = 1_000;
const MAX_REMEMBERED = 512;

/**
 * Rates already looked up. A miss is remembered for a second only: a model can be registered later, but looking for an
 * unpriced one, such as a local model, reads Pi's whole registry, which took most of the time of recording a reply.
 */
class RateMemo {
  readonly #rates = new Map<string, ModelCost>();
  readonly #misses = new Set<string>();
  #missesUntil = 0;

  get({ provider, model, api, responseModel }: Billing, find: () => ModelCost | undefined): ModelCost | undefined {
    const key = [provider, model, api, responseModel].join("\0");
    const known = this.#rates.get(key);
    if (known) return known;
    const now = performance.now();
    if (now >= this.#missesUntil) {
      this.#misses.clear();
      this.#missesUntil = now + MISS_TTL_MS;
    }
    if (this.#misses.has(key)) return undefined;
    const found = find();
    if (!found) this.#misses.add(key);
    else if (this.#rates.size < MAX_REMEMBERED) this.#rates.set(key, found);
    return found;
  }
}

function modelsIn(registry: Registry): CatalogModel[] {
  return [...registry.getAll(), ...registry.getModelsOfType("classifier"), ...registry.getModelsOfType("image")];
}

/**
 * The prices in Pi's model registry. One index over all models is built when an exact entry is missing, and again when
 * models were added or removed since.
 */
export class PriceCatalog {
  static readonly #known = new WeakMap<Registry, PriceCatalog>();
  readonly #registry: Registry;
  readonly #estimates = new RateMemo();
  readonly #rates = new RateMemo();
  #index: CatalogIndex | undefined;
  #indexed = 0;

  private constructor(registry: Registry) {
    this.#registry = registry;
  }

  static of(registry: Registry): PriceCatalog {
    const known = PriceCatalog.#known.get(registry) ?? new PriceCatalog(registry);
    PriceCatalog.#known.set(registry, known);
    return known;
  }

  /**
   * Whether usage without a price is worth estimating at API rates: Antigravity's and that of a plan. A free local
   * model stays free.
   */
  estimates({ provider, api }: Billing): boolean {
    if (isAntigravity(provider, api) || isSubscription({ provider, api })) return true;
    return Boolean(provider?.trim()) && isPlanProvider(provider ?? "", this.#registry);
  }

  estimate(billing: Billing): ModelCost | undefined {
    if (!this.estimates(billing)) return undefined;
    return this.#estimates.get(billing, () =>
      this.#fresh(() => this.#upstream(billing) ?? this.#all().rates(billing, true)),
    );
  }

  /** The rates of a model, for showing them and for what the prompt cache saved; never a reason to bill a free one. */
  rates(billing: Billing): ModelCost | undefined {
    return this.#rates.get(billing, () =>
      this.estimates(billing) ? this.estimate(billing) : this.#fresh(() => this.#direct(billing)),
    );
  }

  /** The rates for a part of a reply, whose provider is the one that made it and need not be a plan's. */
  partRates({ provider, model }: UsagePart): ModelCost | undefined {
    return this.#direct({ provider, model }) ?? this.estimate({ provider, model });
  }

  isPlan(billing: Billing): boolean {
    return isPlanPrice(billing, this.#registry);
  }

  #all(): CatalogIndex {
    if (!this.#index) {
      const models = modelsIn(this.#registry);
      this.#indexed = models.length;
      this.#index = new CatalogIndex(models);
    }
    return this.#index;
  }

  #fresh(find: () => ModelCost | undefined): ModelCost | undefined {
    const found = find();
    if (found || !this.#index || modelsIn(this.#registry).length === this.#indexed) return found;
    this.#index = undefined;
    return find();
  }

  #listed(provider: string, id: string): ModelCost | undefined {
    const cost = this.#registry.find(provider, id)?.cost;
    return hasPrice(cost) ? cost : undefined;
  }

  #upstream(billing: Billing): ModelCost | undefined {
    const provider = normalized(billing.provider);
    const ids = billedIds(billing);
    const [routed = ""] = ids;
    if (ids.length > 1) return this.#listed(provider, routed);
    const makers = isGoogleSubscription(billing.provider, billing.api)
      ? ["google", "google-vertex"]
      : ["google", "anthropic", "openai"];
    return (
      (provider ? first(ids, (id) => this.#listed(provider, id)) : undefined) ??
      first(ids.flatMap(modelNames), (name) => first(makers, (maker) => this.#listed(maker, name)))
    );
  }

  #direct(billing: Billing): ModelCost | undefined {
    const provider = billing.provider?.trim();
    const answered = billing.responseModel?.trim() || billing.model?.trim();
    return (
      (provider && answered ? this.#listed(provider, answered) : undefined) ??
      this.#all().rates(billing, false) ??
      this.#all().makerRates(billing)
    );
  }
}
