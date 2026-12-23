import type { Usage } from "@earendil-works/pi-ai";
import { clipMiddle, prettyJson, preview } from "../content.ts";
import { holds } from "../contract/shape.ts";
import { isRecord, type JsonRecord } from "../kit/json.ts";
import { amount, isAmount, isCount } from "../numbers.ts";
import type { CodemodeInspection } from "../protocol/inspection.ts";
import type { CodemodeExecutionSummary, CodemodeModelUsageTokens, CodemodeSpanSummary } from "../protocol/snapshot.ts";
import { contextTokens, emptyTotals, type Totals } from "../usage/totals.ts";

/** Characters kept of a call's arguments, its result and the script; the transcript has all of them. */
const MAX_ARGUMENTS = 4096;
const MAX_RESULT = 500;
const MAX_SCRIPT = 16_384;
const MODEL_CALL = "models.";

type SpanStatus = CodemodeSpanSummary["status"];

interface Span extends CodemodeSpanSummary {
  argsText: string | null;
  resultPreview: string | null;
}

/** A codemode result as the session stores it. */
export interface ScriptResult {
  readonly toolCallId: string;
  readonly timestamp?: number;
  readonly details?: unknown;
  readonly usage?: Usage;
  readonly isError?: boolean;
  readonly nestedCalls?: { readonly calls?: unknown };
}

/** What a script's end leaves in the session: Pi adds the usage of its tools to that of its models later. */
export interface ScriptSummary {
  readonly callId: string;
  /** What the models it called itself used; undefined in summaries that did not keep them apart. */
  readonly modelUsageTokens: CodemodeModelUsageTokens | null | undefined;
  /** Start, end, cost and tokens of each call, in the order the result lists them. */
  readonly spanTimings: readonly unknown[];
  readonly wallMs?: number;
  readonly totalWorkMs?: number;
  readonly peakConcurrency?: number;
  readonly toolCount?: number;
  readonly modelCallCount?: number;
  readonly costUsd: number | null;
  readonly status?: string;
}

function readTokens(raw: unknown): CodemodeModelUsageTokens | null | undefined {
  if (raw === null) return null;
  const counts = { input: isCount, output: isCount, cacheRead: isCount, cacheWrite: isCount, totalTokens: isCount };
  if (!isRecord(raw) || !holds(raw, counts)) return undefined;
  const { input, output, cacheRead, cacheWrite, totalTokens } = raw as unknown as CodemodeModelUsageTokens;
  return { input, output, cacheRead, cacheWrite, totalTokens };
}

const amountOf = (value: unknown): number | undefined => (isAmount(value) ? value : undefined);

/** The summary a trace entry carries. */
export function readSummary(trace: JsonRecord): ScriptSummary | undefined {
  const { callId, modelUsageTokens, spanTimings, wallMs, totalWorkMs, peakConcurrency, costUsd, status } = trace;
  if (typeof callId !== "string") return undefined;
  const numbers = {
    wallMs: amountOf(wallMs),
    totalWorkMs: amountOf(totalWorkMs),
    peakConcurrency: amountOf(peakConcurrency) || undefined,
  };
  const known = Object.fromEntries(Object.entries(numbers).filter(([, value]) => value !== undefined));
  return {
    callId,
    modelUsageTokens: readTokens(modelUsageTokens),
    spanTimings: Array.isArray(spanTimings) ? spanTimings : [],
    ...known,
    costUsd: amountOf(costUsd) ?? null,
    ...(typeof status === "string" ? { status } : {}),
  };
}

function usedTokens(usage: Usage | undefined): CodemodeModelUsageTokens | null {
  const totalTokens = contextTokens(usage);
  if (!usage || !totalTokens) return null;
  const { input, output, cacheRead, cacheWrite } = usage;
  return {
    input: amount(input),
    output: amount(output),
    cacheRead: amount(cacheRead),
    cacheWrite: amount(cacheWrite),
    totalTokens,
  };
}

function callsIn(details: unknown, nested?: ScriptResult["nestedCalls"]): unknown[] {
  const lists = [isRecord(details) ? details.calls : undefined, nested?.calls];
  return lists.find(Array.isArray) ?? [];
}

const textOf = (value: unknown): string | null => (typeof value === "string" ? value : null);

const statusOf = (status: unknown): SpanStatus =>
  status === "ok" || status === "error" || status === "cancelled" ? status : "running";

