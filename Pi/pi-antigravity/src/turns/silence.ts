import { isActiveStatus } from "../acp/tool-calls.ts";
import { Timer } from "../system/timer.ts";
import type { Silence } from "../transcript/widget.ts";

const AFTER_MS = 3_000;
const EVERY_MS = 1_000;

interface SilenceOptions {
  readonly modelId: string;
  readonly isPaused: () => boolean;
  readonly tell: (silence: Silence | undefined) => void;
  readonly afterMs?: number;
  readonly everyMs?: number;
}

/** Tells how long AGY has not said anything, unless one of its tools runs or the user is asked. */
export class SilenceWatch {
  readonly #options: SilenceOptions;
  readonly #timer = new Timer();
  readonly #tools = new Set<string>();
  #phase: Silence["phase"] = "thinking";
  #since = Date.now();
  #told = false;

  constructor(options: SilenceOptions) {
    this.#options = options;
  }

  /** AGY said something, or begins to; from now on it is silent again. */
  heard(phase: Silence["phase"] = "thinking"): void {
    const { afterMs = AFTER_MS, everyMs = EVERY_MS } = this.#options;
    this.#phase = phase;
    this.#since = Date.now();
    this.#hide();
    this.#timer.after(afterMs, () => {
      if (this.#look()) this.#timer.every(everyMs, () => this.#look());
    });
  }

  tool(id: string, status: string): void {
    if (isActiveStatus(status)) {
      this.#tools.add(id);
      this.#hide();
    } else if (this.#tools.delete(id) && !this.#tools.size) this.heard();
  }

  stop(): void {
    this.#timer.stop();
    this.#hide();
  }

  /** Tells of the silence; false when there is none, and it begins anew. */
  #look(): boolean {
    const { tell, modelId, isPaused } = this.#options;
    if (this.#tools.size || isPaused()) {
      this.heard(this.#phase);
      return false;
    }
    this.#told = true;
    tell({ elapsedMs: Date.now() - this.#since, modelId, phase: this.#phase });
    return true;
  }

  #hide(): void {
    if (this.#told) this.#options.tell(undefined);
    this.#told = false;
  }
}
