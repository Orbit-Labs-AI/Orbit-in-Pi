import type { AgentMode, AnyObservation } from "../kit/metrics/contract.ts";
import { perSecond } from "../numbers.ts";

/** The ways an agent runs, with the names they are listed under and in that order. */
export const MODE_LABELS = {
  main: "Main",
  workflow: "Workflow",
  ultra: "Ultra",
  swarm: "Swarm",
  boost: "Boost",
  teamwork: "Teamwork",
  orchestrator: "Orchestrator",
  subagent: "Subagents",
  codemode: "Codemode",
  background: "Background",
  translator: "Translator",
} as const satisfies Record<AgentMode, string>;

/** The first pattern that a tool's name, a usage kind or a source fits decides its mode. */
const MODE_PATTERNS: readonly (readonly [AgentMode, RegExp])[] = [
  ["main", /^main$/],
  ["workflow", /workflow|^(?:dag|pipeline)$|_flow$/],
  ["ultra", /^ultra(?:$|[_-])|ultraplan/],
  ["swarm", /swarm|^hive$/],
  ["boost", /^boost(?:$|[_-])|_boost$/],
  ["teamwork", /teamwork|teammate|^team(?:$|[_-])/],
  ["orchestrator", /orchestrat|workbench|^(?:coordinator|dispatcher)$/],
  ["codemode", /codemode|^models\./],
  ["translator", /translator/],
  ["background", /background|^task_|^bg$/],
  ["subagent", /subagent|spawn_agent|^(?:single|parallel|chain|agent|delegate|mcp__exa__agent_run)$/],
];

export function namedMode(name: string | null | undefined): AgentMode | undefined {
  const hint = name?.trim().toLowerCase();
  return hint ? MODE_PATTERNS.find(([, pattern]) => pattern.test(hint))?.[0] : undefined;
}

export function modeOf(name: string | null | undefined, fallback: AgentMode = "subagent"): AgentMode {
  return namedMode(name) ?? fallback;
}

export function sameObservation(a: AnyObservation, b: AnyObservation): boolean {
  const [left, right] = [a, b] as unknown as Readonly<Record<string, unknown>>[];
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((key) => left?.[key] === right?.[key]);
}

/** How a reply ends that is whole. */
export const COMPLETE_STOPS: ReadonlySet<unknown> = new Set(["stop", "length", "toolUse"]);

/** Without arrival times for individual pieces we need a longer stream to dilute a buffered start. */
export const MIN_UNSPLIT_MS = 2000;

export function decodedStream(report: AnyObservation): { tokens: number; ms: number } | undefined {
  const { outputTokens, reasoningTokens, ttftMs, responseMs } = report;
  if (report.state !== "complete" || !COMPLETE_STOPS.has(report.stopReason)) return undefined;
  if (outputTokens === null || ttftMs === null || responseMs === null || responseMs - ttftMs < MIN_UNSPLIT_MS)
    return undefined;
  const hidden = report.hiddenReasoningTokens ?? (report.reasoningStreamed === false ? (reasoningTokens ?? 0) : 0);
  const tokens = outputTokens - hidden;
  return tokens > 0 ? { tokens, ms: responseMs - ttftMs } : undefined;
}

export function agentRate(report: AnyObservation): number | null {
  const stream = decodedStream(report);
  return stream ? perSecond(stream.tokens, stream.ms) : null;
}
