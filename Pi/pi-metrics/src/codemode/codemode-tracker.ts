import type { CodemodeInspection } from "../protocol/inspection.ts";
import { CODEMODE_HISTORY, type CodemodeExecutionSummary, type DashboardCodemode } from "../protocol/snapshot.ts";
import { occurrenceId, ScriptRun, type ScriptResult, type ScriptSummary } from "./script-run.ts";

type LoadResult = (entryId: string) => ScriptResult | undefined;

/** A run of the branch. Only the latest are held; the others are read again from the entry of their result. */
interface KnownRun {
  key: string;
  readonly turnIndex: number;
  entryId: string | null;
  run: ScriptRun | undefined;
  summary: ScriptSummary | undefined;
}

export class CodemodeTracker {
  readonly #load: LoadResult;
  readonly #runs: KnownRun[] = [];
  readonly #byKey = new Map<string, KnownRun>();
  readonly #byCall = new Map<string, KnownRun>();
  readonly #active = new Map<string, ScriptRun>();
  readonly #summaries = new Map<string, ScriptSummary>();
  readonly #pending = new Map<string, ScriptSummary>();
  readonly #unpaired = new Map<string, string>();
  #peak = 0;
  #modelCost = 0;

  constructor(load: LoadResult) {
    this.#load = load;
  }

  get activeCount(): number {
    return this.#active.size;
  }

  get count(): number {
    return this.#runs.length;
  }

  summary(callId: string): ScriptSummary | undefined {
    return this.#byCall.get(callId)?.summary;
  }

  restoreSummary(summary: ScriptSummary): void {
    this.#pending.set(summary.callId, summary);
  }

  /** Current traces precede the result. Index them by entry so a missing trace cannot shift later timings. */
  noteResult(callId: string, entryId: string): void {
    const summary = this.#pending.get(callId);
    if (summary) this.#summaries.set(entryId, summary);
    else this.#unpaired.set(callId, entryId);
    this.#pending.delete(callId);
  }

  /** Earlier releases could leave the trace after the result, but never in another reply. */
  endReply(): void {
    for (const [callId, entryId] of this.#unpaired) {
      const summary = this.#pending.get(callId);
      if (summary) this.#summaries.set(entryId, summary);
    }
    this.#unpaired.clear();
    this.#pending.clear();
  }

  /** A stored result: of a run that was followed here, or of one from before. */
  restore(result: ScriptResult, entryId: string, turnIndex: number): void {
    const { toolCallId: callId } = result;
    const summary = this.#summaries.get(entryId) ?? this.#pending.get(callId);
    this.#summaries.delete(entryId);
    this.#pending.delete(callId);
    this.#unpaired.delete(callId);
    const known = this.#byCall.get(callId);
    if (known?.entryId === null) {
      known.entryId = entryId;
      if (known.key !== callId) {
        // The result gives a live run its durable ID. Keep answering questions about the live one as well.
        known.key = occurrenceId(this.#byKey, callId, `run:${entryId}`);
        if (known.run) known.run.key = known.key;
        this.#byKey.set(known.key, known);
      }
      return;
    }
    const key = occurrenceId(this.#byKey, callId, `run:${entryId}`);
    const run = ScriptRun.restore(key, result, turnIndex, summary);
    this.#modelCost += run.modelCost;
    this.#peak = Math.max(this.#peak, run.peakConcurrency);
    this.#know(callId, { key, turnIndex, entryId, run, summary });
  }

  isActive(callId: string): boolean {
    return this.#active.has(callId);
  }

  start(callId: string, turnIndex: number, args: unknown, now = performance.now()): void {
    const key = occurrenceId(this.#byKey, callId, `live:${this.#runs.length}`);
    const run = ScriptRun.begin(key, turnIndex, args, now);
    this.#active.set(callId, run);
    this.#know(callId, { key, turnIndex, entryId: null, run, summary: undefined });
  }

  startTool(callId: string, toolCallId: string, name: string, args: unknown, now = performance.now()): void {
    this.#active.get(callId)?.startTool(toolCallId, name, args, now);
    this.#notePeak();
  }

  endTool(callId: string, toolCallId: string, result: unknown, isError: boolean, now = performance.now()): void {
    this.#active.get(callId)?.endTool(toolCallId, result, isError, now);
  }

  /** The calls the script lists while it runs; true when any changed. */
  update(callId: string, details: unknown, now = performance.now()): boolean {
    const changed = this.#active.get(callId)?.update(details, now) ?? false;
    if (changed) this.#notePeak();
    return changed;
  }

  finish(callId: string, result: unknown, isError: boolean, now = performance.now()): ScriptSummary | undefined {
    const run = this.#active.get(callId);
    const known = this.#byCall.get(callId);
    if (!run || !known) return undefined;
    known.summary = run.finish(callId, result, isError, now);
    this.#active.delete(callId);
    this.#modelCost += run.modelCost;
    return known.summary;
  }

  page(start: number, limit: number): CodemodeExecutionSummary[] {
    const now = performance.now();
    return this.#runs.slice(start, start + limit).flatMap((known) => this.#read(known)?.view(now) ?? []);
  }

  /** The counters with the latest runs, or with those that run now alone. */
  view(runningOnly = false): DashboardCodemode {
    const now = performance.now();
    const latest = this.#runs.slice(-CODEMODE_HISTORY);
    const active = [...this.#active.values()];
    const shown = runningOnly ? active : latest.flatMap(({ run }) => run ?? []);
    const sum = (amount: (run: ScriptRun) => number): number => active.reduce((total, run) => total + amount(run), 0);
    return {
      activeCount: active.length,
      liveToolConcurrency: sum(({ running }) => running.tool),
      liveModelCallConcurrency: sum(({ running }) => running.modelCall),
      peakConcurrency: this.#peak,
      totalExecutions: this.#runs.length,
      firstRun: this.#runs.length - latest.length,
      totalModelCallCostUsd: this.#modelCost + sum(({ modelCost }) => modelCost),
      executions: shown.map((run) => run.view(now)),
    };
  }

  inspect(callId: string, spanId?: string): CodemodeInspection | null {
    const known = this.#byKey.get(callId);
    const run = known && this.#read(known);
    return run?.inspect(spanId, performance.now()) ?? null;
  }

  #know(callId: string, known: KnownRun): void {
    this.#runs.push(known);
    this.#byKey.set(known.key, known);
    this.#byCall.set(callId, known);
    const old = this.#runs.at(-CODEMODE_HISTORY - 1);
    if (old?.run?.ended) old.run = undefined;
  }

  #read({ key, run, entryId, turnIndex, summary }: KnownRun): ScriptRun | undefined {
    const result = run || !entryId ? undefined : this.#load(entryId);
    return run ?? (result && ScriptRun.restore(key, result, turnIndex, summary));
  }

  #notePeak(): void {
    let calls = 0;
    for (const { running } of this.#active.values()) calls += running.tool + running.modelCall;
    this.#peak = Math.max(this.#peak, calls);
  }
}
