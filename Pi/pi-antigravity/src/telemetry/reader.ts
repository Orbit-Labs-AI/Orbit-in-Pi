import { agyConversationDbPath } from "../agy/files.ts";
import { resolveModelMetadata } from "../models/pricing.ts";
import { SwarmReader } from "../swarm/reader.ts";
import type { SwarmStatus } from "../swarm/status.ts";
import { ConversationLog } from "./conversation-log.ts";
import { databaseStamp, hasSqlite, openDatabase } from "./sqlite.ts";
import { finalSteps, stepsAfter } from "./steps.ts";
import type { AgyInputs, ChildConversation, ContextBreakdown, StepTelemetry } from "./types.ts";

/** A long Swarm has many workers, and must not keep the database of each open. */
const MAX_OPEN = 32;

interface OpenLog {
  readonly log: ConversationLog;
  /** Which file it is; one that took its place is another. */
  readonly identity: string;
  stamp: string;
}

const identityOf = (stamp: string): string => stamp.split(":", 2).join(":");

/** What agy keeps on disk for an account: the steps of its conversations, and its Swarms. It is only read. */
export class TelemetryReader {
  readonly #appDataDir: string;
  readonly #swarms: SwarmReader;
  /** The ones used last come last. */
  readonly #logs = new Map<string, OpenLog>();

  constructor(appDataDir: string) {
    this.#appDataDir = appDataDir;
    this.#swarms = new SwarmReader(appDataDir);
  }

  /** The answers after a step, up to the first that AGY is still writing. */
  readNewSteps(conversationId: string, afterStep: number): StepTelemetry[] {
    return this.#finalSteps(conversationId, afterStep).filter(({ isCompaction }) => !isCompaction);
  }

  /** AGY's own compactions after a step, up to another one. */
  readCompactionSteps(conversationId: string, afterStep: number, throughStep: number): StepTelemetry[] {
    return this.#finalSteps(conversationId, afterStep).filter(
      ({ isCompaction, stepIdx }) => isCompaction && stepIdx <= throughStep,
    );
  }

  /** The last step there is, whatever it is; -1 while there is none. */
  lastStep(conversationId: string): number {
    return this.#log(conversationId)?.steps.at(-1)?.stepIdx ?? -1;
  }

  /** The model that answered last; empty while none is known. */
  lastModel(conversationId: string): string {
    return this.#log(conversationId)?.steps.findLast(({ modelSlug }) => modelSlug)?.modelSlug ?? "";
  }

  /** Whether a conversation has a database, which its steps will reach. */
  hasConversation(conversationId: string): boolean {
    return hasSqlite() && databaseStamp(this.#file(conversationId)) !== "";
  }

  readInputs(conversationId: string): AgyInputs | undefined {
    return this.#log(conversationId)?.inputs;
  }

  readChildren(conversationId: string): readonly ChildConversation[] {
    return this.#log(conversationId)?.children ?? [];
  }

  readSwarmStatus(coordinatorId: string): SwarmStatus | undefined {
    return this.#swarms.read(coordinatorId);
  }

  readContextBreakdown(conversationId: string, contextWindow?: number): ContextBreakdown | undefined {
    const steps = this.#log(conversationId)?.steps ?? [];
    const latest = steps.findLast(({ isCompaction }) => !isCompaction) ?? steps.at(-1);
    if (!latest) return undefined;
    const { modelLabel, modelEnum, modelSlug } = latest;
    const model = resolveModelMetadata(modelSlug, { modelLabel, modelEnum });
    const sum = (count: (step: StepTelemetry) => number): number => steps.reduce((all, step) => all + count(step), 0);
    const [inputTokens, cacheReadTokens] = [sum((step) => step.inputTokens), sum((step) => step.cacheReadTokens)];
    const compactionCount = steps.filter(({ isCompaction }) => isCompaction).length;
    return {
      occupancyTokens: latest.totalTokens,
      contextWindow: contextWindow ?? model.contextWindow,
      compactionLimit: steps.findLast(({ contextLimit }) => contextLimit > 0)?.contextLimit ?? model.compactionLimit,
      stepCount: steps.length - compactionCount,
      compactionCount,
      inputTokens,
      outputTokens: sum((step) => step.outputTokens),
      reasoningTokens: sum((step) => step.reasoningTokens),
      cacheReadTokens,
      cacheWriteTokens: sum((step) => step.cacheWriteTokens),
      cacheHitRate: cacheReadTokens / Math.max(1, inputTokens + cacheReadTokens),
      costUsd: sum((step) => step.cost.total),
      model: modelLabel || modelSlug || "unknown",
    };
  }

  dispose(): void {
    for (const { log } of this.#logs.values()) log.close();
    this.#logs.clear();
  }

  #file(conversationId: string): string {
    return agyConversationDbPath(conversationId, this.#appDataDir);
  }

  #finalSteps(conversationId: string, afterStep: number): StepTelemetry[] {
    return finalSteps(stepsAfter(this.#log(conversationId)?.steps ?? [], afterStep));
  }

  /** A conversation's log as the database is now; undefined while there is none that can be read. */
  #log(conversationId: string): ConversationLog | undefined {
    const file = this.#file(conversationId);
    const stamp = conversationId ? databaseStamp(file) : "";
    const known = this.#logs.get(file);
    this.#logs.delete(file);
    if (known && known.identity === identityOf(stamp) && this.#isCurrent(known, stamp)) {
      this.#logs.set(file, known);
      return known.log;
    }
    known?.log.close();
    const opened = stamp ? this.#open(file, stamp) : undefined;
    if (opened) this.#logs.set(file, opened);
    return opened?.log;
  }

  /** Brings a log up to date; false when it has to be opened anew. */
  #isCurrent(open: OpenLog, stamp: string): boolean {
    if (open.stamp === stamp) return true;
    try {
      if (!open.log.refresh()) return false;
      open.stamp = stamp;
      return true;
    } catch {
      return false;
    }
  }

  #open(file: string, stamp: string): OpenLog | undefined {
    for (const [oldest, { log }] of this.#logs) {
      if (this.#logs.size < MAX_OPEN) break;
      log.close();
      this.#logs.delete(oldest);
    }
    const db = openDatabase(file);
    if (!db) return undefined;
    try {
      const log = new ConversationLog(db);
      log.refresh();
      return { log, identity: identityOf(stamp), stamp };
    } catch {
      // AGY is making it, or holds it: the next look finds it.
      db.close();
      return undefined;
    }
  }
}
