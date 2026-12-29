import type { Theme } from "@earendil-works/pi-coding-agent";
import { agentRate } from "../contract/observation.ts";
import { clean, formatHit, formatRate, formatTime, formatTokens } from "../format.ts";
import { effectiveRate } from "../requests/throughput.ts";
import { formatCost } from "../usage/totals.ts";
import type { FooterState } from "./footer-state.ts";

type Color = Parameters<Theme["fg"]>[0];

/** A value with its symbol and name. The names stay in the background. */
function chip(theme: Theme, icon: string, label: string, value: string, color: Color = "accent"): string {
  return `${theme.fg(color, icon)} ${theme.fg("muted", label)} ${theme.fg("text", theme.bold(value))}`;
}

/** As Pi's own footer says it. */
export const BILLING = { plan: " (sub)", payg: " (payg)" } as const;

/** The model in use, and the one that answered last when that was another. */
export function modelName({ model, billing, thinking, request, latest }: FooterState): string {
  const used = clean(`${model}${billing ? BILLING[billing] : ""}${thinking ? ` · ${thinking}` : ""}`);
  const last = latest && `${latest.provider}/${latest.responseModel ?? latest.model}`;
  return !request && last && last !== model ? `${used} (last: ${clean(last)})` : used;
}

function failure({ run, request, latest }: FooterState): string {
  if (run?.aborted) return "aborted";
  const own = !run || latest?.run === run.run;
  const stop = !request && own ? latest?.stopReason : undefined;
  if (stop === "error" || stop === "aborted" || stop === "deferred") return stop;
  return run?.state === "interrupted" ? "incomplete" : "";
}

export function performance(state: FooterState): {
  ttft: string;
  rate: number | null;
  qualifier: "last" | "so far" | "";
  failure: string;
} {
  const { run, latest, request, retainedRate } = state;
  const waiting = request?.ttftMs === null ? request.responseMs : null;
  const rate = run ? run.effectiveTps : latest ? effectiveRate(latest) : null;
  const qualifier = rate === null ? (retainedRate !== null ? "last" : "") : run?.state === "running" ? "so far" : "";
  return {
    ttft: waiting !== null ? `… ${formatTime(waiting)}` : formatTime(request?.ttftMs ?? latest?.ttftMs ?? null),
    rate: rate ?? retainedRate,
    qualifier,
    failure: failure(state),
  };
}

/** The agent that reported last, with the figures its source can measure; a finished one without any says nothing. */
export function agentChip({ latestAgent: agent }: FooterState, theme: Theme): string[] {
  if (!agent) return [];
  const rate = agentRate(agent);
  const figures = [
    ...(agent.ttftMs === null ? [] : [`TTFT ${formatTime(agent.ttftMs)}`]),
    ...(rate === null ? [] : [`TPS ${formatRate(rate)}`]),
  ];
  if (!figures.length && agent.state === "complete") return [];
  const name = `AGENT ${clean(agent.source)}/${clean(agent.agentId)}`;
  return [chip(theme, "◇", name, [...figures, agent.state].join(" · "))];
}

export const note = (text: string): string => (text ? ` · ${text}` : "");
export function performanceChips(state: FooterState, theme: Theme, measured: ReturnType<typeof performance>): string[] {
  const { ttft, rate, qualifier, failure: failed } = measured;
  const observed = state.request?.liveTps;
  return [
    chip(theme, "◷", "TTFT", `${ttft} obs${note(failed)}`),
    chip(theme, "↯", "EFF TPS", formatRate(rate) + note(qualifier), "success"),
    ...(observed ? [chip(theme, "⋯", "OBS TPS", `≈${formatRate(observed)}`)] : []),
    ...agentChip(state, theme),
  ];
}

export function tokenChips({ totals }: FooterState, theme: Theme): string[] {
  return [chip(theme, "↗", "IN", formatTokens(totals.input)), chip(theme, "↙", "OUT", formatTokens(totals.output))];
}

