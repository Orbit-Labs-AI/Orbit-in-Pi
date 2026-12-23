import { computeUsageCost, resolveModelMetadata } from "../models/pricing.ts";
import type { Generation, Generations } from "./generations.ts";
import { blob, decode, type ProtoMessage } from "./protobuf.ts";
import { STEP, isRequest } from "./rows.ts";
import type { SqliteRow } from "./sqlite.ts";
import type { StepTelemetry } from "./types.ts";

/** A step that seems to have taken longer has a clock that jumped. */
const MAX_SPAN_MS = 3_600_000;

function span(start: number | null, end: number | null): number | null {
  if (start === null || end === null) return null;
  return end >= start && end - start < MAX_SPAN_MS ? end - start : null;
}

type Tokens = Pick<StepTelemetry, "inputTokens" | "outputTokens" | "reasoningTokens" | "cacheReadTokens">;

function tokensOf(usage: ProtoMessage): Tokens {
  const count = (field: number): number => Math.max(0, usage.number(field) ?? 0);
  const [reasoning, visible] = [count(9), count(10)];
  const outputTokens = count(3) || reasoning + visible;
  return {
    inputTokens: count(2),
    outputTokens,
    reasoningTokens: Math.min(reasoning, outputTokens),
    cacheReadTokens: count(5),
  };
}

function timesOf(
  metadata: ProtoMessage,
  generation: Generation | undefined,
): Pick<StepTelemetry, "startedAtMs" | "endedAtMs" | "ttftMs" | "streamMs"> {
  // A moment of zero is one AGY has not reached.
  const [started, first, ended, finished] = [1, 6, 7, 8].map((field) => metadata.milliseconds(field) || null);
  const end = ended ?? finished ?? null;
  return {
    startedAtMs: started ?? null,
    endedAtMs: end,
    ttftMs: generation?.ttftMs ?? span(started ?? null, first ?? null),
    streamMs: generation?.streamMs ?? span(first ?? null, end),
  };
}

/** Reads the steps of a conversation in order; what one costs depends on the ones before it. */
export class StepReader {
  readonly #generations: Generations;
  readonly #cached: Map<string, number>;
  #answers: number;

  constructor(generations: Generations, cached = new Map<string, number>(), answers = 0) {
    this.#generations = generations;
    this.#cached = cached;
    this.#answers = answers;
  }

  /** A reader that goes on from here and leaves this one where it is. */
  fork(): StepReader {
    return new StepReader(this.#generations, new Map(this.#cached), this.#answers);
  }

  read(row: SqliteRow): StepTelemetry | undefined {
    const bytes = blob(row.metadata);
    if (!isRequest(row) || !bytes || typeof row.idx !== "number") return undefined;
    const isCompaction = row.step_type === STEP.compaction;
    const metadata = decode(bytes);
    const usage = metadata.message(9);
    const generation = this.#generations.of(usage.text(7), isCompaction ? undefined : this.#answers++);
    const tokens = tokensOf(usage);
    if (!tokens.inputTokens && !tokens.outputTokens && !tokens.cacheReadTokens) return undefined;
    const times = timesOf(metadata, generation);
    const model = {
      modelEnum: usage.number(1) || generation?.modelEnum || 0,
      modelSlug: generation?.modelSlug ?? "",
      modelLabel: generation?.modelLabel ?? "",
    };
    return {
      stepIdx: row.idx,
      ...(isCompaction ? { isCompaction } : {}),
      ...model,
      ...tokens,
      cacheWriteTokens: 0,
      totalTokens: tokens.inputTokens + tokens.outputTokens + tokens.cacheReadTokens,
      contextLimit: generation?.contextLimit ?? 0,
      ...times,
      cost: this.#cost(model, tokens, times.startedAtMs ?? Date.now()),
    };
  }

  /** The database counts tokens written to the cache as input. They show in what the next step reads from it. */
  #cost(
    { modelEnum, modelSlug, modelLabel }: Pick<StepTelemetry, "modelEnum" | "modelSlug" | "modelLabel">,
    { inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead }: Tokens,
    nowMs: number,
  ): StepTelemetry["cost"] {
    const { id, pricing } = resolveModelMetadata(modelSlug, { modelLabel, modelEnum, nowMs });
    const key = modelEnum ? String(modelEnum) : (id ?? modelSlug);
    const inferredCacheWrite = Math.max(0, cacheRead - (this.#cached.get(key) ?? 0));
    this.#cached.set(key, cacheRead);
    return computeUsageCost(modelSlug, { input, output, cacheRead, inferredCacheWrite }, { pricing });
  }
}

export function stepsAfter(steps: readonly StepTelemetry[], stepIdx: number): StepTelemetry[] {
  const from = steps.findLastIndex((step) => step.stepIdx <= stepIdx) + 1;
  return steps.slice(from);
}

/** The steps before the first one AGY is still writing: who read further would never learn that one's last numbers. */
export function finalSteps(steps: readonly StepTelemetry[]): StepTelemetry[] {
  const open = steps.findIndex(({ unfinished }) => unfinished);
  return open < 0 ? [...steps] : steps.slice(0, open);
}
