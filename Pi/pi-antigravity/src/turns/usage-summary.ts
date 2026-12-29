import type { Usage } from "@earendil-works/pi-ai";
import { MAX_USAGE_PARTS, type UsagePart } from "../kit/metrics/contract.ts";
import { canonicalResponseModelSlug } from "../models/pricing.ts";
import type { StepTelemetry } from "../telemetry/types.ts";
import { NO_TOKENS, plus, stepTokens } from "./billing.ts";

export interface ProviderTiming {
  ttftMs?: number;
  streamMs?: number;
}

const sumOf = (steps: readonly StepTelemetry[], count: (step: StepTelemetry) => number): number =>
  steps.reduce((sum, step) => sum + count(step), 0);

const rounded = (value: number, digits: number): number => Number(value.toFixed(digits));

/** The model that ran a step, by the id Pi knows it by. */
const modelOf = ({ modelSlug, modelLabel, modelEnum }: StepTelemetry): string =>
  canonicalResponseModelSlug(modelSlug, { modelLabel, modelEnum }) || modelSlug;

export function usageOf(steps: readonly StepTelemetry[]): Usage {
  const cost = (name: "input" | "output" | "cacheRead" | "cacheWrite" | "total"): number =>
    sumOf(steps, (step) => step.cost[name]);
  return {
    ...steps.map(stepTokens).reduce(plus, NO_TOKENS),
    // How full the context is after the last step, not a sum.
    totalTokens: steps.at(-1)?.totalTokens ?? 0,
    cost: {
      input: cost("input"),
      output: cost("output"),
      cacheRead: cost("cacheRead"),
      cacheWrite: cost("cacheWrite"),
      total: cost("total"),
      totalFromProvider: false,
    },
  };
}

/** The model that answered, when it is another one than Pi asked for. */
export function responseModel(steps: readonly StepTelemetry[], requested: string): string | undefined {
  const last = steps.at(-1);
  // AGY's number alone does not name a model for certain.
  const model = last?.modelSlug && modelOf(last);
  return model && model !== requested ? model : undefined;
}

/** How long AGY's requests took, without the time its tools ran in between. */
export function timingOf(steps: readonly StepTelemetry[]): { durationMs?: number; providerTiming?: ProviderTiming } {
  const durationMs = sumOf(steps, ({ ttftMs, streamMs, startedAtMs, endedAtMs }) => {
    if (ttftMs !== null || streamMs !== null) return (ttftMs ?? 0) + (streamMs ?? 0);
    return startedAtMs === null || endedAtMs === null ? 0 : Math.max(0, endedAtMs - startedAtMs);
  });
  const ttftMs = steps.map((step) => step.ttftMs ?? 0).find((ms) => ms > 0);
  const streamMs = sumOf(steps, (step) => step.streamMs ?? 0);
  const providerTiming = {
    ...(ttftMs ? { ttftMs: rounded(ttftMs, 3) } : {}),
    ...(streamMs ? { streamMs: rounded(streamMs, 3) } : {}),
  };
  return {
    ...(durationMs ? { durationMs: Math.round(durationMs) } : {}),
    ...(Object.keys(providerTiming).length ? { providerTiming } : {}),
  };
}

function partOf(steps: readonly StepTelemetry[], provider: string, model: string, role: string | null): UsagePart {
  return {
    provider,
    model,
    role,
    input: sumOf(steps, (step) => step.inputTokens),
    output: sumOf(steps, (step) => step.outputTokens),
    cacheRead: sumOf(steps, (step) => step.cacheReadTokens),
    cacheWrite: sumOf(steps, (step) => step.cacheWriteTokens),
    reasoning: sumOf(steps, (step) => Math.min(step.reasoningTokens, step.outputTokens)),
    costUsd: rounded(
      sumOf(steps, (step) => step.cost.total),
      9,
    ),
  };
}

/** The parts are exactly the usage: what the bill moved goes to the largest; parts that cannot add up are left out. */
export function usageParts(
  steps: readonly StepTelemetry[],
  usage: Usage,
  { planner, provider }: { readonly planner: string | undefined; readonly provider: string },
): UsagePart[] | undefined {
  const roleOf = ({ modelSlug }: StepTelemetry): string | null =>
    planner === undefined ? null : modelSlug === planner ? "planner" : "executor";
  if (!steps.every(modelOf)) return undefined;
  const groups = [...Map.groupBy(steps, (step) => `${modelOf(step)} ${roleOf(step)}`).values()];
  if (groups.length < 2 || groups.length > MAX_USAGE_PARTS) return undefined;
  const parts = groups.flatMap((group) => {
    const [first] = group;
    return first ? [partOf(group, provider, modelOf(first), roleOf(first))] : [];
  });
  const size = ({ input, output, cacheRead }: UsagePart): number => input + output + cacheRead;
  const largest = parts.reduce((a, b) => (size(b) > size(a) ? b : a));
  for (const kind of ["input", "output", "cacheRead", "cacheWrite"] as const) {
    largest[kind] += usage[kind] - parts.reduce((sum, part) => sum + part[kind], 0);
    if (largest[kind] < 0) return undefined;
  }
  return parts;
}
