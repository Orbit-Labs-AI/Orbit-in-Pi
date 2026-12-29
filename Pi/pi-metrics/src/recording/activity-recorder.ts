import { randomUUID } from "node:crypto";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
  ContextWithSystemEvent,
  ExtensionContext,
  MessageUpdateEvent,
  ToolExecutionEndEvent,
  ToolExecutionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { compactScript, type ScriptSummary } from "../codemode/script-run.ts";
import { ENTRY } from "../contract/entries.ts";
import type { LiveActivity, MetricsEngine } from "../engine/engine.ts";
import type { SessionWriter } from "../engine/session-writer.ts";
import { requestRecord, requestTiming } from "../requests/record.ts";
import { isDeltaKind, REFRESH_MS, RequestMeter, type Measurement } from "../requests/request-meter.ts";
import { RunMeter } from "../requests/run-meter.ts";
import { finishedRun, type RunRecord } from "../requests/run-record.ts";
import type { StoredTurn } from "./stored-turns.ts";

const SAMPLES_IN_ENTRY = 128;
/** A script can wait for minutes without a word, and its time goes on. */
const SCRIPT_CLOCK_MS = 1000;

interface RecorderOptions {
  readonly engine: MetricsEngine;
  readonly writer: SessionWriter;
  /** Whether the rate of a reply is kept as it was every 250 ms. */
  keepsSamples(): boolean;
  repaint(): void;
}

interface Samples {
  readonly id: string;
  chunks: number;
  saved: number;
}

interface Answer {
  readonly measured: Measurement;
  readonly samples: Samples | undefined;
  readonly scripts: ScriptSummary[];
}

/** A turn has one durable record once Pi stores it. A rate shown earlier, during tools, is provisional. */
export class ActivityRecorder implements LiveActivity {
  readonly #options: RecorderOptions;
  #run: RunMeter | undefined;
  #request: RequestMeter | undefined;
  #samples: Samples | undefined;
  #answer: Answer | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #unwatchAbort: (() => void) | undefined;

  constructor(options: RecorderOptions) {
    this.#options = options;
    options.engine.live = this;
  }

  get request(): Measurement | undefined {
    return this.#request?.view();
  }

  get run(): RunRecord | undefined {
    return this.#run?.view();
  }

  /** While something is measured, every frame of the footer is another one. */
  get busy(): boolean {
    return this.#run !== undefined || this.#request !== undefined;
  }

  /** Whether a reply is streaming. What Pi streams to keep the cache warm comes while none is. */
  get streaming(): boolean {
    return this.#run !== undefined && this.#request !== undefined;
  }

  stopSampling(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    this.#unwatchAbort?.();
    this.#unwatchAbort = undefined;
  }

  /** Forgets what was measured, without saving it. */
  reset(): void {
    this.stopSampling();
    this.#run = undefined;
    this.#request = undefined;
    this.#answer = undefined;
    this.#samples = undefined;
    this.#options.engine.setWorking(false);
  }

