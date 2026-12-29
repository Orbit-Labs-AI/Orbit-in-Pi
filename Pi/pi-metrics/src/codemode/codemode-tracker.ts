import type { CodemodeInspection } from "../protocol/inspection.ts";
import { CODEMODE_HISTORY, type CodemodeExecutionSummary, type DashboardCodemode } from "../protocol/snapshot.ts";
import { occurrenceId, ScriptRun, type ScriptResult, type ScriptSummary } from "./script-run.ts";

type LoadResult = (entryId: string) => ScriptResult | undefined;

/** A run of the branch. Only the latest are held; the others are read again from the entry of their result. */
interface KnownRun {
  key: string;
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
  /** Runs that changed since dashboards were told of them. */
  #touched = new WeakSet<ScriptRun>();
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

  /**
   * A stored result: of a run that was followed here, or of one from before. True when a dashboard has to be told, since
   * it has not heard of the run, or not by this name.
   */
  restore(result: ScriptResult, entryId: string, summary?: ScriptSummary): boolean {
    const { toolCallId: callId } = result;
    const known = this.#byCall.get(callId);
    if (known?.entryId === null) {
      known.entryId = entryId;
      if (known.run?.ended && !this.#runs.includes(known, -CODEMODE_HISTORY)) known.run = undefined;
      if (known.key === callId) return false;
      // The result gives a live run its durable ID. Keep answering questions about the live one as well.
      known.key = occurrenceId(this.#byKey, callId, `run:${entryId}`);
      if (known.run) known.run.key = known.key;
      this.#byKey.set(known.key, known);
      return true;
    }
    const key = occurrenceId(this.#byKey, callId, `run:${entryId}`);
    const run = ScriptRun.restore(key, result, summary);
    this.#modelCost += run.modelCost;
    this.#peak = Math.max(this.#peak, run.peakConcurrency);
    this.#know(callId, { key, entryId, run, summary });
    return true;
  }

  isActive(callId: string): boolean {
    return this.#active.has(callId);
  }

  start(callId: string, args: unknown, now = performance.now()): void {
    const key = occurrenceId(this.#byKey, callId, `live:${this.#runs.length}`);
    const run = ScriptRun.begin(key, args, now);
    this.#active.set(callId, run);
    this.#touched.add(run);
    this.#know(callId, { key, entryId: null, run, summary: undefined });
  }

  startTool(callId: string, toolCallId: string, name: string, args: unknown, now = performance.now()): void {
    this.#touch(callId)?.startTool(toolCallId, name, args, now);
    this.#notePeak();
  }

  endTool(callId: string, toolCallId: string, result: unknown, isError: boolean, now = performance.now()): void {
    this.#touch(callId)?.endTool(toolCallId, result, isError, now);
  }

  /** The calls the script lists while it runs; true when any changed. */
  update(callId: string, details: unknown, now = performance.now()): boolean {
    const changed = this.#active.get(callId)?.update(details, now) ?? false;
    if (!changed) return false;
    this.#touch(callId);
    this.#notePeak();
    return true;
  }

  finish(callId: string, result: unknown, isError: boolean, now = performance.now()): ScriptSummary | undefined {
    const run = this.#touch(callId);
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

  /** The counters with the latest runs, with those that run now, or with those that changed since the last time. */
  view(which: "latest" | "running" | "changed" = "latest"): DashboardCodemode {
    const now = performance.now();
    const latest = this.#runs.slice(-CODEMODE_HISTORY);
    const active = [...this.#active.values()];
    // A long-running script can outlive the window. Sending it again would append it as a new one.
    const executions: CodemodeExecutionSummary[] = [];
    for (const { run } of latest) {
      if (!run || (which === "changed" && !this.#touched.has(run)) || (which === "running" && run.ended)) continue;
      executions.push(run.view(now));
    }
    if (which !== "running") this.#touched = new WeakSet();
    const sum = (amount: (run: ScriptRun) => number): number => active.reduce((total, run) => total + amount(run), 0);
    return {
      activeCount: active.length,
      liveToolConcurrency: sum(({ running }) => running.tool),
      liveModelCallConcurrency: sum(({ running }) => running.modelCall),
      peakConcurrency: this.#peak,
      totalExecutions: this.#runs.length,
      firstRun: this.#runs.length - latest.length,
      totalModelCallCostUsd: this.#modelCost + sum(({ modelCost }) => modelCost),
      executions,
    };
  }

  inspect(callId: string, spanId?: string): CodemodeInspection | null {
    const known = this.#byKey.get(callId);
    const run = known && this.#read(known);
    return run?.inspect(spanId) ?? null;
  }

  #know(callId: string, known: KnownRun): void {
    this.#runs.push(known);
    this.#byKey.set(known.key, known);
    this.#byCall.set(callId, known);
    const old = this.#runs.at(-CODEMODE_HISTORY - 1);
    if (old?.run?.ended) old.run = undefined;
  }

  #read({ key, run, entryId, summary }: KnownRun): ScriptRun | undefined {
    const result = run || !entryId ? undefined : this.#load(entryId);
    return run ?? (result && ScriptRun.restore(key, result, summary));
  }

  #touch(callId: string): ScriptRun | undefined {
    const run = this.#active.get(callId);
    if (run) this.#touched.add(run);
    return run;
  }

  #notePeak(): void {
    let calls = 0;
    for (const { running } of this.#active.values()) calls += running.tool + running.modelCall;
    this.#peak = Math.max(this.#peak, calls);
  }
}
