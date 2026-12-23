import type { Usage } from "@earendil-works/pi-ai";
import type { AcpPromptUsage } from "../acp/types.ts";
import { computeUsageCost } from "../models/pricing.ts";
import type { StepCostBreakdown } from "../models/types.ts";
import type { BilledTokens } from "../sessions/binding.ts";
import type { StepTelemetry } from "../telemetry/types.ts";

// AGY counts a turn's tokens twice, in its database and in the answer to the prompt; output includes the thoughts.

export const NO_TOKENS: BilledTokens = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 };

const NAMES = ["input", "output", "reasoning", "cacheRead", "cacheWrite"] as const;

const combined = (a: BilledTokens, b: BilledTokens, join: (a: number, b: number) => number): BilledTokens =>
  Object.fromEntries(NAMES.map((name) => [name, join(a[name], b[name])])) as unknown as BilledTokens;

export const plus = (a: BilledTokens, b: BilledTokens): BilledTokens => combined(a, b, (x, y) => x + y);
const minus = (a: BilledTokens, b: BilledTokens): BilledTokens => combined(a, b, (x, y) => Math.max(0, x - y));

const promptTokens = ({ input, cacheRead, cacheWrite }: BilledTokens): number => input + cacheRead + cacheWrite;
export const totalTokens = (tokens: BilledTokens): number => promptTokens(tokens) + tokens.output;

export function tokensOf(
  usage: Pick<Usage, "input" | "output" | "reasoning" | "cacheRead" | "cacheWrite">,
): BilledTokens {
  const { input, output, reasoning = 0, cacheRead, cacheWrite } = usage;
  return { input, output, reasoning, cacheRead, cacheWrite };
}

export function stepTokens(step: StepTelemetry): BilledTokens {
  const { inputTokens, outputTokens, reasoningTokens, cacheReadTokens, cacheWriteTokens } = step;
  return {
    input: inputTokens,
    output: Math.max(outputTokens, reasoningTokens),
    reasoning: reasoningTokens,
    cacheRead: cacheReadTokens,
    cacheWrite: cacheWriteTokens,
  };
}

export function reportedTokens(usage: AcpPromptUsage): BilledTokens {
  const { inputTokens, outputTokens, thoughtTokens = 0, cachedReadTokens = 0, cachedWriteTokens = 0 } = usage;
  return {
    input: inputTokens,
    output: Math.max(outputTokens, thoughtTokens),
    reasoning: thoughtTokens,
    cacheRead: cachedReadTokens,
    cacheWrite: cachedWriteTokens,
  };
}

/** Whether the steps hold all of a turn: they reach AGY's own count, less what earlier replies of the turn were billed. */
export function reachReported(
  steps: readonly StepTelemetry[],
  reported: AcpPromptUsage,
  billed: BilledTokens,
): boolean {
  const counted = steps.map(stepTokens).reduce(plus, NO_TOKENS);
  return totalTokens(counted) >= totalTokens(reportedTokens(reported)) - totalTokens(billed);
}

/** The steps an earlier bill covers, and its rest. Prompt tokens are one sum: the counts differ in what is cached. */
export function coveredByBill(
  steps: readonly StepTelemetry[],
  billed: BilledTokens,
): { covered: number; left: BilledTokens | undefined } {
  let [prompt, output] = [promptTokens(billed), billed.output];
  let covered = 0;
  for (const tokens of steps.map(stepTokens)) {
    if ((prompt <= 0 && output <= 0) || promptTokens(tokens) > prompt || tokens.output > output) break;
    prompt -= promptTokens(tokens);
    output -= tokens.output;
    covered++;
  }
  // A step that is not covered while something is left: the two counts disagree, and nothing more is taken for billed.
  const isUsedUp = (prompt <= 0 && output <= 0) || covered < steps.length;
  return { covered, left: isUsedUp ? undefined : { ...NO_TOKENS, input: prompt, output } };
}

type Costing = (tokens: Omit<BilledTokens, "reasoning">) => StepCostBreakdown;

/** The prompt tokens are together never more than the counts differ by, for they differ in what they take for cached. */
export function unbilledTokens(reported: AcpPromptUsage, billed: BilledTokens): BilledTokens {
  const all = reportedTokens(reported);
  const left = { ...minus(all, billed) };
  let excess = promptTokens(left) - Math.max(0, promptTokens(all) - promptTokens(billed));
  // AGY's database counts what is written to the cache as input, and its count of a turn can do so with what is read.
  for (const name of ["input", "cacheWrite", "cacheRead"] as const) {
    const taken = Math.min(excess, left[name]);
    left[name] -= taken;
    excess -= taken;
  }
  return { ...left, reasoning: Math.min(left.reasoning, left.output) };
}

export function withTokens(usage: Usage, tokens: BilledTokens, costOf: Costing): Usage {
  const [known, added] = [usage.cost, costOf(tokens)];
  return {
    ...usage,
    ...plus(tokensOf(usage), tokens),
    cost: {
      ...known,
      input: known.input + added.input,
      output: known.output + added.output,
      cacheRead: known.cacheRead + added.cacheRead,
      cacheWrite: known.cacheWrite + added.cacheWrite,
      total: known.total + added.total,
    },
  };
}

/** Tokens AGY counted for a turn without storing their step, as one more step after another. */
export function unstoredStep(tokens: BilledTokens, after: number, modelSlug: string): StepTelemetry {
  return {
    stepIdx: after + 1,
    modelEnum: 0,
    modelSlug,
    modelLabel: "",
    inputTokens: tokens.input,
    outputTokens: tokens.output,
    reasoningTokens: tokens.reasoning,
    cacheReadTokens: tokens.cacheRead,
    cacheWriteTokens: tokens.cacheWrite,
    totalTokens: totalTokens(tokens),
    contextLimit: 0,
    ttftMs: null,
    streamMs: null,
    startedAtMs: null,
    endedAtMs: null,
    cost: computeUsageCost(modelSlug, tokens),
  };
}

/** Cache writes, which only AGY's count names: the database has them as input. Writes earlier replies had stay there. */
export function withCacheWrites(
  usage: Usage,
  reported: AcpPromptUsage | undefined,
  billed: BilledTokens,
  costOf: Costing,
): Usage {
  const written = Math.max(0, (reported?.cachedWriteTokens ?? 0) - billed.cacheWrite);
  if (!reported || usage.cacheWrite || !written) return usage;
  const unbilledInput = Math.max(0, reported.inputTokens - billed.input);
  const isInInput = usage.input >= written && usage.input - written >= unbilledInput;
  const alreadyInput = isInInput ? 0 : Math.max(0, billed.input + usage.input - reported.inputTokens);
  const cacheWrite = Math.max(0, written - alreadyInput);
  if (!cacheWrite) return usage;
  const moved = isInInput ? cacheWrite : 0;
  const input = Math.max(0, usage.cost.input - costOf({ ...NO_TOKENS, input: moved }).input);
  const cost = { ...usage.cost, input, cacheWrite: costOf({ ...NO_TOKENS, cacheWrite }).cacheWrite };
  return {
    ...usage,
    input: usage.input - moved,
    cacheWrite,
    totalTokens: usage.totalTokens + cacheWrite - moved,
    cost: { ...cost, total: cost.input + cost.output + cost.cacheRead + cost.cacheWrite },
  };
}
