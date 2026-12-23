import type { QuotaBucket, QuotaGroup, QuotaReport } from "../contract/quota-report.ts";

interface TrackedBucket {
  last: QuotaBucket;
  /** The decreases between readings, added up; null until there are two to compare. */
  decrease: number | null;
  refilled: boolean;
}

export interface QuotaBucketView extends QuotaBucket, Pick<TrackedBucket, "decrease" | "refilled"> {}

export interface QuotaGroupView {
  readonly name: string;
  readonly models?: readonly string[];
  readonly buckets: readonly QuotaBucketView[];
}

interface QuotaView {
  readonly provider: string;
  readonly observedAt: string;
  readonly groups: readonly QuotaGroupView[];
}

/** The latest quota of each account as its server reported it, and how much each window lost since the first report. */
export class QuotaLedger {
  readonly #latest = new Map<string, QuotaReport>();
  readonly #buckets = new Map<string, TrackedBucket>();

  /** False for a report that says nothing new, or is older than the one known. */
  observe(report: QuotaReport): boolean {
    const { provider, observedAt, groups } = report;
    const known = this.#latest.get(provider);
    if (known && Date.parse(observedAt) < Date.parse(known.observedAt)) return false;
    this.#latest.set(provider, report);
    if (known && JSON.stringify(known.groups) === JSON.stringify(groups)) return false;
    for (const group of groups)
      for (const bucket of group.buckets) this.#track([provider, group.name, bucket.id].join("\0"), bucket);
    return true;
  }

  get views(): QuotaView[] {
    return [...this.#latest.values()].map(({ provider, observedAt, groups }) => ({
      provider,
      observedAt,
      groups: groups.map((group) => this.#view(provider, group)),
    }));
  }

  /** The limits a model of an account falls under, when its server names them. */
  groupFor(provider = "", model = ""): QuotaGroupView | undefined {
    const group = this.#latest.get(provider)?.groups.find(({ models }) => models?.includes(model));
    return group && this.#view(provider, group);
  }

  #view(provider: string, group: QuotaGroup): QuotaGroupView {
    const buckets = group.buckets.map((bucket) => {
      const { decrease = null, refilled = false } =
        this.#buckets.get([provider, group.name, bucket.id].join("\0")) ?? {};
      return { ...bucket, decrease, refilled };
    });
    return { ...group, buckets };
  }

  #track(key: string, next: QuotaBucket): void {
    const known = this.#buckets.get(key);
    if (!known) {
      this.#buckets.set(key, { last: next, decrease: null, refilled: false });
      return;
    }
    const before = known.last.remainingFraction;
    const after = next.remainingFraction;
    if (before !== null && after !== null) {
      known.decrease = (known.decrease ?? 0) + Math.max(0, before - after);
      known.refilled ||= after > before;
    }
    // A report without a figure does not hide the last one that had it.
    if (after !== null || before === null) known.last = next;
  }
}
