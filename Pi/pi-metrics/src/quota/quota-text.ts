import type { QuotaBucketView, QuotaGroupView, QuotaLedger } from "./quota-ledger.ts";

/** Shorter windows first, since they run out first. */
const WINDOWS = ["5h", "daily", "weekly", "monthly"];

/** With three decimals, so that small changes show. A part never rounds to nothing or to all. */
export function quotaPercent(fraction: number): string {
  const percent = fraction * 100;
  const shown = fraction > 0 && fraction < 1 ? Math.min(Math.max(percent, 0.001), 99.999) : percent;
  return `${shown.toFixed(3)}%`;
}

function rank({ window }: QuotaBucketView): number {
  const at = WINDOWS.indexOf(window ?? "");
  return at < 0 ? WINDOWS.length : at;
}

/** What is left of a group's windows, such as `5h 99.970% · wk 99.990%`. */
export function quotaChip({ buckets }: QuotaGroupView): string {
  return buckets
    .toSorted((a, b) => rank(a) - rank(b))
    .flatMap(({ id, window, remainingFraction }) =>
      remainingFraction === null
        ? []
        : `${window === "weekly" ? "wk" : (window ?? id)} ${quotaPercent(remainingFraction)}`,
    )
    .join(" · ");
}

function bucketLine(group: string, bucket: QuotaBucketView): string {
  const { id, window, remainingFraction, resetAt, decrease, refilled } = bucket;
  const left = remainingFraction === null ? "unknown" : `${quotaPercent(remainingFraction)} left`;
  const change =
    decrease === null
      ? "no comparison yet"
      : `account decrease between observations ${quotaPercent(decrease)}${refilled ? " (refilled in between)" : ""}`;
  return `  ${group} · ${window ?? id}: ${left}${resetAt ? `, resets ${resetAt}` : ""} · ${change}`;
}

export function quotaDetails(ledger: QuotaLedger): string[] {
  const { views } = ledger;
  if (!views.length) return ["Quota · no account reported its quota in this session."];
  return [
    "Quota · as each provider's server reports it (Antigravity: agy usage), account-wide, not session usage",
    ...views.flatMap(({ provider, observedAt, groups }) => [
      `${provider} · reported ${observedAt}`,
      ...groups.flatMap(({ name, buckets }) => buckets.map((bucket) => bucketLine(name, bucket))),
    ]),
  ];
}
