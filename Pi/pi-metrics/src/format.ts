import { plainLine } from "./kit/text.ts";

/** Text somebody else chose, on one line and without what a terminal would obey. */
export function clean(text: string): string {
  return plainLine(text).replace(/ +/g, " ").replace(/^ | $/g, "");
}

export function formatTokens(count: number): string {
  if (count < 1000) return `${Math.round(count)}`;
  if (count < 999_500) return `${Number((count / 1000).toFixed(count < 10_000 ? 1 : 0))}k`;
  return `${Number((count / 1_000_000).toFixed(1))}M`;
}

export function formatTime(ms: number | null): string {
  if (ms === null) return "—";
  return Math.round(ms) < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(2)}s`;
}

export function formatRate(rate: number | null): string {
  return rate === null ? "—" : `${rate.toFixed(1)} tok/s`;
}

export function formatHit(percent: number | null): string {
  return percent === null ? "—" : `${percent.toFixed(0)}%`;
}
