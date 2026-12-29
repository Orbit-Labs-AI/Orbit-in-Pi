import type { CustomEntry, SessionEntry } from "@earendil-works/pi-coding-agent";
import { decodedStream, modeOf, sameObservation } from "../contract/observation.ts";
import {
  AGENT_EVENT,
  AGENT_EVENT_V2,
  type AgentMode,
  type AgentObservationV2,
  type AnyObservation,
} from "../kit/metrics/contract.ts";
import { readObservation } from "../kit/metrics/observation.ts";
import { perSecond } from "../numbers.ts";
import type { AgentRequestView } from "../protocol/inspection.ts";
import type { AgentStatus } from "../protocol/snapshot.ts";
import type { PriceCatalog } from "../usage/catalog.ts";
import { pricedTotals } from "../usage/cost.ts";
import { addTotals, emptyTotals, promptTokens, subtractTotals, type Totals } from "../usage/totals.ts";

interface Share {
  readonly index: number;
  readonly report: AnyObservation;
  readonly totals: Totals;
  readonly stream: { readonly tokens: number; readonly ms: number } | undefined;
}

type Named = Pick<
  AgentObservationV2,
  "toolCallId" | "ttftMs" | "childSessionId" | "childSessionFile" | "parentAgentId"
>;

/** The first contract reports only output, whose part the reasoning is. */
function reportedTotals(report: AnyObservation, catalog: PriceCatalog): Totals {
  const output = report.outputTokens ?? 0;
  const counted = { ...emptyTotals(), output, reasoning: report.reasoningTokens ?? 0, totalTokens: output };
  if (report.version === 1) return counted;
  const prompt = {
    input: report.inputTokens ?? 0,
    cacheRead: report.cacheReadTokens ?? 0,
    cacheWrite: report.cacheWriteTokens ?? 0,
  };
  const totals: Totals = {
    ...counted,
    ...prompt,
    imageOutput: report.imageOutputTokens ?? 0,
    cacheWrite1h: report.cacheWrite1hTokens ?? 0,
    totalTokens: promptTokens(prompt) + output,
    cost: report.costUsd ?? 0,
  };
  return pricedTotals(totals, report, catalog);
}

function requestView(
  report: AnyObservation,
  { cost, equivalentCost }: Totals,
  stream: Share["stream"],
): AgentRequestView {
  const { provider, model, state, stopReason, ttftMs, outputTokens } = report;
  const usage = report.version === 2 ? report : undefined;
  return {
    provider,
    model,
    state,
    stopReason,
    ttftMs,
    effTps: stream ? perSecond(stream.tokens, stream.ms) : null,
    input: usage?.inputTokens ?? null,
    output: outputTokens,
    cacheRead: usage?.cacheReadTokens ?? null,
    costUsd: cost > 0 ? cost : (usage?.costUsd ?? null),
    ...(equivalentCost ? { equivalentCost } : {}),
  };
}

/**
 * The requests of one agent, added up as they are reported. A new report of a request replaces its share alone, so it
 * costs the same however many requests the agent made.
 */
