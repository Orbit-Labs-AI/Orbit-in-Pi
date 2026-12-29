import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Agents } from "../agents/agents.ts";
import type { AgentRequests } from "../agents/observation-ledger.ts";
import type { ToolChild } from "../agents/tool-children.ts";
import { agentRate } from "../contract/observation.ts";
import type { MetricsEngine } from "../engine/engine.ts";
import type { SessionMetrics } from "../engine/session-metrics.ts";
import { footerState, type FooterState, type HostState } from "../footer/footer-state.ts";
import { modelName, performance, statuses, contextShare } from "../footer/footer-values.ts";
import { clean, formatRate, formatTime, formatHit } from "../format.ts";
import { lazy } from "../kit/lazy.ts";
import type { AnyObservation } from "../kit/metrics/contract.ts";
import { quotaDetails } from "../quota/quota-text.ts";
import { isPlanPrice } from "../usage/billing.ts";
import { formatCost } from "../usage/totals.ts";
import type { Figure, Report } from "./reader.ts";

const NATIVE_NOTE =
  "Native totals update as Pi records usage, including child usage from top-level tool reports. The details break down that usage without counting it again.";
export const OVERLAP_NOTE =
  "Unresolved overlap: child usage may already be in native costs. These children are not added to GRAND.";

function requestDetail(report: AnyObservation): string {
  const { source, agentId, requestId, provider, model, state, stopReason, toolCallId, sequence } = report;
  const { outputTokens, reasoningTokens, timingBasis, sessionId, anchorId } = report;
  const name = [source, agentId, requestId].join("/");
  return [
    `${name} · ${provider ?? "?"}/${model ?? "?"} · ${state}/${stopReason ?? "pending"} · TTFT(obs) ${formatTime(report.ttftMs)} · EFF TPS ${formatRate(agentRate(report))}`,
    `  response ${formatTime(report.responseMs)} · elapsed ${formatTime(report.elapsedMs)} · output ${outputTokens ?? "?"} · reasoning subset ${reasoningTokens ?? "?"} · ${timingBasis} · seq ${sequence}`,
    `  target ${sessionId}/${anchorId} · tool ${toolCallId ?? "none"}`,
  ].join("\n");
}

function childDetails(child: ToolChild): string {
  const {
    toolCallId,
    slot,
    label,
    provider,
    model,
    exitCode,
    turns,
    status,
    tokens,
    costFromProvider,
    toolResultEntryId,
  } = child;
  const { input, output, cacheRead, cacheWrite, cost } = tokens;
  const equivalentCost = !costFromProvider && provider && isPlanPrice({ provider }) ? cost : 0;
  return [
    `${toolCallId}[${child.resultSlot ?? slot}]`,
    status,
    label,
    [provider, model].filter(Boolean).join("/") || "?",
    `exit ${exitCode ?? "?"}`,
    `turns ${turns}`,
    `IN ${input}`,
    `OUT ${output}`,
    `CACHE R ${cacheRead} W ${cacheWrite}`,
    `COST ${cost || costFromProvider ? formatCost({ cost, equivalentCost }) : "?"}`,
    toolResultEntryId ? `entry ${toolResultEntryId}` : "nested tool",
  ].join(" · ");
}

function agentLine({ source, agentId, last, rate, covered, count, running }: AgentRequests): string {
  const ttft = formatTime(last?.ttftMs ?? null);
  return `${source}/${agentId}: latest request TTFT(obs) ${ttft} · covered EFF TPS ${formatRate(rate)} · coverage ${covered}/${count} · ${running} active`;
}

