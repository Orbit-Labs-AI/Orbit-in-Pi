import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { MetricsEngine } from "./engine.ts";

const FAILED = "Pi Metrics could not save measurements.";

/** The only one that writes into the session: measurements, never messages, so nothing of it reaches the model. */
export class SessionWriter {
  readonly #pi: Pick<ExtensionAPI, "appendEntry">;
  readonly #engine: MetricsEngine;
  readonly #failed: () => void;

  constructor(pi: Pick<ExtensionAPI, "appendEntry">, engine: MetricsEngine, failed: () => void) {
    this.#pi = pi;
    this.#engine = engine;
    this.#failed = failed;
  }

  /** False when Pi could not keep the entry, which the user is told once. */
  save(type: string, data: unknown, ctx: ExtensionContext): boolean {
    try {
      this.#pi.appendEntry(type, data);
      this.#engine.passOwnEntry(ctx);
      return true;
    } catch {
      this.#warn(ctx);
      this.#engine.recordingFailed = true;
      this.#failed();
      return false;
    }
  }

  /** For what the handler of an event saves: Pi reports the errors of handlers. */
  require(type: string, data: unknown, ctx: ExtensionContext): void {
    if (!this.save(type, data, ctx)) throw new Error(FAILED);
  }

  #warn(ctx: ExtensionContext): void {
    try {
      if (!this.#engine.recordingFailed && ctx.hasUI) ctx.ui.notify(FAILED, "warning");
    } catch {
      // Pi replaced the session.
    }
  }
}