/** Keep the provider's ID when it identifies one occurrence. The dashboard asks for the ID it was shown. */
export function occurrenceId(used: ReadonlyMap<string, unknown>, id: string, fallback: string): string {
  if (id && !used.has(id)) return id;
  let key = fallback;
  for (let suffix = 2; used.has(key); suffix++) key = `${fallback}:${suffix}`;
  return key;
}

/** A call as the stored result lists it. Its duration alone does not tell when it began, but the summary can. */
function storedSpan(call: JsonRecord, spanId: string, timing: unknown): Span {
  const name = textOf(call.name) ?? textOf(call.toolName) ?? "tool";
  const kind = name.startsWith(MODEL_CALL) ? "modelCall" : "tool";
  const [start, end, cost, tokens] = Array.isArray(timing) ? (timing as unknown[]) : [];
  const timed = isAmount(start) && isAmount(end) && end >= start;
  const { args } = call;
  const written = typeof args === "string" ? args : JSON.stringify(args);
  const failed = call.status === "error" || call.isError === true;
  return {
    spanId: textOf(call.id) ?? textOf(call.toolCallId) ?? spanId,
    kind,
    name,
    model: kind === "modelCall" ? textOf(args) : null,
    startOffsetMs: timed ? start : null,
    endOffsetMs: timed ? end : null,
    durationMs: timed ? end - start : amount(call.durationMs),
    status: failed ? "error" : call.status === "cancelled" ? "cancelled" : "ok",
    costUsd: (timed ? amountOf(cost) : undefined) ?? amountOf(call.cost) ?? null,
    tokens: (timed ? amountOf(tokens) : undefined) ?? null,
    error: textOf(call.error),
    argsText: written === undefined ? null : clipMiddle(written, MAX_ARGUMENTS),
    resultPreview: null,
  };
}

const newSpan = (call: Pick<Span, "spanId" | "kind" | "name" | "model" | "argsText">, startOffsetMs: number): Span => ({
  ...call,
  startOffsetMs,
  endOffsetMs: null,
  durationMs: 0,
  status: "running",
  costUsd: null,
  tokens: null,
  error: null,
  resultPreview: null,
});

/**
 * What the models a script called itself used. Its stored result holds what its tools used too, so without a summary
 * this is known only for a script that called no tool.
 */
export function modelTotals(
  details: unknown,
  summary: ScriptSummary | undefined,
  totals: Totals | undefined,
): Totals | undefined {
  const tokens = summary?.modelUsageTokens;
  if (tokens) return { ...emptyTotals(), ...tokens, cost: summary.costUsd ?? 0 };
  const calls = callsIn(details);
  const modelsOnly = calls.every((call) => isRecord(call) && textOf(call.name)?.startsWith(MODEL_CALL));
  return tokens === undefined && calls.length && modelsOnly ? totals : undefined;
}

/** One codemode script: the tools and models it called, when, for how long and at what cost. */
export class ScriptRun {
  key: string;
  readonly turnIndex: number;
  readonly startedAtMs: number;
  /** The calls that run now. */
  readonly running = { tool: 0, modelCall: 0 };
  /** What the calls of models cost, by themselves. */
  modelCost = 0;
  readonly #spans = new Map<string, Span>();
  readonly #script: string | null;
  /** On the clock that never jumps. */
  readonly #start: number;
  #status: CodemodeExecutionSummary["status"] = "running";
  #endedAtMs: number | null = null;
  #wallMs = 0;
  #workMs = 0;
  #peak = 0;
  #costUsd: number | null = null;
  #modelUsage: CodemodeModelUsageTokens | null = null;
  /** The usage of models and tools together, where nobody kept them apart. */
  #allUsage: CodemodeModelUsageTokens | null = null;

  private constructor(key: string, turnIndex: number, startedAtMs: number, start: number, script: string | null) {
    this.key = key;
    this.turnIndex = turnIndex;
    this.startedAtMs = startedAtMs;
    this.#start = start;
    this.#script = script;
  }

  static begin(key: string, turnIndex: number, args: unknown, now: number): ScriptRun {
    const code = isRecord(args) ? textOf(args.code) : null;
    return new ScriptRun(key, turnIndex, Date.now(), now, code && clipMiddle(code, MAX_SCRIPT));
  }