/** What other agents reported, apart from the totals and rates of Pi itself, which it is no part of. */
function agentDetails({ observations, tools }: Agents): string[] {
  const { agents, requests, rejected } = observations;
  return [
    "Other agents · active branch · opt-in request observations",
    ...[...agents.values()].map(agentLine),
    ...requests.map(requestDetail),
    ...(requests.length ? [] : ["No instrumented agent requests. Parent tool duration cannot supply child TTFT/TPS."]),
    "Subagent tool reports · breakdown only · usage only, no observed TTFT/TPS; no parent request coverage",
    "Native totals already include child usage from top-level tool reports. Details are never added again. Usage reported only in the details may be missing from native totals.",
    ...tools.children.filter((child) => child.toolName === "subagent").map(childDetails),
    `Rejected agent events since restore: ${rejected}. Pending history restores as interrupted.`,
  ];
}

const display = lazy(() => import("./reader.ts"), "tui");

function figure(name: string, value: number | string): Figure {
  return { name, value: String(value) };
}

/** The same figures in a reader and in a plain-text client. */
export function footerDetails(state: FooterState, session: SessionMetrics): Report {
  const { cwd, branch, name, unresolvedOverlap, totals, agentTotals, context, request } = state;
  const { ttft, rate, qualifier, failure } = performance(state);
  const fresh = context?.pending;
  const estimates = context?.basis === "estimated";
  return [
    {
      title: "Performance",
      facts: [
        figure("TTFT", ttft),
        figure("EFF TPS", formatRate(rate)),
        ...(request?.liveTps ? [figure("OBS TPS", "≈" + formatRate(request.liveTps))] : []),
      ],
    },
    ...(failure ? [failure] : []),
    ...(qualifier ? [qualifier === "last" ? "Last measured rate." : "Rate so far."] : []),
    "Model: " + modelName(state),
    "",
    {
      title: "Context",
      facts: [
        figure("CTX", contextShare(state, 1)),
        figure("Used", context?.tokens == null ? "?" : (estimates ? "≈" : "") + context.tokens),
        ...(fresh ? [figure("Pending", "≈" + fresh)] : []),
        figure("Window", context?.contextWindow ?? "?"),
        figure("Cache HIT", formatHit(state.cacheHit)),
      ],
    },
    ...(estimates || fresh ? ["≈ marks Pi’s estimate of text the provider has not counted yet."] : []),
    "",
    {
      title: "Native usage",
      facts: [
        figure("↗ IN", totals.input),
        figure("↙ OUT", totals.output),
        figure("CACHE R", totals.cacheRead),
        figure("CACHE W", totals.cacheWrite),
        figure("COST", formatCost(totals)),
        ...(agentTotals.cost ? [figure("Other agents", formatCost(agentTotals))] : []),
      ],
    },
    "Whole session, all branches.",
    ...(unresolvedOverlap ? [OVERLAP_NOTE] : []),
    NATIVE_NOTE,
    "",
    "Location",
    clean(cwd),
    `Branch: ${branch ? clean(branch) : "unavailable"}`,
    ...(name ? [`Session: ${clean(name)}`] : []),
    ...(session.quota.views.length ? ["", ...quotaDetails(session.quota)] : []),
    "",
    ...agentDetails(session.agents),
    "",
    "Extension statuses",
    ...statuses(state).map(({ text, idle }) => text + (idle ? " (hidden when idle)" : "")),
  ];
}

export function reportText(report: Report): string {
  return report
    .flatMap((section) =>
      typeof section === "string"
        ? [section]
        : [section.title, ...section.facts.map(({ name, value }) => name + " " + value)],
    )
    .join("\n");
}

export async function showDetails(
  engine: MetricsEngine,
  ctx: ExtensionContext,
  host: HostState | undefined,
): Promise<void> {
  engine.sync(ctx);
  const state = footerState(engine, ctx, host ?? { branch: null, statuses: new Map(), collapsed: false });
  const report = [
    ...footerDetails(state, engine.session),
    ...(host ? [] : ["Footer is disabled or replaced; Git branch and extension statuses are unavailable."]),
  ];
  if (ctx.mode !== "tui") return ctx.ui.notify(reportText(report), "info");
  await (await display()).readReport(ctx.ui, report);
}
