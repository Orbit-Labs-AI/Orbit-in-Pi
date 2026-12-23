import type { TurnOutcome } from "../acp/turn-types.ts";
import type { AcpPromptUsage } from "../acp/types.ts";
import { PI_METRICS_USAGE_CONTRACT } from "../metrics/contract.ts";
import type { UsageReports } from "../metrics/usage-reports.ts";
import type { ModelCatalog } from "../models/catalog.ts";
import { computeUsageCost } from "../models/pricing.ts";
import type { BilledTokens } from "../sessions/binding.ts";
import { delay } from "../system/timer.ts";
import type { TelemetryReader } from "../telemetry/reader.ts";
import type { TelemetryReaders } from "../telemetry/readers.ts";
import type { AgyInputs, StepTelemetry } from "../telemetry/types.ts";
import { entryFor } from "../values.ts";
import {
  coveredByBill,
  NO_TOKENS,
  plus,
  reachReported,
  reportedTokens,
  tokensOf,
  totalTokens,
  unbilledTokens,
  unstoredStep,
  withCacheWrites,
  withTokens,
} from "./billing.ts";
import type { Reply } from "./reply.ts";
import type { RunningTurn } from "./running-turn.ts";
import { TurnSession } from "./session.ts";
import { responseModel, timingOf, usageOf, usageParts } from "./usage-summary.ts";

const LOOK_EVERY_MS = 25;

export interface LedgerWaits {
  /** How long to wait for the step before a tool call. */
  readonly parkedMs: number;
  /** Longer at the end of a turn: AGY's own count, billed otherwise, tells nothing of single steps, models and times. */
  readonly finishedMs: number;
}

const WAITS: LedgerWaits = { parkedMs: 300, finishedMs: 3_000 };

interface LedgerOptions {
  readonly telemetry: Pick<TelemetryReaders, "for">;
  readonly catalog: Pick<ModelCatalog, "find">;
  readonly usage: Pick<UsageReports, "outOfTurn">;
  readonly waits?: LedgerWaits;
}

interface Read {
  readonly steps: StepTelemetry[];
  readonly through: number;
  /** There are steps, and as many as AGY counted. */
  readonly isComplete: boolean;
}

/** Copies of an account's home hold conversations of the same id. */
const keyOf = ({ accountId }: TurnSession, conversationId: string): string => `${accountId} ${conversationId}`;

/** Bills every step AGY takes exactly once: with a reply of Pi, or as usage no reply carries. */
export class UsageLedger {
  readonly #options: LedgerOptions;
  readonly #waits: LedgerWaits;
  /** Kept beside the binding: another Pi can delete that while a turn runs, and all would be billed again. */
  readonly #passed = new Map<string, number>();
  /** The planner of each conversation of an Orchestrator: the model of its first step. */
  readonly #planners = new Map<string, string>();

  constructor(options: LedgerOptions) {
    this.#options = options;
    this.#waits = options.waits ?? WAITS;
  }

