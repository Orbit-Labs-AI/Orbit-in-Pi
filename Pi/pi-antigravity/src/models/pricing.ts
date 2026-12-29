import { builtinPrice, storedModel } from "./pi-store.ts";
import { isClaude, isOrchestratorModel, slugify, TIER_SLUG } from "./slug.ts";
import type { ModelPricing, StepCostBreakdown } from "./types.ts";

interface Limits {
  readonly contextWindow: number;
  /** Where AGY's backend compacts by itself. */
  readonly compactionLimit: number;
  readonly maxTokens: number;
}

const GEMINI: Limits = { contextWindow: 1_048_576, compactionLimit: 512_000, maxTokens: 65_536 };
const CLAUDE: Limits = { contextWindow: 1_000_000, compactionLimit: 840_000, maxTokens: 128_000 };

type Prices = readonly { readonly from: number; readonly pricing: ModelPricing }[];

const dollars = (input: number, output: number, cacheRead: number, cacheWrite = 0): ModelPricing => ({
  input,
  output,
  cacheRead,
  cacheWrite,
});

const from = (moment: number, ...prices: Parameters<typeof dollars>): Prices => [
  { from: moment, pricing: dollars(...prices) },
];

/** From this day Google bills cache writes on Gemini 4 models at 1.25x input (https://aistudio.google.com/docs/caching). */
const CACHE_WRITES_FROM = Date.UTC(2027, 0, 12);

const gemini4 = (begins: number, input: number, output: number, cacheRead: number): Prices => [
  ...from(begins, input, output, cacheRead),
  ...from(CACHE_WRITES_FROM, input, output, cacheRead, input * 1.25),
];

const HYDROGEN = gemini4(0, 1.5, 7.5, 0.075);
const CARBON = [...from(0, 2, 10, 0.1), ...gemini4(Date.UTC(2026, 11, 1), 4, 20, 0.2)];

interface PricedModel {
  readonly id: string;
  readonly names: RegExp;
  readonly numbers?: readonly number[];
  readonly limits: Limits;
  readonly prices: Prices;
}

/** The first that fits counts, so a name that holds another one stands before it. */
const PRICED: readonly PricedModel[] = [
  {
    id: "gemini-4-neon",
    names: /orchestrator-neon|gemini-4-neon|\bneon\b|m535/i,
    numbers: [1534, 1535, 1537],
    limits: GEMINI,
    prices: gemini4(0, 3, 15, 0.15),
  },
  {
    id: "gemini-4-argon",
    names: /orchestrator-argon|\bargon\b/i,
    numbers: [1417],
    limits: GEMINI,
    prices: CARBON,
  },
  {
    id: "gemini-4-carbon",
    names: /\bcarbon\b|pro-orchestrator|m667/i,
    numbers: [1427, 1437, 1667],
    limits: GEMINI,
    prices: CARBON,
  },
  { id: "gemini-helium", names: /\bhelium\b/i, numbers: [1558], limits: GEMINI, prices: HYDROGEN },
  {
    id: "gemini-4-hydrogen",
    names: /\bhydrogen\b/i,
    numbers: [1527, 1528, 1530],
    limits: GEMINI,
    prices: HYDROGEN,
  },
  {
    id: "gemini-3.5-flash-lite",
    names: /3\.5[- ]?flash[- ]?lite/i,
    limits: GEMINI,
    prices: from(0, 0.3, 2.5, 0.03),
  },
  { id: "gemini-3.5-flash", names: /3\.5[- ]?flash\b/i, limits: GEMINI, prices: from(0, 1.5, 9, 0.15) },
  {
    id: "gemini-3.8-flash",
    names: /3\.[678][- ]?flash|flash-worker|\bflash\b/i,
    numbers: [1318, 1669],
    limits: GEMINI,
    prices: [...from(0, 0.75, 3.75, 0.075), ...from(Date.UTC(2027, 0, 1), 1.5, 7.5, 0.15)],
  },
  {
    id: "claude-opus-5-5",
    names: /opus[- .]?5[- .]?5/i,
    numbers: [1402],
    limits: CLAUDE,
    prices: from(0, 4, 20, 0.2, 5),
  },
  {
    id: "claude-sonnet-5-5",
    names: /sonnet[- .]?5[- .]?5/i,
    numbers: [1404],
    limits: CLAUDE,
    prices: from(0, 2, 10, 0.1, 2.5),
  },
  { id: "claude-fable-5-2", names: /fable[- .]?5[- .]?2/i, limits: CLAUDE, prices: from(0, 8, 40, 0.2, 10) },
];

/** What a model that nobody here knows is taken to cost. */
const UNKNOWN = dollars(3, 15, 0.15);