export class AgentRequests {
  readonly source: string;
  readonly agentId: string;
  /** The reply the agent was started from. */
  readonly anchorId: string;
  readonly views: AgentRequestView[] = [];
  readonly totals = emptyTotals();
  covered = 0;
  running = 0;
  readonly #shares = new Map<string, Share>();
  readonly #named: Named = {
    toolCallId: null,
    ttftMs: null,
    childSessionId: null,
    childSessionFile: null,
    parentAgentId: null,
  };
  readonly #namedBy = new Map<keyof Named, number>();
  readonly #stream = { tokens: 0, ms: 0 };
  #failed = 0;
  #interrupted = 0;
  #withUsage = 0;
  #last: Share | undefined;

  constructor({ source, agentId, anchorId }: AnyObservation) {
    this.source = source;
    this.agentId = agentId;
    this.anchorId = anchorId;
  }

  get count(): number {
    return this.#shares.size;
  }

  /** The latest value any request gave. */
  get named(): Readonly<Named> {
    return this.#named;
  }

  get last(): AnyObservation | undefined {
    return this.#last?.report;
  }

  get mode(): AgentMode {
    const { last } = this;
    return last?.version === 2 ? last.mode : modeOf(this.source);
  }

  get reportsUsage(): boolean {
    return this.#withUsage > 0;
  }

  get rate(): number | null {
    return perSecond(this.#stream.tokens, this.#stream.ms);
  }

  get status(): AgentStatus {
    if (this.running) return "running";
    if (this.#failed) return "error";
    return this.#interrupted ? "interrupted" : "complete";
  }

  /** Takes the latest report of a request; true for a request nobody knew. */
  put(key: string, report: AnyObservation, catalog: PriceCatalog): boolean {
    const known = this.#shares.get(key);
    if (known) this.#count(known, -1);
    const index = known?.index ?? this.#shares.size;
    const share: Share = { index, report, totals: reportedTotals(report, catalog), stream: decodedStream(report) };
    this.#shares.set(key, share);
    this.#count(share, 1);
    this.views[index] = requestView(report, share.totals, share.stream);
    if (index >= (this.#last?.index ?? 0)) this.#last = share;
    for (const field of Object.keys(this.#named) as (keyof Named)[]) this.#note(field, share);
    return !known;
  }

  #count({ report, totals, stream }: Share, sign: 1 | -1): void {
    if (sign > 0) addTotals(this.totals, totals);
    else subtractTotals(this.totals, totals);
    if (stream) {
      this.covered += sign;
      this.#stream.tokens += sign * stream.tokens;
      this.#stream.ms += sign * stream.ms;
    }
    if (report.state === "running") this.running += sign;
    if (report.state === "interrupted") this.#interrupted += sign;
    if (report.stopReason === "error") this.#failed += sign;
    if (report.version === 2) this.#withUsage += sign;
  }

  #note<K extends keyof Named>(field: K, { index, report }: Share): void {
    const value = (report as Partial<Named>)[field];
    if (value === null || value === undefined || index < (this.#namedBy.get(field) ?? 0)) return;
    this.#named[field] = value as Named[K];
    this.#namedBy.set(field, index);
  }
}

const MAX_RETIRED = 1024;

const ownerOf = ({ source, agentId }: AnyObservation): string => `${source}\0${agentId}`;
const keyOf = (report: AnyObservation): string => `${ownerOf(report)}\0${report.requestId}`;

export function isObservationEntry(entry: SessionEntry): entry is CustomEntry {
  return entry.type === "custom" && (entry.customType === AGENT_EVENT || entry.customType === AGENT_EVENT_V2);
}

/** Whether a report can be a later state of the same request: what was measured stays, and time goes on. */
function continues(old: AnyObservation, next: AnyObservation): boolean {
  const same = (["version", "sessionId", "anchorId", "toolCallId", "timingBasis"] as const).every(
    (key) => old[key] === next[key],
  );
  const later = old.elapsedMs === null || (next.elapsedMs !== null && next.elapsedMs >= old.elapsedMs);
  return same && later && (old.ttftMs === null || next.ttftMs === old.ttftMs);
}

interface ReportedTo {
  readonly sessionId: string;
  /** The entries of the active branch, one of which the report names as its anchor. */
  readonly branch: ReadonlySet<string>;
  save(entryType: string, report: AnyObservation): boolean;
}

export class ObservationLedger {
  readonly agents = new Map<string, AgentRequests>();
  rejected = 0;
  version = 0;
  readonly #catalog: PriceCatalog;
  readonly #retired: ReadonlySet<string>;
  /** The latest report of every request in the session. */
  readonly #latest = new Map<string, AnyObservation>();
  readonly #branch = new Map<string, AnyObservation>();
  /** Requests reported to this ledger, not read from the session. */
  readonly #live = new Set<string>();
  /** The request of the branch that began last. */
  #newest: string | undefined;
  readonly #liveOwners = new Set<string>();
  readonly #knownOwners = new Set<string>();

  /**
   * `retired` are the agents that ran when the ledger before this one was left with /tree. Their late reports name an
   * ancestor both branches have and would be taken for the new branch.
   */
  constructor(catalog: PriceCatalog, retired: Iterable<string> = []) {
    this.#catalog = catalog;
    this.#retired = new Set(retired);
  }

  get unfinished(): string[] {
    return [...new Set([...this.#retired, ...this.running.map(ownerOf)])].slice(-MAX_RETIRED);
  }

  /** Reports of requests that still run. They are saved when the session ends, and else only once they are final. */
  get running(): AnyObservation[] {
    return [...this.#live].flatMap((key) => {
      const report = this.#latest.get(key);
      return report?.state === "running" ? [report] : [];
    });
  }

  get runningCount(): number {
    let count = 0;
    for (const agent of this.agents.values()) count += agent.running;
    return count;
  }

  /** The requests of the branch in order. One that ran when its session ended was interrupted. */
  get requests(): AnyObservation[] {
    return [...this.#branch].map(([key, report]) => this.#shown(key, report));
  }

  get latest(): AnyObservation | undefined {
    const report = this.#branch.get(this.#newest ?? "");
    return report && this.#shown(this.#newest ?? "", report);
  }

  restore({ data }: Pick<CustomEntry, "data">, onBranch: boolean): void {
    const report = readObservation(data);
    if (!report) return;
    const key = keyOf(report);
    this.#knownOwners.add(ownerOf(report));
    this.#advance(this.#latest, key, report);
    if (!onBranch || !this.#advance(this.#branch, key, report)) return;
    this.#show(key, report);
  }

  /** Takes a report from an agent; false when it changed nothing. */
  receive(value: unknown, { sessionId, branch, save }: ReportedTo): boolean {
    const report = readObservation(value);
    if (!report || report.sessionId !== sessionId || !branch.has(report.anchorId)) return this.reject();
    const key = keyOf(report);
    const owner = ownerOf(report);
    const known = this.#latest.get(key);
    // Two transports can deliver the same report, and a slow one an old one.
    if (known && (report.sequence < known.sequence || sameObservation(known, report))) return false;
    if (known ? !this.#revises(key, known, report) : this.#isStranger(owner, report)) return this.reject();
    if (this.#retired.has(owner)) return this.reject();
    const entryType = report.version === 2 ? AGENT_EVENT_V2 : AGENT_EVENT;
    if (report.state !== "running" && !save(entryType, report)) return false;
    this.#knownOwners.add(owner);
    this.#liveOwners.add(owner);
    this.#live.add(key);
    this.#latest.set(key, report);
    this.#branch.set(key, report);
    this.#show(key, report);
    return true;
  }

  reject(): true {
    this.rejected++;
    this.version++;
    return true;
  }

  /** Background and swarm workers can outlive Pi and send new requests under the same name. */
  #isStranger(owner: string, report: AnyObservation): boolean {
    if (report.version === 2 && (report.mode === "background" || report.mode === "swarm")) return false;
    return this.#knownOwners.has(owner) && !this.#liveOwners.has(owner);
  }

  #revises(key: string, known: AnyObservation, report: AnyObservation): boolean {
    const open = known.state === "running" && this.#live.has(key) && this.#branch.has(key);
    return open && report.sequence > known.sequence && continues(known, report);
  }

  #advance(reports: Map<string, AnyObservation>, key: string, report: AnyObservation): boolean {
    const known = reports.get(key);
    const newer = !known || (known.state === "running" && report.sequence > known.sequence && continues(known, report));
    if (newer) reports.set(key, report);
    return newer;
  }

  #shown(key: string, report: AnyObservation): AnyObservation {
    return report.state === "running" && !this.#live.has(key) ? { ...report, state: "interrupted" } : report;
  }

  #show(key: string, report: AnyObservation): void {
    const owner = `${ownerOf(report)}\0${report.anchorId}`;
    const agent = this.agents.get(owner) ?? new AgentRequests(report);
    this.agents.set(owner, agent);
    if (agent.put(key, this.#shown(key, report), this.#catalog)) this.#newest = key;
    this.version++;
  }
}
