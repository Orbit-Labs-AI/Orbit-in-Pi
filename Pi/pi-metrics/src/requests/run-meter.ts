import { randomUUID } from "node:crypto";
import { perSecond } from "../numbers.ts";
import type { Clock } from "./request-meter.ts";
import type { RunRecord, RunSummary } from "./run-record.ts";
import { Coverage, type Decoded } from "./throughput.ts";

export class RunMeter {
  readonly id = randomUUID();
  readonly #clock: Clock;
  readonly #start: number | null;
  readonly #coverage = new Coverage();
  readonly #tools = new Set<string>();
  #first: number | null = null;
  #busySince = 0;
  #busyMs = 0;
  #pending: Decoded = null;

  constructor(started = true, clock: Clock = performance) {
    this.#clock = clock;
    this.#start = started ? clock.now() : null;
  }

  observe(now = this.#clock.now()): void {
    this.#first ??= now;
  }

  /** Pi may still correct a reply's usage before storing it. */
  preview(decoded: Decoded): void {
    this.#pending = decoded;
  }

  completeRequest(decoded: Decoded): void {
    this.#pending = null;
    this.#coverage.add(decoded);
  }

  startTool(id: string): void {
    if (!this.#tools.size) this.#busySince = this.#clock.now();
    this.#tools.add(id);
  }

  endTool(id: string): void {
    if (this.#tools.delete(id) && !this.#tools.size) this.#busyMs += this.#clock.now() - this.#busySince;
  }

  get rate(): number | null {
    const { outputTokens, streamMs } = this.#coverage;
    if (!this.#pending) return this.#coverage.rate;
    const [tokens, ms] = this.#pending;
    return perSecond(outputTokens + tokens, streamMs + ms);
  }

  view(): RunRecord {
    return { ...this.summary(null), state: "running", effectiveTps: this.rate };
  }

  summary(aborted: boolean | null): RunSummary {
    const busy = this.#busyMs + (this.#tools.size ? this.#clock.now() - this.#busySince : 0);
    return {
      run: this.id,
      ttftMs: this.#first !== null && this.#start !== null ? Math.round(this.#first - this.#start) : null,
      toolMs: Math.round(busy),
      aborted,
    };
  }
}