  /** A finished run, from its result and the summary its end left. */
  static restore(key: string, result: ScriptResult, turnIndex: number, summary: ScriptSummary | undefined): ScriptRun {
    const { toolCallId, timestamp = Date.now(), usage, isError, details, nestedCalls } = result;
    const run = new ScriptRun(key, turnIndex, timestamp, 0, null);
    for (const [at, call] of callsIn(details, nestedCalls).entries()) {
      if (!isRecord(call)) continue;
      const span = storedSpan(call, `${toolCallId}/${at}`, summary?.spanTimings[at]);
      span.spanId = occurrenceId(run.#spans, span.spanId, `span:${at}`);
      run.#add(span);
      if (span.kind === "modelCall") run.modelCost += span.costUsd ?? 0;
    }
    run.#status = isError ? "error" : "ok";
    run.#endedAtMs = timestamp;
    run.#peak = 1;
    run.#costUsd = amount(usage?.cost?.total) || null;
    if (run.#count("modelCall") && !run.#count("tool")) run.#modelUsage = usedTokens(usage);
    else run.#allUsage = usedTokens(usage);
    if (summary) run.#apply(summary);
    return run;
  }

  get ended(): boolean {
    return this.#status !== "running";
  }

  get peakConcurrency(): number {
    return this.#peak;
  }

  startTool(spanId: string, name: string, args: unknown, now: number): void {
    if (this.#spans.has(spanId)) return;
    const argsText = args === undefined ? null : clipMiddle(prettyJson(args), MAX_ARGUMENTS);
    this.#open(newSpan({ spanId, kind: "tool", name, model: null, argsText }, this.#offset(now)));
  }

  endTool(spanId: string, result: unknown, isError: boolean, now: number): void {
    const span = this.#spans.get(spanId);
    if (span?.status !== "running") return;
    if (isRecord(result)) {
      const usage = result.usage as Usage | undefined;
      span.resultPreview = preview(result.content, MAX_RESULT) || null;
      span.tokens = contextTokens(usage) || span.tokens;
      span.costUsd = amount(usage?.cost?.total) || span.costUsd;
    }
    this.#close(span, isError ? "error" : "ok", this.#offset(now));
  }

  /** The calls codemode lists while the script runs. Those of models are seen nowhere else; true when any changed. */
  update(details: unknown, now: number): boolean {
    let changed = false;
    for (const call of callsIn(details))
      if (isRecord(call) && this.#updateCall(call, this.#offset(now))) changed = true;
    return changed;
  }

  finish(callId: string, result: unknown, isError: boolean, now: number): ScriptSummary {
    const { details, usage } = (isRecord(result) ? result : {}) as Pick<ScriptResult, "details" | "usage">;
    const status = isError ? "error" : "ok";
    this.update(details, now);
    if (usage) {
      this.#modelUsage = usedTokens(usage);
      this.#costUsd = amount(usage.cost?.total) || this.#costUsd;
    }
    for (const span of this.#spans.values())
      if (span.status === "running") this.#close(span, status, this.#offset(now));
    this.#status = status;
    this.#endedAtMs = Date.now();
    this.#wallMs = this.#offset(now);
    return {
      callId,
      modelUsageTokens: this.#modelUsage,
      spanTimings: callsIn(details).map((call) => {
        const span = isRecord(call) ? this.#spans.get(String(call.id)) : undefined;
        return span ? [span.startOffsetMs, span.endOffsetMs, span.costUsd, span.tokens] : null;
      }),
      wallMs: this.#wallMs,
      totalWorkMs: this.#workMs,
      peakConcurrency: this.#peak,
      toolCount: this.#count("tool"),
      modelCallCount: this.#count("modelCall"),
      costUsd: this.#costUsd,
      status,
    };
  }

  view(now: number): CodemodeExecutionSummary {
    const wallMs = this.#wall(now);
    return {
      callId: this.key,
      turnIndex: this.turnIndex,
      startedAtMs: this.startedAtMs,
      endedAtMs: this.#endedAtMs,
      wallMs,
      totalWorkMs: this.#workMs,
      peakConcurrency: this.#peak,
      status: this.#status,
      toolCount: this.#count("tool"),
      modelCallCount: this.#count("modelCall"),
      costUsd: this.#costUsd,
      modelUsageTokens: this.#modelUsage,
      ...(this.#allUsage ? { inclusiveUsageTokens: this.#allUsage } : {}),
      spans: [...this.#spans.values()].map((span) => spanView(span, wallMs)),
    };
  }

  inspect(spanId: string | undefined, now: number): CodemodeInspection {
    const span = spanId === undefined ? undefined : this.#spans.get(spanId);
    const wallMs = this.#wall(now);
    const title = span
      ? `${span.kind}: ${span.name}`
      : `codemode (${this.#count("tool")} tools, ${this.#count("modelCall")} modelCalls)`;
    return {
      callId: this.key,
      spanId: span?.spanId ?? null,
      title,
      status: span?.status ?? this.#status,
      wallMs,
      totalWorkMs: this.#workMs,
      peakConcurrency: this.#peak,
      scriptCode: this.#script,
      span: span ? spanView(span, wallMs) : null,
      argsText: span?.argsText ?? null,
      resultPreview: span?.resultPreview ?? null,
      error: span?.error ?? null,
      modelUsageTokens: this.#modelUsage,
      costUsd: span ? span.costUsd : this.#costUsd,
    };
  }

  #offset(now: number): number {
    return Math.max(0, now - this.#start);
  }

  #wall(now: number): number {
    return this.ended ? this.#wallMs : this.#offset(now);
  }

  #count(kind: Span["kind"]): number {
    return [...this.#spans.values()].filter((span) => span.kind === kind).length;
  }

  /** A call that has ended, or begins now. */
  #add(span: Span): void {
    this.#spans.set(span.spanId, span);
    this.#workMs += span.durationMs;
  }

  #open(span: Span): void {
    this.#add(span);
    this.running[span.kind]++;
    this.#peak = Math.max(this.#peak, this.running.tool + this.running.modelCall);
  }

  #close(span: Span, status: SpanStatus, offset: number, reportedMs?: number): void {
    const start = span.startOffsetMs ?? 0;
    span.durationMs = reportedMs ?? Math.max(0, offset - start);
    span.endOffsetMs = start + span.durationMs;
    span.status = status;
    this.#workMs += span.durationMs;
    this.running[span.kind]--;
  }

  #updateCall(call: JsonRecord, offset: number): boolean {
    const { id, name, args, error } = call;
    if (typeof id !== "string" || typeof name !== "string") return false;
    const status = statusOf(call.status);
    const reportedMs = amountOf(call.durationMs);
    const known = this.#spans.get(id);
    if (known?.kind === "tool") {
      if (typeof error !== "string" || known.error) return false;
      known.error = error;
      return true;
    }
    if (known ? known.status !== "running" || status === "running" : !name.startsWith(MODEL_CALL)) return false;
    const model = textOf(args);
    const argsText = model && clipMiddle(model, MAX_ARGUMENTS);
    const span = known ?? newSpan({ spanId: id, kind: "modelCall", name, model, argsText }, offset);
    if (status === "running") {
      this.#open(span);
      return true;
    }
    if (known) this.#close(span, status, offset, reportedMs);
    else {
      // It was over before anybody saw it: it began its duration ago.
      const durationMs = reportedMs ?? 0;
      this.#add({ ...span, status, durationMs, startOffsetMs: Math.max(0, offset - durationMs), endOffsetMs: offset });
    }
    this.#charge(id, amountOf(call.cost), textOf(error));
    return true;
  }

  #charge(spanId: string, cost: number | undefined, error: string | null): void {
    const span = this.#spans.get(spanId);
    if (!span) return;
    span.error = error;
    if (cost === undefined) return;
    span.costUsd = cost;
    this.modelCost += cost;
    this.#costUsd = (this.#costUsd ?? 0) + cost;
  }

  /** What was measured while the script ran, over what its result alone shows. */
  #apply({ wallMs, totalWorkMs, peakConcurrency, modelUsageTokens, costUsd, status }: ScriptSummary): void {
    this.#wallMs = wallMs ?? this.#wallMs;
    this.#workMs = totalWorkMs ?? this.#workMs;
    this.#peak = peakConcurrency ?? this.#peak;
    if (modelUsageTokens !== undefined) {
      this.#modelUsage = modelUsageTokens;
      this.#allUsage = null;
      this.#costUsd = costUsd;
    } else this.#costUsd ??= costUsd;
    if (status === "ok" || status === "error") this.#status = status;
  }
}

/** A call as it is shown; one that runs has lasted until now. */
function spanView({ argsText: _args, resultPreview: _result, ...span }: Span, wallMs: number): CodemodeSpanSummary {
  if (span.status !== "running") return span;
  return { ...span, durationMs: Math.max(0, wallMs - (span.startOffsetMs ?? 0)) };
}
