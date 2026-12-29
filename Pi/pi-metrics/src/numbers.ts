import { isAmount } from "./kit/shape.ts";

export { isAmount, isCount, isMeasure } from "./kit/shape.ts";

/** What a provider, a file or another package gave as an amount; 0 when it is none. */
export function amount(value: unknown): number {
  return isAmount(value) ? value : 0;
}

export function positive(value: unknown): number | null {
  return isAmount(value) && value > 0 ? value : null;
}

export function average(sum: number, count: number): number | null {
  return count > 0 ? sum / count : null;
}

export function perSecond(tokens: number, ms: number): number | null {
  if (!isAmount(ms) || ms === 0) return null;
  const rate = tokens / (ms / 1000);
  return isAmount(rate) ? rate : null;
}