  /** What AGY's own count has beyond the steps is billed too. An abort ends the wait for steps, not the bill. */
  async bill(turn: RunningTurn, reply: Reply, reported?: AcpPromptUsage, signal?: AbortSignal): Promise<void> {
    const { session, handle } = turn;
    const { sessionId } = handle;
    const { steps, through, isComplete } = await this.#read(session, sessionId, {
      after: this.#last(session, sessionId),
      waitMs: this.#waitFor(turn, reported),
      billed: turn.billed,
      reported,
      signal,
    });
    if (isComplete) this.#billSteps(turn, reply, steps, reported);
    else if (reported) this.#billReported(turn, reply, steps, reported);
    this.#pass(session, sessionId, through);
  }

  /** The steps of a conversation that nothing has carried yet. From now on they count as reported. */
  claim(session: TurnSession, conversationId: string): StepTelemetry[] {
    const steps = this.#reader(session).readNewSteps(conversationId, this.#last(session, conversationId));
    const unbilled = this.#unbilled(session, conversationId, steps);
    this.#pass(session, conversationId, steps.at(-1)?.stepIdx ?? -1);
    return unbilled;
  }

  /** Reports what a conversation did outside of any reply, such as the steps of an aborted turn, so that the next reply is not billed for it. */
  settle(session: TurnSession, conversationId: string): void {
    if (session.binding?.unusedFork !== conversationId) {
      this.#report(session, conversationId, this.claim(session, conversationId));
      return;
    }
    const copied = this.#reader(session).lastStep(conversationId);
    // One that cannot be read yet is looked at again before the next turn.
    if (copied < 0 && this.#reader(session).hasConversation(conversationId)) return;
    session.patch({ unusedFork: undefined });
    if (copied >= 0) this.#remember(session, conversationId, copied);
  }

  /** Reports what a side question used: the steps after those its fork began with, and what AGY counted beyond them. */
  async reportAside(
    piSessionId: string,
    { sessionId, usage }: TurnOutcome,
    accountId: string,
    copied: number,
    signal?: AbortSignal,
  ): Promise<void> {
    const session = new TurnSession(piSessionId, accountId);
    const { steps, through, isComplete } = await this.#read(session, sessionId, {
      after: copied,
      waitMs: usage ? this.#waits.finishedMs : 0,
      billed: NO_TOKENS,
      reported: usage,
      signal,
    });
    const rest = usage && !isComplete ? unbilledTokens(usage, tokensOf(usageOf(steps))) : NO_TOKENS;
    if (totalTokens(rest)) steps.push(unstoredStep(rest, through, this.#reader(session).lastModel(sessionId)));
    this.#report(session, sessionId, steps);
  }

  /** What cannot be read counts as not stored: nothing is taken for sent on a guess. */
  arrival(
    { accountId }: TurnSession,
    conversationId: string,
    { kind, count, isNew = false }: { kind: keyof AgyInputs; count: number; isNew?: boolean },
  ): () => boolean {
    const stored = (): number | undefined => this.#options.telemetry.for(accountId).readInputs(conversationId)?.[kind];
    const before = isNew ? 0 : stored();
    return () => before !== undefined && (stored() ?? 0) >= before + count;
  }

  #reader({ accountId }: TurnSession): TelemetryReader {
    return this.#options.telemetry.for(accountId);
  }

  #report({ id, accountId }: TurnSession, conversationId: string, steps: readonly StepTelemetry[]): void {
    if (steps.length) this.#options.usage.outOfTurn(id, conversationId, steps, accountId);
  }

  #last(session: TurnSession, conversationId: string): number {
    const saved = session.binding?.lastTelemetryStepIdx[conversationId] ?? -1;
    return Math.max(saved, this.#passed.get(keyOf(session, conversationId)) ?? -1);
  }

  /** Goes past the steps up to one. AGY's own compactions among them are never part of a reply. */
  #pass(session: TurnSession, conversationId: string, step: number): void {
    const last = this.#last(session, conversationId);
    if (step <= last) return;
    this.#report(session, conversationId, this.#reader(session).readCompactionSteps(conversationId, last, step));
    this.#remember(session, conversationId, step);
  }

  #remember(session: TurnSession, conversationId: string, step: number): void {
    this.#passed.set(keyOf(session, conversationId), step);
    session.patch({ lastTelemetryStepIdx: { [conversationId]: step } });
  }

  /** The steps without those an earlier turn was billed for from AGY's count, because they came too late for it. */
  #unbilled(session: TurnSession, conversationId: string, steps: readonly StepTelemetry[]): StepTelemetry[] {
    const billed = session.binding?.fallbackBilled?.[conversationId];
    if (!billed || !steps.length) return [...steps];
    const { covered, left } = coveredByBill(steps, billed);
    this.#owe(session, conversationId, left);
    return steps.slice(covered);
  }

  /** Notes for which tokens steps are still to come. */
  #owe(session: TurnSession, conversationId: string, tokens: BilledTokens | undefined): void {
    session.patch({ fallbackBilled: { [conversationId]: tokens && totalTokens(tokens) ? tokens : undefined } });
  }

  /** How long to wait for the steps of a reply; not at all when AGY's count shows that there is nothing left to bill. */
  #waitFor({ session, handle, billed }: RunningTurn, reported: AcpPromptUsage | undefined): number {
    const { parkedMs, finishedMs } = this.#waits;
    if (!reported) return parkedMs;
    if (totalTokens(reportedTokens(reported)) <= totalTokens(billed)) return 0;
    return this.#reader(session).hasConversation(handle.sessionId) ? finishedMs : parkedMs;
  }

  /** Reads the steps after one, and waits for them until there are some, or as many as AGY counted. */
  async #read(
    session: TurnSession,
    conversationId: string,
    wanted: {
      readonly after: number;
      readonly waitMs: number;
      readonly billed: BilledTokens;
      readonly reported: AcpPromptUsage | undefined;
      readonly signal: AbortSignal | undefined;
    },
  ): Promise<Read> {
    const { after, waitMs, billed, reported, signal } = wanted;
    const deadline = Date.now() + waitMs;
    for (;;) {
      const steps = this.#reader(session).readNewSteps(conversationId, after);
      const owed = session.binding?.fallbackBilled?.[conversationId];
      const fresh = owed ? steps.slice(coveredByBill(steps, owed).covered) : steps;
      const isComplete = fresh.length > 0 && (!reported || reachReported(fresh, reported, billed));
      const left = deadline - Date.now();
      if (isComplete || left <= 0 || signal?.aborted) {
        const through = steps.at(-1)?.stepIdx ?? after;
        return { steps: this.#unbilled(session, conversationId, steps), through, isComplete };
      }
      await delay(Math.min(LOOK_EVERY_MS, left));
    }
  }

  #billSteps(turn: RunningTurn, reply: Reply, steps: readonly StepTelemetry[], reported?: AcpPromptUsage): void {
    const { model } = reply;
    const slug = steps.at(-1)?.modelSlug || model.id;
    const usage = withCacheWrites(usageOf(steps), reported, turn.billed, (tokens) => computeUsageCost(slug, tokens));
    const answeredBy = responseModel(steps, model.id);
    const parts = usageParts(steps, usage, {
      planner: this.#planner(turn, reply, steps),
      provider: turn.session.accountId,
    });
    reply.bill({
      usage,
      ...timingOf(steps),
      ...(answeredBy ? { responseModel: answeredBy } : {}),
      ...(parts ? { orbitUsage: { contract: PI_METRICS_USAGE_CONTRACT, kind: "exact", parts } } : {}),
    });
    turn.billed = plus(turn.billed, tokensOf(usage));
  }

  #planner({ session, handle }: RunningTurn, { model }: Reply, steps: readonly StepTelemetry[]): string | undefined {
    if (!this.#options.catalog.find(model.id)?.isOrchestrator) return undefined;
    const first = steps.find(({ modelSlug }) => modelSlug)?.modelSlug;
    return first && entryFor(this.#planners, keyOf(session, handle.sessionId), () => first);
  }

  /** Bills AGY's count of the turn when it has not stored all of the steps. Those that come later are recognized. */
  #billReported(turn: RunningTurn, reply: Reply, steps: readonly StepTelemetry[], reported: AcpPromptUsage): void {
    const { session, handle, occupancy } = turn;
    const stored = usageOf(steps);
    const rest = unbilledTokens(reported, plus(turn.billed, tokensOf(stored)));
    const slug = steps.at(-1)?.modelSlug || reply.model.id;
    const usage = withTokens(stored, rest, (tokens) => computeUsageCost(slug, tokens));
    reply.bill({ usage: { ...usage, totalTokens: occupancy || stored.totalTokens || totalTokens(rest) } });
    turn.billed = plus(turn.billed, tokensOf(usage));
    const owed = session.binding?.fallbackBilled?.[handle.sessionId] ?? NO_TOKENS;
    this.#owe(session, handle.sessionId, plus(owed, rest));
  }
}
