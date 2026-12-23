import { isRecord } from "../kit/json.ts";
import { isAmount, isCount } from "../numbers.ts";
import { matching, orNull, Shape } from "./shape.ts";

/** What a producer puts on an assistant message as `orbitUsage`. */
export const USAGE_MARKER = "orbit.pi-metrics.usage.v1";
const MAX_PARTS = 64;

/** One model's share of a reply that several models made, as its producer reports it. */
export interface UsagePart {
  provider: string;
  model: string;
  role: string | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  costUsd: number | null;
}

const PART = new Shape<UsagePart>({
  required: {
    provider: matching(/^[\w.:/@+-]{1,128}$/),
    model: matching(/^[\w.:/@+-]{1,128}$/),
    role: orNull(matching(/^[\w.:/@+-]{1,64}$/)),
    input: isCount,
    output: isCount,
    cacheRead: isCount,
    cacheWrite: isCount,
    reasoning: isCount,
    costUsd: orNull(isAmount),
  },
});

const TOKENS = ["input", "output", "cacheRead", "cacheWrite"] as const;

export interface MarkedMessage {
  readonly orbitUsage?: unknown;
  readonly usage?: Partial<Record<(typeof TOKENS)[number], number>>;
}

function markerOf(message: MarkedMessage): Record<string, unknown> | undefined {
  const marker = message.orbitUsage;
  return isRecord(marker) && marker.contract === USAGE_MARKER ? marker : undefined;
}

export function declaredUsage(message: MarkedMessage): "exact" | "synthetic" | undefined {
  const kind = markerOf(message)?.kind;
  return kind === "exact" || kind === "synthetic" ? kind : undefined;
}

function usagePart(raw: unknown): UsagePart | undefined {
  if (!isRecord(raw)) return undefined;
  const filled = { ...raw, role: raw.role ?? null, reasoning: raw.reasoning ?? 0, costUsd: raw.costUsd ?? null };
  if (!PART.accepts(filled)) return undefined;
  const part = PART.pick(filled as unknown as UsagePart);
  return part.reasoning <= part.output ? part : undefined;
}

/** The parts of an exact reply; undefined unless all of them are valid and add up to its usage. */
export function declaredParts(message: MarkedMessage): UsagePart[] | undefined {
  const raw = declaredUsage(message) === "exact" ? markerOf(message)?.parts : undefined;
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_PARTS) return undefined;
  const parts = raw.flatMap((part) => usagePart(part) ?? []);
  const complete = parts.length === raw.length;
  const { usage = {} } = message;
  const sum = (key: (typeof TOKENS)[number]): number => parts.reduce((total, part) => total + part[key], 0);
  return complete && TOKENS.every((key) => sum(key) === (usage[key] ?? 0)) ? parts : undefined;
}
