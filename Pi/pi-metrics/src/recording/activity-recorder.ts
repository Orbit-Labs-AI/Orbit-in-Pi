import { randomUUID } from "node:crypto";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
  ContextWithSystemEvent,
  ExtensionContext,
  MessageUpdateEvent,
  ToolExecutionEndEvent,
  ToolExecutionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { ENTRY } from "../contract/entries.ts";
import type { LiveActivity, MetricsEngine } from "../engine/engine.ts";
import { SCRIPT_SUMMARY } from "../engine/session-metrics.ts";
import type { SessionWriter } from "../engine/session-writer.ts";
import { requestRecord, type RequestIdentity, type RequestRecord } from "../requests/record.ts";
import { isDeltaKind, REFRESH_MS, RequestMeter, type Measurement } from "../requests/request-meter.ts";
import { RunMeter } from "../requests/run-meter.ts";
import type { RunRecord } from "../requests/run-record.ts";
import type { StoredTurn } from "./stored-turns.ts";

const SAMPLES_IN_ENTRY = 128;

type RecordInput = Parameters<typeof requestRecord>[0];

interface RecorderOptions {
  readonly engine: MetricsEngine;
  readonly writer: SessionWriter;
  /** Whether the rate of a reply is kept as it was every 250 ms. */
  keepsSamples(): boolean;
  repaint(): void;
}

/** A request that is measured, and how many of its samples were saved. */
interface MeasuredRequest {
  readonly identity: RequestIdentity;
  readonly meter: RequestMeter;
  readonly samples: { chunks: number; saved: number; complete: boolean };
}

/** A reply that ended and is not stored yet. */
interface Answer {
  readonly request: MeasuredRequest;
  readonly measured: Measurement;
}

/**
 * Measures the activity from agent_start to agent_settled and each of its requests, and keeps the results in the
 * session. A save that fails in an event handler throws, so that Pi reports it; one from a timer does not.
 */
export class ActivityRecorder implements LiveActivity {
  readonly #options: RecorderOptions;
  #run: RunMeter | undefined;
  #request: MeasuredRequest | undefined;
  #answer: Answer | undefined;
  /** The record of a reply as it ended; saved when the session ends before Pi stored the reply. */
  #provisional: RequestRecord | undefined;
  /** The request whose reply calls tools now. */
  #requestId: string | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #unwatchAbort: (() => void) | undefined;

  constructor(options: RecorderOptions) {
    this.#options = options;
    options.engine.live = this;
  }

