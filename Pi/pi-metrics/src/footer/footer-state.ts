import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ContextReading } from "../context/context-meter.ts";
import type { AnyObservation } from "../contract/observation.ts";
import type { MetricsEngine } from "../engine/engine.ts";
import { quotaChip } from "../quota/quota-text.ts";
import type { StoredRequest } from "../requests/record.ts";
import type { Measurement } from "../requests/request-meter.ts";
import type { RunRecord } from "../requests/run-record.ts";
import { isPlaceholder, isSubscription } from "../usage/billing.ts";
import { cacheHit, type Totals } from "../usage/totals.ts";

export interface FooterState {
  readonly cwd: string;
  readonly branch: string | null;
  readonly name: string | undefined;
  /** `provider/model`. */
  readonly model: string;
  readonly isSubscription: boolean;
  readonly thinking: string | undefined;
  /** The request that runs, the latest that ended, and the activity they belong to. */
  readonly request: Measurement | undefined;
  readonly latest: StoredRequest | undefined;
  readonly run: RunRecord | undefined;
  readonly retainedRate: number | null;
  readonly context: ContextReading | null;
  readonly cacheHit: number | null;
  readonly totals: Totals;
  /** What agents spent that Pi's totals miss, and whether some of it may be in them. */
  readonly agentTotals: Pick<Totals, "cost" | "equivalentCost">;
  readonly unresolvedOverlap: boolean;
  readonly latestAgent: AnyObservation | undefined;
  readonly activeAgents: number;
  readonly rejectedReports: number;
  readonly quota: string | undefined;
  readonly recordingFailed: boolean;
  readonly statuses: ReadonlyMap<string, string>;
  readonly collapsed: boolean;
}

/** What only Pi's footer knows. */
export type HostState = Pick<FooterState, "branch" | "statuses" | "collapsed">;

function latestHit({ latest, cache }: MetricsEngine["session"]["requests"]): number | null {
  const unstored = latest && !latest.messageEntryId && !isPlaceholder(latest) ? cacheHit(latest.usage) : null;
  return unstored ?? cache.latestHit;
}

export function footerState(engine: MetricsEngine, ctx: ExtensionContext, host: HostState): FooterState {
  const { usage, requests, agents, meter, quota } = engine.session;
  const { model } = ctx;
  const { observations } = agents;
  const limits = quota.groupFor(model?.provider, model?.id);
  return {
    ...host,
    cwd: ctx.cwd,
    name: engine.sessionName,
    model: model ? `${model.provider}/${model.id}` : "no model",
    isSubscription: model !== undefined && isSubscription(model, ctx.modelRegistry),
    thinking: ctx.thinkingLevel,
    request: engine.live.request,
    latest: requests.latest,
    run: engine.live.run ?? requests.latestRun,
    retainedRate: requests.retainedRate,
    context: meter.reading,
    cacheHit: latestHit(requests),
    totals: usage.native,
    agentTotals: agents.unattributed,
    unresolvedOverlap: agents.unresolvedOverlap,
    latestAgent: observations.latest,
    activeAgents: engine.session.activeAgents,
    rejectedReports: observations.rejected,
    quota: limits && quotaChip(limits),
    recordingFailed: engine.recordingFailed,
  };
}