/** How full the context will be once the provider counts what was added, which is when a warning is of use. */
export function contextRisk({ context }: FooterState): number {
  if (context?.tokens == null) return 0;
  return ((context.tokens + context.pending) / context.contextWindow) * 100;
}

export function riskColor(risk: number): Color {
  if (risk >= 90) return "error";
  return risk >= 70 ? "warning" : "accent";
}

/** With "≈" when no reply has counted the context and Pi only estimates it. */
export function contextShare({ context }: FooterState, digits: number): string {
  if (context?.percent == null) return "?%";
  const share = digits ? context.percent.toFixed(digits) : String(Number(context.percent.toFixed(1)));
  return `${context.basis === "estimated" ? "≈" : ""}${share}%`;
}

const BAR = 6;

function contextChip(state: FooterState, theme: Theme): string {
  const { context } = state;
  const color = riskColor(contextRisk(state));
  const filled = Math.max(0, Math.min(BAR, Math.round(((context?.percent ?? 0) / 100) * BAR)));
  const bar = context?.percent == null ? "·".repeat(BAR) : "━".repeat(filled) + "╌".repeat(BAR - filled);
  const estimated = context?.basis === "estimated" ? "≈" : "";
  const used = context?.tokens == null ? "?" : estimated + formatTokens(context.tokens);
  const window = context ? formatTokens(context.contextWindow) : "?";
  const pending = context?.pending ? ` +≈${formatTokens(context.pending)}` : "";
  const text = `${contextShare(state, 1)} · ${used}/${window}${pending}`;
  return `${theme.fg(color, "◫")} ${theme.fg("muted", "CTX")} ${theme.fg(color, bar)} ${theme.fg("text", theme.bold(text))}`;
}

const price = (value: number): string => (value < 0.0005 ? "$0" : "$" + value.toFixed(3));

export function costOf({ totals, agentTotals, unresolvedOverlap }: FooterState): string {
  const overlap = unresolvedOverlap ? " · overlap?" : "";
  const equivalentCost = (totals.equivalentCost ?? 0) + (agentTotals.equivalentCost ?? 0);
  if (equivalentCost) return formatCost({ cost: totals.cost + agentTotals.cost, equivalentCost }, price) + overlap;
  const agents = agentTotals.cost > 0 ? ` (+$${agentTotals.cost.toFixed(3)})` : "";
  return `$${totals.cost.toFixed(3)}${agents}${overlap}`;
}

export function usageChips(state: FooterState, theme: Theme): string[] {
  const { totals, cacheHit, quota } = state;
  const cache = `R ${formatTokens(totals.cacheRead)} · W ${formatTokens(totals.cacheWrite)} · HIT ${formatHit(cacheHit)}`;
  return [
    contextChip(state, theme),
    chip(theme, "◇", "COST", costOf(state)),
    chip(theme, "◈", "CACHE", cache),
    ...(quota ? [chip(theme, "◔", "QUOTA", quota)] : []),
  ];
}

export interface Status {
  readonly text: string;
  readonly warning: boolean;
  /** Nothing to see at the moment, so it is not shown. */
  readonly idle: boolean;
}

const WARNING = /\b(?:error|failed|failure|warning|aborted|unavailable)\b|[⚠✖]/i;
/** Problems first, then what the metrics and other extensions have to say. */
export function statuses({ recordingFailed, rejectedReports, activeAgents, statuses: others }: FooterState): Status[] {
  const say = (when: unknown, text: string, warning: boolean): Status[] =>
    when ? [{ text, warning, idle: false }] : [];
  const extensions = [...others]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => ({ key, text: clean(value) }))
    .filter(({ text }) => text)
    .map(({ key, text }) => ({ text, warning: WARNING.test(text), idle: key === "lsp" && text === "LSP: idle" }));
  const all = [
    ...say(recordingFailed, "Metrics could not be saved", true),
    ...say(rejectedReports, `Metrics: ${rejectedReports} agent events rejected`, true),
    ...say(activeAgents, `Agents: ${activeAgents} active requests`, false),
    ...extensions,
  ];
  return [...all.filter(({ warning }) => warning), ...all.filter(({ warning }) => !warning)];
}