interface Named {
  readonly modelLabel?: string;
  readonly modelEnum?: number;
}

/** AGY gives one number to rebranded models, so the slug and the label decide first, and the number last. */
function pricedModel(slug: string, { modelLabel = "", modelEnum = 0 }: Named): PricedModel | undefined {
  const name = `${slug} ${modelLabel}`;
  return PRICED.find(({ names }) => names.test(name)) ?? PRICED.find(({ numbers = [] }) => numbers.includes(modelEnum));
}

/** Models AGY's backend reports under another name than `agy models` and Pi's catalog list them. */
const BACKEND_SLUGS: ReadonlyMap<string, string> = new Map([
  ["gemini-4-helium", "gemini-helium"],
  // The model /teamwork's coordinator and interviewer run on.
  ["gemini-4-hydrogen-tiered", "gemini-4-hydrogen"],
]);

const baseOf = (slug: string): string => slug.replace(TIER_SLUG, "$1");

/** The id Pi's catalog and pi-metrics know a model by, from the name AGY's backend reports, such as `gemini-flash-worker-agy`. */
export function canonicalResponseModelSlug(modelSlug: string, named: Named = {}): string {
  const raw = modelSlug.trim();
  const name = raw.slice(raw.lastIndexOf("/") + 1).trim();
  if (isOrchestratorModel(name)) return name.toLowerCase();
  // An internal name, such as `m535`, or none at all.
  const isInternal = !name || /flash-worker|-worker-agy$|^m\d+$/i.test(name);
  const slug = baseOf(name);
  return (isInternal && pricedModel(name, named)?.id) || BACKEND_SLUGS.get(slug) || slug;
}

interface ModelMetadata extends Limits {
  readonly id?: string;
  readonly pricing: ModelPricing;
}

/** An exact chat price takes precedence over guesses and undated copies, but AGY has its own rate changes and limits. */
export function resolveModelMetadata(
  modelSlug: string,
  { nowMs = Date.now(), storePath, ...named }: Named & { readonly nowMs?: number; readonly storePath?: string } = {},
): ModelMetadata {
  const slug = canonicalResponseModelSlug(modelSlug, named);
  const known = PRICED.find(({ id }) => id === slug);
  const limits = isClaude(slug || named.modelLabel || "") ? CLAUDE : GEMINI;
  if (!known?.prices.some(({ from }) => from > 0)) {
    const exact = builtinPrice(slug);
    if (exact) return { id: slug, ...limits, pricing: exact };
  }
  const listed = !known && !isOrchestratorModel(slug) && slug ? storedModel(slug, storePath) : undefined;
  const priced = known ?? pricedModel(slug, named);
  if (priced && !listed) {
    const { id, limits, prices } = priced;
    return { id, ...limits, pricing: prices.findLast((price) => nowMs >= price.from)?.pricing ?? UNKNOWN };
  }
  return {
    ...(slug ? { id: slugify(slug) } : {}),
    contextWindow: listed?.contextWindow ?? limits.contextWindow,
    compactionLimit: limits.compactionLimit,
    maxTokens: listed?.maxTokens ?? limits.maxTokens,
    pricing: listed?.pricing ?? UNKNOWN,
  };
}

/** AGY's database counts cache writes as input: `inferredCacheWrite` adds only the surcharge, as AGY's own view does. */
export function computeUsageCost(
  modelSlug: string,
  usage: { input: number; output: number; cacheRead?: number; cacheWrite?: number; inferredCacheWrite?: number },
  { pricing = resolveModelMetadata(modelSlug).pricing }: { readonly pricing?: ModelPricing } = {},
): StepCostBreakdown {
  const context = usage.input + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
  let threshold = -1;
  for (const tier of pricing.tiers ?? []) {
    if (context > tier.inputTokensAbove && tier.inputTokensAbove > threshold) {
      pricing = tier;
      threshold = tier.inputTokensAbove;
    }
  }
  const cost = (tokens = 0, price = 0): number => (Math.max(0, tokens) * price) / 1_000_000;
  const [input, output] = [cost(usage.input, pricing.input), cost(usage.output, pricing.output)];
  const cacheRead = cost(usage.cacheRead, pricing.cacheRead);
  const surcharge = Math.max(0, pricing.cacheWrite - pricing.input);
  const cacheWrite = usage.cacheWrite
    ? cost(usage.cacheWrite, pricing.cacheWrite)
    : cost(usage.inferredCacheWrite, surcharge);
  const total = input + output + cacheRead + cacheWrite;
  return { input, output, cacheRead, cacheWrite, total, totalFromProvider: false };
}
