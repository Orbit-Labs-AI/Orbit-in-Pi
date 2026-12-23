import { JobQueue } from "../kit/process-state.ts";
import type { PageSession } from "./page-session.ts";

/** The least time between frames while the page is used, and once nobody has touched it for a while. */
const FRAME_MS = 60;
const RESTING_FRAME_MS = 160;
const RESTING_AFTER_MS = 30_000;

export interface FrameSize {
  readonly widthPx: number;
  readonly heightPx: number;
}
export type ShowFrame = (png: string) => number;

/** The pictures Chrome sends of a page, at a pace the terminal can follow. */
export class Screencast {
  readonly #session: PageSession;
  readonly #idleMs: () => number;
  /** Starting and stopping, one after another: the last wish decides, whatever is still on its way. */
  readonly #transitions = new JobQueue();
  #sending = false;
  #cast: { readonly size: FrameSize; readonly show: ShowFrame } | undefined;
  #paced: Promise<void> = Promise.resolve();

  constructor(session: PageSession, idleMs: () => number) {
    this.#session = session;
    this.#idleMs = idleMs;
  }

  get running(): boolean {
    return this.#cast !== undefined;
  }

  start(size: FrameSize, show: ShowFrame): Promise<void> {
    this.#cast = { size, show };
    this.#paced = Promise.resolve();
    return this.restart();
  }

  /** Begins anew with a picture of the page as it is now, unless it was stopped meanwhile. */
  restart(): Promise<void> {
    return this.#transitions.run(async () => {
      if (this.#sending) await this.#session.call("Page.stopScreencast");
      this.#sending = false;
      const size = this.#cast?.size;
      if (!size) return;
      this.#sending = true;
      const limits = { format: "png", maxWidth: size.widthPx, maxHeight: size.heightPx };
      await this.#session.call("Page.startScreencast", limits);
    });
  }

  drop(): void {
    this.#cast = undefined;
  }

  stop(): Promise<void> {
    this.drop();
    return this.restart();
  }

  frame({ data, sessionId }: { data?: unknown; sessionId?: unknown }): void {
    const spent = this.#cast && typeof data === "string" ? this.#cast.show(data) : 0;
    // Chrome sends another frame once one is acknowledged: a slow terminal or an idle animation gets fewer. It has up to
    // three under way, so their pauses follow one another.
    this.#paced = this.#paced
      .then(async () => {
        const least = this.#idleMs() > RESTING_AFTER_MS ? RESTING_FRAME_MS : FRAME_MS;
        await new Promise((resolve) => setTimeout(resolve, Math.max(least, spent * 3)).unref());
        await this.#session.call("Page.screencastFrameAck", { sessionId });
      })
      .catch(() => undefined);
  }
}