  /** Retries and continuations belong to the same activity. */
  agentStarted(): void {
    if (!this.#run) this.#begin(true);
  }

  requestStarted({ messages }: ContextWithSystemEvent, ctx: ExtensionContext): void {
    this.stopSampling();
    this.#finishRequest(ctx);
    const run = this.#run ?? this.#begin();
    run.preview(null);
    this.#answer = undefined;
    this.#options.engine.requestStarted(messages, ctx);
    this.#request = new RequestMeter();
    this.#samples = this.#options.keepsSamples() ? { id: randomUUID(), chunks: 0, saved: 0 } : undefined;
    if (this.#samples) this.#request.sample(true);
    this.#startSampling(ctx);
  }

  /** An error the provider answered with. Pi does not say to which request, and may retry it. */
  providerAnswered(status: number, ctx: ExtensionContext): void {
    if (!Number.isInteger(status) || status < 400 || status >= 600) return;
    this.#options.writer.require(ENTRY.trace, { schemaVersion: 2, kind: "provider_http_error", status }, ctx);
    this.#options.engine.recordHttpError(status);
  }

  replyUpdated({ assistantMessageEvent: update }: MessageUpdateEvent): void {
    if (!this.#request) return;
    const now = performance.now();
    const delta = "delta" in update ? update.delta : "";
    this.#request.observe(update.type, delta, now);
    if (delta && isDeltaKind(update.type)) this.#run?.observe(now);
  }

  replyEnded(message: AssistantMessage, ctx: ExtensionContext): void {
    const { engine } = this.#options;
    this.stopSampling();
    const run = this.#run ?? this.#begin();
    const request = this.#request ?? new RequestMeter({ started: false });
    this.#finishRequest(ctx);
    const measured = request.view();
    this.#answer = { measured, samples: this.#samples, scripts: [] };
    this.#samples = undefined;
    engine.sync(ctx);
    const timing = requestTiming(measured, message, "", run.id);
    run.preview(timing.decoded);
    engine.session.requests.latest = requestRecord(timing, message);
  }

  toolStarted(event: ToolExecutionStartEvent): void {
    const { engine } = this.#options;
    engine.toolStarted(event);
    this.#run?.startTool(event.toolCallId);
    if (engine.session.codemode.activeCount)
      this.#timer ??= setInterval(() => engine.listener?.ticked(), SCRIPT_CLOCK_MS).unref();
  }

  toolEnded(event: ToolExecutionEndEvent): void {
    const { engine } = this.#options;
    const script = engine.toolEnded(event);
    this.#run?.endTool(event.toolCallId);
    if (!script) return;
    this.#answer?.scripts.push(script);
    if (!engine.session.codemode.activeCount) this.stopSampling();
  }

  turnStored({ entryId, message }: StoredTurn, ctx: ExtensionContext, closing = false): void {
    const { engine, writer, repaint } = this.#options;
    const run = this.#run;
    if (!run || !this.#answer || engine.session.requests.recorded.has(entryId)) return;
    const { measured, samples, scripts } = this.#answer;
    this.#answer = undefined;
    const timing = requestTiming(measured, message, entryId, run.id);
    const data = {
      ...timing,
      ...(samples ? { requestId: samples.id } : {}),
      ...(scripts.length ? { scripts: scripts.map(compactScript) } : {}),
    };
    if (closing) {
      if (!writer.save(ENTRY.request, data, ctx)) return;
    } else writer.require(ENTRY.request, data, ctx);
    run.completeRequest(timing.decoded);
    engine.recordRequest(requestRecord(timing, message));
    if (!closing) repaint();
  }

  agentSettled(aborted: boolean, ctx: ExtensionContext): void {
    const { engine, writer } = this.#options;
    try {
      if (!this.#run) return;
      this.#finishRequest(ctx);
      const summary = this.#run.summary(aborted);
      this.#run.preview(null);
      engine.recordRun(finishedRun(summary, this.#run.rate));
      writer.require(ENTRY.run, summary, ctx);
    } finally {
      this.reset();
    }
  }

  /** Pi may already have stored the reply while its last tool is still running. */
  shutdown(ctx: ExtensionContext, turn: StoredTurn | undefined): void {
    const { engine, writer } = this.#options;
    this.#finishRequest(ctx);
    if (turn && this.#answer) {
      engine.sync(ctx);
      this.turnStored(turn, ctx, true);
    }
    engine.saveRunningReports((type, report) => writer.save(type, report, ctx));
    if (this.#run) writer.save(ENTRY.run, this.#run.summary(null), ctx);
    this.reset();
  }

  #begin(started = false): RunMeter {
    this.#run = new RunMeter(started);
    this.#options.engine.setWorking(true);
    return this.#run;
  }

  #startSampling(ctx: ExtensionContext): void {
    const { signal } = ctx;
    if (signal?.aborted) return;
    this.#timer = setInterval(() => this.#sample(ctx), REFRESH_MS).unref();
    const stop = (): void => {
      this.stopSampling();
      this.#options.repaint();
    };
    signal?.addEventListener("abort", stop, { once: true });
    this.#unwatchAbort = () => signal?.removeEventListener("abort", stop);
  }

  #sample(ctx: ExtensionContext): void {
    const { engine, repaint } = this.#options;
    if (this.#samples && this.#request) this.#sampleRequest(this.#request, this.#samples, ctx, false);
    engine.listener?.ticked();
    repaint();
  }

  #finishRequest(ctx: ExtensionContext): void {
    if (!this.#request) return;
    this.#request.finish();
    if (this.#samples) this.#sampleRequest(this.#request, this.#samples, ctx, true);
    this.#request = undefined;
  }

  #sampleRequest(meter: RequestMeter, samples: Samples, ctx: ExtensionContext, final: boolean): void {
    meter.sample(final);
    const batch = meter.pendingSamples;
    if (batch.length < (final ? 1 : SAMPLES_IN_ENTRY)) return;
    const data = {
      schemaVersion: 2,
      kind: "samples",
      runId: this.#run?.id,
      requestId: samples.id,
      chunkIndex: samples.chunks,
      firstSampleIndex: samples.saved,
      samples: batch,
    };
    if (this.#options.writer.save(ENTRY.trace, data, ctx)) {
      samples.saved += batch.length;
      samples.chunks++;
    } else {
      this.#samples = undefined;
      this.stopSampling();
    }
    meter.acknowledgeSamples();
  }
}
