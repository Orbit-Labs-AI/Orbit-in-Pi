import { readReceipt, type TranslatorReceipt } from "../contract/translator-receipt.ts";
import { isCount, isMeasure } from "../numbers.ts";
import type { TranslatorBucketSummary } from "../protocol/snapshot.ts";

/** What the Translator's attempts used, as far as their providers reported it. */
type ReportedUsage = Pick<TranslatorBucketSummary, "attempts" | "reported" | "unreported" | "totals">;

export interface TranslatorGroup
  extends ReportedUsage, Pick<TranslatorReceipt, "provider" | "model" | "direction" | "status"> {}

function reportedUsage(receipts: readonly TranslatorReceipt[]): ReportedUsage {
  const usages = receipts.flatMap(({ usage }) => usage ?? []);
  const sum = (amount: (usage: (typeof usages)[number]) => number): number =>
    usages.reduce((total, usage) => total + amount(usage), 0);
  const totals = {
    input: sum((usage) => usage.input),
    output: sum((usage) => usage.output),
    cacheRead: sum((usage) => usage.cacheRead),
    cacheWrite: sum((usage) => usage.cacheWrite),
    cost: sum((usage) => usage.cost.total),
  };
  const { cost, ...counts } = totals;
  const exact = Object.values(counts).every(isCount) && isMeasure(cost);
  return {
    attempts: receipts.length,
    reported: usages.length,
    unreported: receipts.length - usages.length,
    totals: usages.length && exact ? totals : null,
  };
}

/**
 * The receipts of the Translator in the whole session. A copy of one counts once; two different ones for the same
 * request count for nothing, since nobody can tell which is right.
 */
export class TranslatorLedger {
  version = 0;
  readonly #receipts = new Map<string, { readonly receipt: TranslatorReceipt; readonly versions: Set<string> }>();
  #invalid = 0;
  #duplicates = 0;
  #summary: TranslatorBucketSummary | undefined;

  read(data: unknown): void {
    this.version++;
    this.#summary = undefined;
    const receipt = readReceipt(data);
    if (!receipt) {
      this.#invalid++;
      return;
    }
    const print = JSON.stringify(receipt);
    const known = this.#receipts.get(receipt.requestId);
    if (!known) this.#receipts.set(receipt.requestId, { receipt, versions: new Set([print]) });
    else if (known.versions.has(print)) this.#duplicates++;
    else known.versions.add(print);
  }

  get summary(): TranslatorBucketSummary {
    this.#summary ??= {
      ...reportedUsage(this.#counted),
      invalid: this.#invalid,
      duplicates: this.#duplicates,
      conflicts: this.#receipts.size - this.#counted.length,
    };
    return this.#summary;
  }

  get groups(): TranslatorGroup[] {
    const groups = Map.groupBy(this.#counted, ({ provider, model, direction, status }) =>
      [provider, model, direction, status].join("\0"),
    );
    return [...groups.values()].flatMap((receipts) => {
      const [first] = receipts;
      if (!first) return [];
      const { provider, model, direction, status } = first;
      return { provider, model, direction, status, ...reportedUsage(receipts) };
    });
  }

  get #counted(): TranslatorReceipt[] {
    return [...this.#receipts.values()].filter(({ versions }) => versions.size === 1).map(({ receipt }) => receipt);
  }
}
