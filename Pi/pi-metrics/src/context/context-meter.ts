import {
  estimateTokens,
  sessionEntryToContextMessages,
  type ContextUsage,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { amount } from "../numbers.ts";
import { contextTokens, shareOf } from "../usage/totals.ts";

/**
 * How full the context is. `tokens` is what the provider counted; what was added since is Pi's estimate and stands
 * apart, so that an estimate never passes for a count.
 */
export interface ContextReading extends ContextUsage {
  readonly pending: number;
  /** From the last reply, from the one that streams, or an estimate where no reply counted. */
  readonly basis: "reported" | "live" | "estimated";
}

const REWRITES: ReadonlySet<string> = new Set(["compaction", "context_edit", "branch_summary"]);

/** What a reply counted, when Pi trusts it for the context too: one that was cut off counted only a part. */
function countedBy(entry: SessionEntry): number | undefined {
  if (entry.type !== "message" || entry.message.role !== "assistant") return undefined;
  const { stopReason, usage } = entry.message;
  return stopReason === "aborted" || stopReason === "error" ? undefined : contextTokens(usage) || undefined;
}

/** The context of the active branch, kept up to date entry by entry: Pi walks the whole session to answer. */
export class ContextMeter {
  /** What Pi would answer. While a reply streams, what the provider said of its request. */
  usage: ContextUsage | null = null;
  reading: ContextReading | null = null;
  stored: ContextUsage | null = null;
  outdated = false;
  #counted: number | null = null;

  set(usage: ContextUsage | null): void {
    this.outdated = false;
    this.stored = this.usage = usage;
    this.reading = usage && this.#read(usage);
  }

  /** Notes what the replies of the branch counted, in order. */
  follow(entry: SessionEntry): void {
    if (entry.type === "compaction" || entry.type === "context_edit") this.#counted = null;
    else this.#counted = countedBy(entry) ?? this.#counted;
  }

  /** Moves on by one entry that was just appended; false when that changes nothing. */
  advance(entry: SessionEntry): boolean {
    if (REWRITES.has(entry.type)) this.outdated = true;
    if (this.outdated || !this.stored || (entry.type !== "message" && entry.type !== "custom_message")) return false;
    const { tokens, contextWindow } = this.stored;
    const added = (): number =>
      sessionEntryToContextMessages(entry).reduce((sum, message) => sum + estimateTokens(message), 0);
    this.set(shareOf(countedBy(entry) ?? (tokens === null ? null : tokens + added()), contextWindow));
    return true;
  }

  /** What the provider counts while it streams; false when that is nothing new. */
  observe(tokens: number, contextWindow?: number): boolean {
    const { basis, tokens: known, contextWindow: knownWindow } = this.reading ?? {};
    const size = amount(contextWindow) || knownWindow;
    if (!amount(tokens) || !size) return false;
    if (basis === "live" && known === tokens && knownWindow === size) return false;
    this.usage = shareOf(tokens, size);
    this.reading = { ...this.usage, pending: 0, basis: "live" };
    return true;
  }

  #read({ tokens, contextWindow }: ContextUsage): ContextReading {
    const counted = tokens === null ? null : this.#counted;
    const basis = counted === null ? "estimated" : "reported";
    const pending = tokens === null || counted === null ? 0 : Math.max(0, tokens - counted);
    return { ...shareOf(counted ?? tokens, contextWindow), pending, basis };
  }
}
