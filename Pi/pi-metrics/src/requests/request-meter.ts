import type { ContextUsage } from "@earendil-works/pi-coding-agent";
import { perSecond } from "../numbers.ts";
import { cleanContext } from "../usage/totals.ts";

/** Durations come from a clock that never jumps, dates from the calendar. */
export interface Clock {
  now(): number;
  date(): string;
}

export const SYSTEM_CLOCK: Clock = { now: () => performance.now(), date: () => new Date().toISOString() };

export const since = (start: number | null, time: number | null | undefined): number | null =>
  start === null || time === null || time === undefined ? null : time - start;

const OUTPUT = { text_delta: "text", thinking_delta: "thinking", toolcall_delta: "toolArguments" } as const;

export type DeltaKind = keyof typeof OUTPUT;
export type CharacterCounts = Record<(typeof OUTPUT)[DeltaKind], number>;

const outputKind = (kind: DeltaKind): keyof CharacterCounts => OUTPUT[kind];

export function isDeltaKind(type: string): type is DeltaKind {
  return Object.hasOwn(OUTPUT, type);
}

export class Arrivals {
  readonly #times = new Map<DeltaKind, number>();

  note(kind: DeltaKind, now: number): void {
    if (!this.#times.has(kind)) this.#times.set(kind, now);
  }

  get first(): number | null {
    return this.#earliest?.[1] ?? null;
  }

  timing(start: number | null) {
    return {
      ttftMs: since(start, this.first),
      firstTextMs: since(start, this.#times.get("text_delta")),
      firstThinkingMs: since(start, this.#times.get("thinking_delta")),
      firstToolCallMs: since(start, this.#times.get("toolcall_delta")),
      firstDeltaKind: this.#earliest?.[0] ?? null,
    };
  }

  get #earliest(): [DeltaKind, number] | undefined {
    return this.#times.entries().next().value;
  }
}

/**
 * How much of a reply's reasoning was decoded before its first observed token, judged by the time its thinking blocks
 * took. Their text can arrive while the model thinks or, as on Claude Opus 5.6, only once a block is done.
 */
export class ReasoningLead {
  #firstOutput: number | null = null;
  #blockStart: number | null = null;
  #total = 0;
  #before = 0;
  #textSeen = false;

  note(type: string, observed: boolean, now: number): void {
    // Some adapters end a block only with the reply, so an event of any other kind ends it.
    if (type === "thinking_start") this.#blockStart ??= now;
    else if (type !== "thinking_delta" && this.#blockStart !== null) {
      const { total, before } = this.#until(now);
      this.#total = total;
      this.#before = before;
      this.#blockStart = null;
    }
    if (!observed) return;
    this.#firstOutput ??= now;
    if (type === "thinking_delta") this.#textSeen = true;
  }

  /** From 0 to 1. Without a timed block it is all of the reasoning when none of its text was seen, and none otherwise. */
  share(now: number): number {
    const { total, before } = this.#until(now);
    if (total > 0) return before / total;
    return this.#textSeen ? 0 : 1;
  }

  #until(now: number): { total: number; before: number } {
    const start = this.#blockStart ?? now;
    const lead = Math.max(0, (this.#firstOutput ?? now) - start);
    return { total: this.#total + now - start, before: this.#before + lead };
  }
}

export const REFRESH_MS = 250;
const WINDOW_MS = 2000;
const BUCKET_MS = 100;
/** English text has about four characters to a token. */
const CHARACTERS_PER_TOKEN = 4;

interface RateSample {
  elapsedMs: number;
  /** An estimate from the observed characters: neither the provider's tokens nor hidden reasoning. */
  tps: number | null;
  /** Absent in records of the first schema. */
  observedCharacters?: CharacterCounts;
}

export interface Timing {
  startedAt: string | null;
  timingBasis: "context_with_system" | "unavailable";
  ttftMs: number | null;
  firstTextMs: number | null;
  responseMs: number | null;
  streamMs: number | null;
  observedCharacters: number;
  deltaCount: number;
  estimatedOutputTokens: number;
  liveTps: number | null;
  samples: RateSample[];
  sampleIntervalMs: number;
  requestContext: ContextUsage | null;
}

export interface Measurement extends Timing {
  observedRateBasis: "codepoints/4/request-clipped-rolling-window";
  observedWindowMs: number;
  observedBucketMs: number;
  endedAt: string | null;
  firstThinkingMs: number | null;
  firstToolCallMs: number | null;
  firstDeltaKind: DeltaKind | null;
  charactersByKind: CharacterCounts;
  reasoningLeadShare: number;
  sampleCount: number;
}

/** Characters as a person counts them: a pair of surrogates is one. */
function countCharacters(text: string): number {
  let count = text.length;
  for (let index = 0; index < text.length - 1; index++) {
    if ((text.charCodeAt(index) & 0xfc00) !== 0xd800 || (text.charCodeAt(index + 1) & 0xfc00) !== 0xdc00) continue;
    count--;
    index++;
  }
  return count;
}

class RollingCount {
  readonly #buckets: { readonly slot: number; count: number }[] = [];
  #total = 0;

  add(count: number, now: number): void {
    this.at(now);
    const slot = Math.floor(now / BUCKET_MS);
    const latest = this.#buckets.at(-1);
    if (latest && latest.slot >= slot) latest.count += count;
    else this.#buckets.push({ slot, count });
    this.#total += count;
  }

  at(now: number): number {
    const oldest = Math.floor((now - WINDOW_MS) / BUCKET_MS);
    while (this.#buckets[0] && this.#buckets[0].slot < oldest) this.#total -= this.#buckets.shift()?.count ?? 0;
    return this.#total;
  }
}

export class RequestMeter {
  readonly #clock: Clock;
  readonly #start: number | null;
  readonly #startedAt: string | null;
  readonly #context: ContextUsage | null;
  readonly #arrivals = new Arrivals();
  readonly #reasoning = new ReasoningLead();
  readonly #rolling = new RollingCount();
  readonly #characters: CharacterCounts = { text: 0, thinking: 0, toolArguments: 0 };
  #deltas = 0;
  #end: number | null = null;
  #endedAt: string | null = null;
  #samples: RateSample[] = [];
  #sampleCount = 0;
  #lastSample = -Infinity;

  /** `started` is false for a reply whose request was never seen: it has no times, only counts. */
  constructor({
    context,
    started = true,
    clock = SYSTEM_CLOCK,
  }: { context?: ContextUsage | null; started?: boolean; clock?: Clock } = {}) {
    this.#clock = clock;
    this.#start = started ? clock.now() : null;
    this.#startedAt = started ? clock.date() : null;
    this.#context = cleanContext(context);
  }

  get streaming(): boolean {
    return this.#end === null;
  }

  get pendingSamples(): readonly RateSample[] {
    return this.#samples;
  }

  /** Every event of the reply: those without output tell where its thinking blocks begin and end. */
  observe(type: string, delta: string, now = this.#clock.now()): void {
    if (!this.streaming) return;
    const output = delta !== "" && isDeltaKind(type);
    this.#reasoning.note(type, output, now);
    if (!output) return;
    const count = countCharacters(delta);
    this.#arrivals.note(type, now);
    this.#characters[outputKind(type)] += count;
    this.#rolling.add(count, now);
    this.#deltas++;
  }

  sample(force = false): void {
    if (this.#start === null) return;
    const now = this.#end ?? this.#clock.now();
    const elapsedMs = now - this.#start;
    const passed = elapsedMs - this.#lastSample;
    if (passed <= 0 || (!force && passed < REFRESH_MS)) return;
    this.#lastSample = elapsedMs;
    this.#sampleCount++;
    this.#samples.push({ elapsedMs, tps: this.#rate(now), observedCharacters: { ...this.#characters } });
  }

  acknowledgeSamples(): void {
    this.#samples = [];
  }

  finish(): void {
    if (!this.streaming) return;
    this.#end = this.#clock.now();
    this.#endedAt = this.#clock.date();
    this.sample(true);
  }

  view(withSamples = false): Measurement {
    const now = this.#end ?? this.#clock.now();
    const { text, thinking, toolArguments } = this.#characters;
    const observed = text + thinking + toolArguments;
    return {
      observedRateBasis: "codepoints/4/request-clipped-rolling-window",
      observedWindowMs: WINDOW_MS,
      observedBucketMs: BUCKET_MS,
      startedAt: this.#startedAt,
      endedAt: this.#endedAt,
      timingBasis: this.#start === null ? "unavailable" : "context_with_system",
      ...this.#arrivals.timing(this.#start),
      responseMs: since(this.#start, now),
      streamMs: since(this.#arrivals.first, now),
      observedCharacters: observed,
      charactersByKind: { ...this.#characters },
      reasoningLeadShare: this.#reasoning.share(now),
      deltaCount: this.#deltas,
      estimatedOutputTokens: observed / CHARACTERS_PER_TOKEN,
      liveTps: this.#rate(now),
      samples: withSamples ? [...this.#samples] : [],
      sampleCount: this.#sampleCount,
      sampleIntervalMs: REFRESH_MS,
      requestContext: this.#context,
    };
  }

  #rate(now: number): number | null {
    const { first } = this.#arrivals;
    if (this.#start === null || first === null || this.#deltas < 2 || now - first < REFRESH_MS) return null;
    // From the start of the request, not the first arrival: a large first chunk would look like a burst of speed.
    return perSecond(this.#rolling.at(now) / CHARACTERS_PER_TOKEN, Math.min(WINDOW_MS, now - this.#start));
  }
}