  get request(): Measurement | undefined {
    return this.#request?.meter.view();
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

  /** Something of the activity could not be saved. */
  markIncomplete(): void {
    this.#run?.markIncomplete();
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
    this.#provisional = undefined;
    this.#requestId = undefined;
    this.#options.engine.setWorking(false);
  }

  /** Retries and continuations are part of the activity they follow. */
  agentStarted(): void {
    if (this.#run) this.#run.nextLoop();
    else this.#begin(true);
  }

  requestStarted({ messages }: ContextWithSystemEvent, ctx: ExtensionContext): void {
    const { engine } = this.#options;
    this.stopSampling();
    this.#interruptRequest(ctx, "superseded-context");
    const run = this.#run ?? this.#begin();
    // The reply before this request was never stored.
    if (this.#answer) run.markIncomplete();
    this.#answer = undefined;
    engine.requestStarted(messages, ctx);
    const { meter } = this.#open(run, ctx, true);
    meter.sample(true);
    this.#startSampling(ctx);
  }

  /** An error the provider answered with. Pi does not say to which request, and may retry it. */
  providerAnswered(status: number, ctx: ExtensionContext): void {
    if (!Number.isInteger(status) || status < 400 || status >= 600) return;
    this.#trace("provider_http_error", { status }, ctx);
    this.#options.engine.recordHttpError(status);
  }

  replyUpdated({ assistantMessageEvent: update }: MessageUpdateEvent): void {
    if (!this.#request) return;
    const now = performance.now();
    const delta = "delta" in update ? update.delta : "";
    this.#request.meter.observe(update.type, delta, now);
    if (delta && isDeltaKind(update.type)) this.#run?.observe(update.type, now);
  }

  replyEnded(message: AssistantMessage, ctx: ExtensionContext): void {
    const { engine } = this.#options;
    this.stopSampling();
    const run = this.#run ?? this.#begin();
    const request = this.#request ?? this.#open(run, ctx, false);
    request.meter.finish();
    // Saved before the tools of the reply run, which can take long.
    this.#saveSamples(request, ctx, 1);
    this.#answer = { request, measured: request.meter.view(true) };
    this.#request = undefined;
    engine.sync(ctx);
    // Pi stores the reply only after this event, so its own usage is added here.
    this.#provisional = this.#record(this.#answer, message, "", engine.totalsWith(message));
    engine.session.requests.latest = this.#provisional;
  }

  toolStarted(event: ToolExecutionStartEvent): void {
    this.#options.engine.toolStarted(event);
    const { toolCallId, toolName, parentToolCallId } = event;
    this.#run?.startTool({ toolCallId, toolName, parentToolCallId, requestId: this.#requestId });
  }

  toolEnded(event: ToolExecutionEndEvent, ctx: ExtensionContext): void {
    const script = this.#options.engine.toolEnded(event);
    const { toolCallId, isError } = event;
    // The tools of a command run without an activity.
    if (!this.#run) return;
    this.#run.endTool({ toolCallId, requestId: this.#requestId }, isError);
    if (script) this.#trace(SCRIPT_SUMMARY, { runId: this.#run.id, ...script }, ctx);
  }

  turnStored({ entryId, message }: StoredTurn, ctx: ExtensionContext): void {
    const { engine, writer, repaint } = this.#options;
    const { usage, requests, meter } = engine.session;
    if (!this.#answer || requests.recorded.has(entryId)) return;
    const record = this.#record(this.#answer, message, entryId, usage.native, meter.stored);
    writer.require(ENTRY.request, record, ctx);
    engine.recordRequest(record);
    // A rate stays on display until the next one is certain, and only a stored reply is.
    requests.retainedRate = record.run?.effectiveTps ?? requests.retainedRate;
    this.#answer = undefined;
    this.#provisional = undefined;
    repaint();
  }

  agentSettled(aborted: boolean, ctx: ExtensionContext): void {
    const { engine, writer } = this.#options;
    this.stopSampling();
    try {
      if (!this.#run) return;
      if (this.#request || this.#answer) this.#run.markIncomplete();
      const run = this.#run.view("settled", aborted);
      engine.recordRun(run);
      writer.require(ENTRY.run, run, ctx);
    } finally {
      // Also when it could not be saved: the next prompt would become a part of this activity.
      this.reset();
    }
  }

  /** The session ends: what is still open is kept as interrupted. One save that fails does not cost the others. */
  shutdown(ctx: ExtensionContext): void {
    const { engine, writer } = this.#options;
    const attempt = (save: () => void): void => {
      try {
        save();
      } catch {
        // The writer told the user.
      }
    };
    attempt(() => this.#interruptRequest(ctx, "shutdown"));
    engine.saveRunningReports((type, report) => writer.save(type, report, ctx));
    const record = this.#provisional;
    if (record) attempt(() => this.#trace("response_checkpoint", { record }, ctx));
    if (this.#answer) this.markIncomplete();
    if (this.#run) writer.save(ENTRY.run, this.#run.view("interrupted"), ctx);
    this.reset();
  }

  #begin(started = false): RunMeter {
    const { engine } = this.#options;
    this.#run = new RunMeter(started);
    engine.session.requests.latestRun = undefined;
    engine.setWorking(true);
    return this.#run;
  }

  /** `started` is false for a reply whose request was never seen. */
  #open(run: RunMeter, ctx: ExtensionContext, started: boolean): MeasuredRequest {
    const { engine, writer } = this.#options;
    const requestId = randomUUID();
    const requestStartOffsetMs = started ? run.offset() : null;
    const requestIndex = run.startRequest(requestId);
    // Not at agent_start, which comes before Pi stores the prompt: a fork from there would inherit the activity.
    if (requestIndex === 1) writer.require(ENTRY.run, run.view(), ctx);
    this.#requestId = requestId;
    this.#request = {
      identity: { requestId, runId: run.id, requestIndex, requestStartOffsetMs },
      meter: new RequestMeter({ context: started ? engine.session.meter.stored : null, started }),
      samples: { chunks: 0, saved: 0, complete: true },
    };
    return this.#request;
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
    this.#request?.meter.sample();
    if (this.#request) this.#saveSamples(this.#request, ctx, SAMPLES_IN_ENTRY);
    engine.listener?.ticked();
    repaint();
  }

  /** Saves the samples taken since the last time, once there are `enough`; or drops them when nobody wants them. */
  #saveSamples({ identity, meter, samples }: MeasuredRequest, ctx: ExtensionContext, enough: number): void {
    const { writer, keepsSamples } = this.#options;
    const { pendingSamples } = meter;
    if (!keepsSamples()) meter.acknowledgeSamples();
    else if (pendingSamples.length >= enough) {
      const { runId, requestId } = identity;
      const batch = { runId, requestId, chunkIndex: samples.chunks, firstSampleIndex: samples.saved };
      const data = { schemaVersion: 2, kind: "samples", ...batch, samples: pendingSamples };
      if (writer.save(ENTRY.trace, data, ctx)) {
        meter.acknowledgeSamples();
        samples.saved += pendingSamples.length;
        samples.chunks++;
      } else {
        samples.complete = false;
        // What cannot be saved must not pile up.
        this.stopSampling();
      }
    }
  }

  #interruptRequest(ctx: ExtensionContext, reason: "shutdown" | "superseded-context"): void {
    const request = this.#request;
    if (!request) return;
    this.#request = undefined;
    request.meter.finish();
    this.#saveSamples(request, ctx, 1);
    this.markIncomplete();
    const measurement = request.meter.view(true);
    const run = this.#run?.view("interrupted") ?? null;
    this.#trace("request_interrupted", { ...request.identity, reason, measurement, run }, ctx);
  }

  #record(
    { request, measured }: Answer,
    message: AssistantMessage,
    messageEntryId: string,
    totals: RecordInput["totals"],
    context: RecordInput["context"] = null,
  ): RequestRecord {
    const { identity, samples } = request;
    const { catalog } = this.#options.engine;
    const record = requestRecord({ measured, message, messageEntryId, identity, context, totals, catalog });
    record.sampleChunks = samples.chunks;
    record.samplesComplete =
      !this.#options.keepsSamples() ||
      (samples.complete && samples.saved + record.samples.length === record.sampleCount);
    this.#run?.completeRequest(record);
    // The activity lists its tools once it settled; here they would be repeated with every request.
    record.run = this.#run ? { ...this.#run.view(), tools: [] } : null;
    return record;
  }

  #trace(kind: string, data: object, ctx: ExtensionContext): void {
    this.#options.writer.require(ENTRY.trace, { schemaVersion: 2, kind, ...data }, ctx);
  }
}
