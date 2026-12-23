import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Agents } from "../agents/agents.ts";
import type { AgentRequests } from "../agents/observation-ledger.ts";
import type { Delegation } from "../agents/stored-children.ts";
import { agentRate, type AnyObservation } from "../contract/observation.ts";
import type { SessionMetrics } from "../engine/session-metrics.ts";
import type { FooterState } from "../footer/footer-state.ts";
import { modelName, performanceChips, statuses, tokenChips, usageChips } from "../footer/footer-values.ts";
import { clean, formatRate, formatTime } from "../format.ts";
import { quotaDetails } from "../quota/quota-text.ts";
import type { TranslatorGroup, TranslatorLedger } from "../translator/translator-ledger.ts";
import { isPlanPrice } from "../usage/billing.ts";

export const NATIVE_NOTE =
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

function delegationDetails({ toolCallId, toolResultEntryId, mode, results }: Delegation): string[] {
  return results.map((result) => {
    const { slot, agent, model, exitCode, turns, input, output, cacheRead, cacheWrite, cost, costFromProvider } =
      result;
    const provider = model?.includes("/") ? model.split("/")[0] : undefined;
    const note = !costFromProvider && isPlanPrice({ provider }) ? " API-eq" : "";
    return [
      `${toolCallId}[${slot}]`,
      mode,
      agent,
      model ?? "?",
      `exit ${exitCode ?? "?"}`,
      `turns ${turns ?? "?"}`,
      `IN ${input ?? "?"}`,
      `OUT ${output ?? "?"}`,
      `CACHE R ${cacheRead ?? "?"} W ${cacheWrite ?? "?"}`,
      `COST ${cost === null ? "?" : `$${cost}${note}`}`,
      `entry ${toolResultEntryId}`,
    ].join(" · ");
  });
}

function agentLine({ source, agentId, last, rate, covered, count, running }: AgentRequests): string {
  const ttft = formatTime(last?.ttftMs ?? null);
  return `${source}/${agentId}: latest request TTFT(obs) ${ttft} · covered EFF TPS ${formatRate(rate)} · coverage ${covered}/${count} · ${running} active`;
}

/** What other agents reported, apart from the totals and rates of Pi itself, which it is no part of. */
export function agentDetails({ observations, delegations }: Agents): string[] {
  const { agents, requests, rejected } = observations;
  return [
    "Other agents · active branch · opt-in request observations",
    ...[...agents.values()].map(agentLine),
    ...requests.map(requestDetail),
    ...(requests.length ? [] : ["No instrumented agent requests. Parent tool duration cannot supply child TTFT/TPS."]),
    "Subagent tool reports · breakdown only · usage only, no observed TTFT/TPS; no parent request coverage",
    "Native totals already include child usage from top-level tool reports. Details are never added again. Usage reported only in the details may be missing from native totals.",
    ...delegations.flatMap(delegationDetails),
    `Rejected agent events since restore: ${rejected}. Pending history restores as interrupted.`,
  ];
}

function reported({ totals, reported: count }: Pick<TranslatorGroup, "totals" | "reported">): string {
  if (!totals) return count ? "Reported totals unavailable (numeric range exceeded)." : "Usage unreported — not free.";
  const { input, output, cacheRead, cacheWrite, cost } = totals;
  return `IN ${input} · OUT ${output} · CACHE R ${cacheRead} W ${cacheWrite} · COST $${cost}`;
}

function translatorLine(group: TranslatorGroup): string {
  const { provider, model, direction, status, attempts, reported: count, unreported } = group;
  return `${clean(provider)}/${clean(model)} · ${direction} · ${clean(status)} · attempts ${attempts} (${count} reported, ${unreported} unreported) · ${reported(group)}`;
}

export function translatorDetails({ summary, groups }: TranslatorLedger): string[] {
  const { attempts, reported: count, unreported, invalid, duplicates, conflicts } = summary;
  return [
    "Translator reported usage · whole session (all branches) · separate from native totals",
    ...(attempts
      ? [
          `Recorded attempts: ${attempts} · reported ${count} · unreported ${unreported}`,
          `Reported subtotal only: ${reported(summary)}`,
          ...groups.map(translatorLine),
        ]
      : [
          "Unavailable — no valid receipts in this session. Reporting starts after a receipt-capable Translator upgrade; earlier usage is not backfilled.",
        ]),
    ...(invalid || duplicates || conflicts
      ? [
          `Ignored receipts: ${invalid} malformed · ${duplicates} duplicate · ${conflicts} conflicting request IDs (excluded).`,
        ]
      : []),
    "Only receipts present in this session are counted; child translation may not reach the parent. No combined total is shown.",
    "Unreported or missing usage is not free; reported zero costs are not proof of free requests. Legacy Translator outcome aggregates are ignored.",
  ];
}

/** What `/metrics details` shows: everything of the footer, also what did not fit. */
export function footerDetails(state: FooterState, theme: Theme, session: SessionMetrics): string {
  const { cwd, branch, name, unresolvedOverlap } = state;
  return [
    "Location",
    clean(cwd),
    `Branch: ${branch ? clean(branch) : "unavailable"}`,
    ...(name ? [`Session: ${clean(name)}`] : []),
    "",
    "Model",
    modelName(state),
    "",
    "Performance · current activity",
    ...performanceChips(state, theme).map(clean),
    "",
    "Native usage · whole session (all branches)",
    ...tokenChips(state, theme).map(clean),
    ...usageChips(state, theme).map(clean),
    ...(unresolvedOverlap ? [OVERLAP_NOTE] : []),
    "CTX and cache HIT follow the current branch; usage/cost are stored reported totals, not live stream estimates.",
    "CTX counts what the provider reported: the last response's usage, or the running request's as it streams. +≈N is Pi's characters/4 estimate of messages the provider has not counted yet; ≈ marks a CTX that no response has counted.",
    NATIVE_NOTE,
    "",
    ...quotaDetails(session.quota),
    "",
    ...translatorDetails(session.translator),
    "",
    ...agentDetails(session.agents),
    "",
    "Extension statuses · includes known idle states",
    ...statuses(state).map(({ text, idle }) => text + (idle ? " (hidden when idle)" : "")),
  ].join("\n");
}
