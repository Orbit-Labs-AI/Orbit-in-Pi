import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { MetricsEngine } from "../engine/engine.ts";
import { formatHit, formatRate, formatTime } from "../format.ts";
import { quotaDetails } from "../quota/quota-text.ts";
import { equivalentNote, type Totals } from "../usage/totals.ts";
import { agentDetails, NATIVE_NOTE, OVERLAP_NOTE, translatorDetails } from "./details.ts";

const money = (cost: number): string => `$${Number(cost.toFixed(6))}`;

const cost = (totals: Pick<Totals, "cost" | "equivalentCost">): string => money(totals.cost) + equivalentNote(totals);

function usageLine(engine: MetricsEngine, agents: string): string {
  const { usage, requests } = engine.session;
  const { native } = usage;
  return [
    `IN ${native.input}`,
    `OUT ${native.output}`,
    `CACHE R ${native.cacheRead} W ${native.cacheWrite}`,
    `COST ${cost(native)}${agents}`,
    `HIT ${formatHit(requests.cache.latestHit)}`,
  ].join(" · ");
}

/** What `/metrics` shows of the active branch. */
export function branchSummary(engine: MetricsEngine, ctx: ExtensionContext): string {
  engine.sync(ctx);
  const { requests, agents, quota, translator } = engine.session;
  const { count, runCount, runTtft, ttft, covered, errors } = requests;
  const { unattributed } = agents;
  const failed = [...errors].sort(([a], [b]) => a - b).map(([status, times]) => `${status} × ${times}`);
  const besides = unattributed.cost
    ? ` · GRAND ${cost(engine.grandTotals)} (+${cost(unattributed)} unattributed child)`
    : "";
  return [
    `Pi Metrics · active branch: ${count} recorded requests · ${runCount} activities`,
    `Mean activity TTFT(obs) ${formatTime(runTtft.value)} · mean request TTFT(obs) ${formatTime(ttft.value)}`,
    `Effective TPS ${formatRate(covered.rate)} · usage/duration coverage ${covered.requests}/${count} requests`,
    "Effective TPS estimates decode speed: output decoded in the stream window / first-observed-token-to-completion time; TTFT and tool time are excluded.",
    "Reasoning decoded before the first visible token belongs to TTFT and does not count; buffering can still skew this estimate. Not exact server decode speed.",
    "OBS TPS ≈ streamed characters / 4, rolling 2s; unstreamed thinking cannot be estimated live.",
    "Per-request, activity, tool timing and all sampled observations are session metadata. Missing reasoning breakdown is not zero.",
    "Historical rates are recomputed from observed stream time where available; schema 1 activity TTFT is unavailable. Session token/cost totals include all branches.",
    ...(failed.length ? [`Observed provider HTTP errors (attempts, not failed turns): ${failed.join(", ")}`] : []),
    "",
    "Native usage · whole session (all branches)",
    usageLine(engine, besides),
    ...(agents.unresolvedOverlap ? [OVERLAP_NOTE] : []),
    NATIVE_NOTE,
    ...(quota.views.length ? ["", ...quotaDetails(quota)] : []),
    "",
    ...translatorDetails(translator),
    "",
    ...agentDetails(agents),
  ].join("\n");
}

export function runSummary(engine: MetricsEngine, ctx: ExtensionContext): string {
  engine.sync(ctx);
  const { requests, agents } = engine.session;
  const { count, ttft, covered } = requests;
  const { unattributed } = agents;
  const lines = [
    `Pi Metrics · ${count} requests · mean TTFT(obs) ${formatTime(ttft.value)} · EFF TPS ${formatRate(covered.rate)}`,
    usageLine(engine, unattributed.cost ? ` (+${cost(unattributed)} child agents)` : ""),
    ...(agents.unresolvedOverlap
      ? ["Unresolved overlap: child usage may already be in native costs and is not added."]
      : []),
  ];
  return `${lines.join("\n")}\n`;
}
