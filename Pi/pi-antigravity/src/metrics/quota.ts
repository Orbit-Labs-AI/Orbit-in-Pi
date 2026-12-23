import { parseAgyUsageJson, type AgyQuotaGroup, type AgyQuotaReport } from "../agy/quota.ts";
import { IDENTITY } from "../identity.ts";
import type { ModelCatalogEntry } from "../models/types.ts";
import { Timer } from "../system/timer.ts";
import { entryFor } from "../values.ts";
import type { QuotaObservation } from "./contract.ts";

type ListedModel = Pick<ModelCatalogEntry, "id" | "displayName">;

/** AGY's server books a turn's tokens shortly after it ended. */
const SETTLE_MS = 4_000;
const INTERVAL_MS = 60_000;

// What pi-metrics takes for a name and for an id.
const LABEL = /^[\p{L}\p{N}][\p{L}\p{N} ._:/@+()&,-]{0,63}$/u;
const ID = /^[\p{L}\p{N}][\p{L}\p{N}._:/@+-]{0,127}$/u;
const MAX_MODELS = 64;

/** The models a group's limits are for, which only its description says ("Models within this group: Gemini 4 Neon, …"). */
function modelsOf({ description = "" }: AgyQuotaGroup, catalog: readonly ListedModel[]): string[] {
  const listed = /models within this group:[ \t]*([^\r\n]+)/i.exec(description)?.[1] ?? "";
  const names = listed.split(",").map((name) => name.trim().replace(/\.$/, "").toLowerCase());
  const ids = catalog.filter(({ displayName }) => names.includes(displayName.toLowerCase())).map(({ id }) => id);
  return [...new Set(ids)].filter((id) => ID.test(id)).slice(0, MAX_MODELS);
}

/** AGY gives the Unix epoch for a limit nobody has touched yet. */
function resetAt(time = ""): string | null {
  const ms = Date.parse(time);
  return ms > 0 ? new Date(ms).toISOString() : null;
}

/** A report for pi-metrics; names it does not take are left out. */
export function quotaObservation(
  { groups }: AgyQuotaReport,
  target: { sessionId: string; provider: string; observedAt: Date; catalog?: readonly ListedModel[] },
): QuotaObservation {
  const observed = groups.flatMap((group) => {
    const models = modelsOf(group, target.catalog ?? []);
    const buckets = group.buckets.flatMap(({ id, name, window, disabled, remainingFraction = null, resetTime }) =>
      disabled || !ID.test(id ?? name)
        ? []
        : [
            {
              id: id ?? name,
              window: window !== "unknown" && ID.test(window) ? window : null,
              remainingFraction,
              resetAt: resetAt(resetTime),
            },
          ],
    );
    return LABEL.test(group.name) && buckets.length
      ? [{ name: group.name, ...(models.length ? { models } : {}), buckets }]
      : [];
  });
  return {
    version: 1,
    source: IDENTITY.dataDir,
    sessionId: target.sessionId,
    provider: target.provider,
    observedAt: target.observedAt.toISOString(),
    groups: observed,
  };
}

interface QuotaTrackerOptions {
  readonly fetch: (accountId: string) => Promise<string | undefined>;
  readonly report: (observation: QuotaObservation) => void;
  readonly catalog: () => readonly ListedModel[];
  readonly settleMs?: number;
  readonly intervalMs?: number;
}

/** Reads what is left of an account's quota after AGY worked for it, at most once a minute, and tells pi-metrics. */
export class QuotaTracker {
  readonly #options: QuotaTrackerOptions;
  readonly #timers = new Map<string, Timer>();
  readonly #readAt = new Map<string, number>();
  #disposed = false;

  constructor(options: QuotaTrackerOptions) {
    this.#options = options;
  }

  /** Reads soon, or as soon as the last read is a minute old: work right after a read counts too. */
  schedule(accountId: string, sessionId: string): void {
    if (this.#disposed) return;
    const { settleMs = SETTLE_MS, intervalMs = INTERVAL_MS } = this.#options;
    const allowedIn = (this.#readAt.get(accountId) ?? Number.NEGATIVE_INFINITY) + intervalMs - Date.now();
    entryFor(this.#timers, accountId, () => new Timer()).after(Math.max(settleMs, allowedIn), () => {
      void this.#read(accountId, sessionId);
    });
  }

  publish(report: AgyQuotaReport, accountId: string, sessionId: string): void {
    this.#readAt.set(accountId, Date.now());
    const target = { sessionId, provider: accountId, observedAt: new Date(), catalog: this.#options.catalog() };
    this.#options.report(quotaObservation(report, target));
  }

  dispose(): void {
    this.#disposed = true;
    for (const timer of this.#timers.values()) timer.stop();
  }

  async #read(accountId: string, sessionId: string): Promise<void> {
    this.#readAt.set(accountId, Date.now());
    try {
      const output = await this.#options.fetch(accountId);
      if (output && !this.#disposed) this.publish(parseAgyUsageJson(output), accountId, sessionId);
    } catch {
      // AGY answered something else; the next turn asks again.
    }
  }
}
