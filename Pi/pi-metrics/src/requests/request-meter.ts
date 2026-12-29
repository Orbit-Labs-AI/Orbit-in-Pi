import { perSecond } from "../numbers.ts";

export interface Clock {
  now(): number;
}

const OUTPUT = { text_delta: "text", thinking_delta: "thinking", toolcall_delta: "toolArguments" } as const;

type DeltaKind = keyof typeof OUTPUT;
type CharacterCounts = Record<(typeof OUTPUT)[DeltaKind], number>;

const outputKind = (kind: DeltaKind): keyof CharacterCounts => OUTPUT[kind];

export function isDeltaKind(type: string): type is DeltaKind {
  return Object.hasOwn(OUTPUT, type);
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

/** A provider can hold back the start of a reply and send it in dozens of pieces at once. */
export const HELD_MS = 100;
export const MIN_DECODE_MS = 500;

/** A block of reasoning can be buffered for most of the response and take seconds to deliver. */
export function delayedReasoning(wait: number | null, stream: number, thinking: number, total: number): boolean {
  return wait !== null && wait > stream && thinking > total / 2;
}

interface RateSample {
  elapsedMs: number;
  tps: number | null;
  observedCharacters: CharacterCounts;
}

export interface Measurement {
  ttftMs: number | null;
  responseMs: number | null;
  streamMs: number | null;
  /** What was seen of the reply, and the part of it that came with the opening burst, by the length of the text. */
  observedTokens: number;
  heldTokens: number;
  liveTps: number | null;
  reasoningLeadShare: number;
}

/** Chinese, Japanese, Korean and pictographs begin here: each is about a token, as four letters of other scripts are. */
const DENSE = 0x2e80;

/** Characters as a person counts them, where a pair of surrogates is one, and about how many tokens they make. */
function sizeOf(text: string): { characters: number; tokens: number } {
  let characters = text.length;
  let dense = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < DENSE) continue;
    dense++;
    if ((code & 0xfc00) !== 0xd800 || (text.charCodeAt(index + 1) & 0xfc00) !== 0xdc00) continue;
    characters--;
    index++;
  }
  return { characters, tokens: dense + (characters - dense) / 4 };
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
  readonly #reasoning = new ReasoningLead();
  readonly #rolling = new RollingCount();
  readonly #characters: CharacterCounts = { text: 0, thinking: 0, toolArguments: 0 };
  readonly #tokens = { all: 0, held: 0, thinking: 0 };
  #first: number | null = null;
  #end: number | null = null;
  #samples: RateSample[] = [];
  #lastSample = -Infinity;

  constructor({ started = true, clock = performance }: { started?: boolean; clock?: Clock } = {}) {
    this.#clock = clock;
    this.#start = started ? clock.now() : null;
  }

  get pendingSamples(): readonly RateSample[] {
    return this.#samples;
  }

  /** Events without output still tell us when thinking blocks begin and end. */
  observe(type: string, delta: string, now = this.#clock.now()): void {
    if (this.#end !== null) return;
    const output = delta !== "" && isDeltaKind(type);
    this.#reasoning.note(type, output, now);
    if (!output) return;
    const { characters, tokens } = sizeOf(delta);
    this.#first ??= now;
    this.#characters[outputKind(type)] += characters;
    this.#tokens.all += tokens;
    if (type === "thinking_delta") this.#tokens.thinking += tokens;
    if (now - this.#first <= HELD_MS) this.#tokens.held += tokens;
    else this.#rolling.add(tokens, now);
  }

  sample(force = false): void {
    if (this.#start === null) return;
    const now = this.#end ?? this.#clock.now();
    const elapsedMs = now - this.#start;
    const passed = elapsedMs - this.#lastSample;
    if (passed <= 0 || (!force && passed < REFRESH_MS)) return;
    this.#lastSample = elapsedMs;
    this.#samples.push({ elapsedMs, tps: this.#rate(now), observedCharacters: { ...this.#characters } });
  }

  acknowledgeSamples(): void {
    this.#samples = [];
  }

  finish(): void {
    this.#end ??= this.#clock.now();
  }

  view(): Measurement {
    const now = this.#end ?? this.#clock.now();
    return {
      ttftMs: this.#start !== null && this.#first !== null ? this.#first - this.#start : null,
      responseMs: this.#start !== null ? now - this.#start : null,
      streamMs: this.#first !== null ? now - this.#first : null,
      observedTokens: this.#tokens.all,
      heldTokens: this.#tokens.held,
      reasoningLeadShare: this.#reasoning.share(now),
      liveTps: this.#rate(now),
    };
  }

  #rate(now: number): number | null {
    const { all, held, thinking } = this.#tokens;
    if (this.#start === null || this.#first === null || all === held) return null;
    const stream = now - this.#first;
    const ms = stream - HELD_MS;
    if (ms < MIN_DECODE_MS || delayedReasoning(this.#first - this.#start, stream, thinking, all)) return null;
    return perSecond(this.#rolling.at(now), Math.min(WINDOW_MS, ms));
  }
}
