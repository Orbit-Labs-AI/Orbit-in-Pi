import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { MetricsEngine } from "../engine/engine.ts";
import { formatHit, formatRate, formatTime } from "../format.ts";
import { quotaDetails } from "../quota/quota-text.ts";
import { formatCost } from "../usage/totals.ts";
import { OVERLAP_NOTE } from "./details.ts";

function usageLine(engine: MetricsEngine): string {
  const {
    usage,
    requests,
    agents: { unattributed },
  } = engine.session;
  const { native } = usage;
  return [
    `IN ${native.input}`,
    `OUT ${native.output}`,
    `CACHE R ${native.cacheRead} W ${native.cacheWrite}`,
    `COST ${formatCost(native)}`,
    ...(unattributed.cost
      ? [`Other agents ${formatCost(unattributed)}`, `GRAND ${formatCost(engine.grandTotals)}`]
      : []),
    `HIT ${formatHit(requests.cache.latestHit)}`,
  ].join(" · ");
}

/** What `/metrics` shows of the active branch. */
export function branchSummary(engine: MetricsEngine, ctx: ExtensionContext): string {
  engine.sync(ctx);
  const { requests, agents, quota } = engine.session;
  const { count, runCount, runTtft, ttft, covered, errors } = requests;
  const failed = [...errors].sort(([a], [b]) => a - b).map(([status, times]) => `${status} × ${times}`);
  return [
    `Pi Metrics · active branch: ${count} recorded requests · ${runCount} activities`,
    `Mean activity TTFT(obs) ${formatTime(runTtft.value)} · mean request TTFT(obs) ${formatTime(ttft.value)}`,
    `Effective TPS ${formatRate(covered.rate)} · usage/duration coverage ${covered.requests}/${count} requests`,
    "Estimated after the opening burst. TTFT and tool time are excluded.",
    ...(failed.length ? [`Observed provider HTTP errors (attempts, not failed turns): ${failed.join(", ")}`] : []),
    "",
    "Native usage · whole session (all branches)",
    usageLine(engine),
    ...(agents.unresolvedOverlap ? [OVERLAP_NOTE] : []),
    ...(quota.views.length ? ["", ...quotaDetails(quota)] : []),
    "See /metrics details for agent requests, quotas and extension statuses.",
  ].join("\n");
}

export function runSummary(engine: MetricsEngine, ctx: ExtensionContext): string {
  engine.sync(ctx);
  const { requests, agents } = engine.session;
  const { count, ttft, covered } = requests;
  const lines = [
    `Pi Metrics · ${count} requests · mean TTFT(obs) ${formatTime(ttft.value)} · EFF TPS ${formatRate(covered.rate)}`,
    usageLine(engine),
    ...(agents.unresolvedOverlap
      ? ["Unresolved overlap: child usage may already be in native costs and is not added."]
      : []),
  ];
  return `${lines.join("\n")}\n`;
}
