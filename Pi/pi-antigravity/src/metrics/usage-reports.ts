import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { AGENT_EVENT, AGENT_EVENT_V2, type AgentObservationV2 } from "../kit/metrics/contract.ts";
import { readObservation } from "../kit/metrics/observation.ts";
import type { ActiveSession } from "../sessions/active.ts";
import { basePiSessionId } from "../sessions/ids.ts";
import type { SwarmStatus } from "../swarm/status.ts";
import { Timer } from "../system/timer.ts";
import type { StepTelemetry } from "../telemetry/types.ts";
import { asNonEmptyString, plainObject } from "../values.ts";
import { ChildConversations, childModeFor, type ChildReading } from "./children.ts";
import { stepObservation } from "./observations.ts";
import { newestByRequest, PendingUsageStore } from "./pending-usage.ts";
import { SwarmObservations } from "./swarm-observations.ts";

const MAX_WAITING = 5_000;
const WATCH_MS = 2_000;
/** Looks without anything new after which nobody looks any more. */
const MAX_IDLE_LOOKS = 30;
/** The place of an observation is known only when it is sent. */
const LATER = "pending";

interface UsageReportOptions {
  readonly session: Pick<ActiveSession, "is" | "leaf">;
  readonly readerFor: (accountId: string) => ChildReading;
  readonly observe: (observation: AgentObservationV2) => void;
  readonly watchMs?: number;
  readonly pendingDir?: string;
  readonly maxWaiting?: number;
}

/** A damaged entry in Pi's journal cannot stand in for a report waiting on disk. */
function unsavedReports(ctx: ExtensionContext, reports: AgentObservationV2[]): AgentObservationV2[] {
  const pending = new Map(reports.map((report) => [report.requestId, report]));
  for (const entry of ctx.sessionManager.getEntries()) {
    if (entry.type !== "custom" || (entry.customType !== AGENT_EVENT && entry.customType !== AGENT_EVENT_V2)) continue;
    const id = asNonEmptyString(plainObject(entry.data)?.requestId);
    if (!id || !pending.has(id)) continue;
    if (readObservation(entry.data)?.sessionId === pending.get(id)?.sessionId) pending.delete(id);
    if (!pending.size) break;
  }
  return [...pending.values()];
}

/** pi-metrics takes observations only for the session on the screen; those of another one wait for it, on disk too. */
export class UsageReports {
  readonly #options: UsageReportOptions;
  readonly #children: ChildConversations;
  readonly #swarms = new SwarmObservations();
  readonly #waiting = new Map<string, AgentObservationV2[]>();
  readonly #pending: PendingUsageStore;
  readonly #max: number;
  readonly #watches = new Map<string, { timer: Timer; idle: number }>();

  constructor(options: UsageReportOptions) {
    this.#options = options;
    this.#max = options.maxWaiting ?? MAX_WAITING;
    this.#pending = new PendingUsageStore(this.#max, options.pendingDir);
    this.#children = new ChildConversations(options.readerFor);
  }

  outOfTurn(piSessionKey: string, conversationId: string, steps: readonly StepTelemetry[], accountId: string): void {
    const sessionId = basePiSessionId(piSessionKey);
    const origin = {
      source: accountId,
      mode: "background" as const,
      agentId: "out-of-turn",
      parentAgentId: null,
      conversationId,
      provider: accountId,
    };
    const target = { sessionId, anchorId: LATER };
    this.#report(
      sessionId,
      steps.map((step) => stepObservation(step, origin, target)),
    );
  }

  swarmWorked(piSessionId: string, swarm: SwarmStatus, accountId: string): void {
    const reader = this.#options.readerFor(accountId);
    const target = { sessionId: piSessionId, anchorId: LATER };
    this.#report(piSessionId, this.#swarms.collect(swarm, reader, accountId, target));
  }

  /** A turn begins, whose command says what the agents are that it starts. */
  turnBound(piSessionKey: string, conversationId: string, command: string | undefined, accountId: string): void {
    const piSessionId = basePiSessionId(piSessionKey);
    this.#children.setRoot(conversationId, { piSessionId, accountId, mode: childModeFor(command) });
  }

  /** A turn ended, or waits for Pi. Agents it started may go on, so they are watched as long as they do something. */
  turnSettled(conversationId: string): void {
    if (this.#collect(conversationId) || this.#children.has(conversationId)) this.#watch(conversationId);
  }

  /** Sends what waited for a session, except what pi-metrics had saved before a restart. */
  flush(piSessionId: string, ctx: ExtensionContext): void {
    const waited = [...this.#pending.take(piSessionId), ...(this.#waiting.get(piSessionId) ?? [])];
    this.#waiting.delete(piSessionId);
    if (!waited.length) return;
    this.#report(piSessionId, unsavedReports(ctx, newestByRequest(waited, this.#max)));
  }

  /** Looks at every watched conversation now: a run without a terminal ends before the next look. */
  sweep(): void {
    for (const conversationId of this.#watches.keys()) this.#collect(conversationId);
  }

  dispose(): void {
    for (const { timer } of this.#watches.values()) timer.stop();
    this.#watches.clear();
    this.#waiting.clear();
  }

  #collect(conversationId: string): number {
    const sessionId = this.#children.ownerOf(conversationId);
    if (!sessionId) return 0;
    let observations: AgentObservationV2[] = [];
    try {
      observations = this.#children.collect(conversationId, { sessionId, anchorId: LATER });
    } catch {
      // A database AGY is writing to right now; the next look reads it.
    }
    this.#report(sessionId, observations);
    return observations.length;
  }

  #watch(conversationId: string): void {
    const known = this.#watches.get(conversationId);
    if (known) {
      known.idle = 0;
      return;
    }
    const watch = { timer: new Timer(), idle: 0 };
    this.#watches.set(conversationId, watch);
    watch.timer.every(this.#options.watchMs ?? WATCH_MS, () => {
      watch.idle = this.#collect(conversationId) ? 0 : watch.idle + 1;
      if (watch.idle < MAX_IDLE_LOOKS) return;
      watch.timer.stop();
      this.#watches.delete(conversationId);
    });
  }

  #report(sessionId: string, observations: readonly AgentObservationV2[]): void {
    if (!observations.length) return;
    const { session, observe } = this.#options;
    const anchorId = session.is(sessionId) ? session.leaf : undefined;
    if (anchorId) {
      for (const observation of observations) observe({ ...observation, anchorId });
      return;
    }
    this.#waiting.set(sessionId, [...(this.#waiting.get(sessionId) ?? []), ...observations].slice(-this.#max));
    this.#pending.append(sessionId, observations);
  }
}
