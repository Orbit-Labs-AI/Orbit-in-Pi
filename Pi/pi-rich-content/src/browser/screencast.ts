import { JobQueue } from "../kit/process-state.ts";
import type { PageSession } from "./page-session.ts";

/** The least time between frames while the page is used, and once nobody has touched it for a while. */
const FRAME_MS = 60;
const RESTING_FRAME_MS = 160;
const RESTING_AFTER_MS = 30_000;
/** Nothing moved for this long: the page has come to rest. */
const SETTLED_MS = 1000;

export interface FrameSize {
  readonly widthPx: number;
  readonly heightPx: number;
}
export type ShowFrame = (png: string) => number;

/** The pictures Chrome sends of a page, at a pace the terminal can follow. */
export class Screencast {
  readonly #session: PageSession;
  readonly #idleMs: () => number;
  readonly #transitions = new JobQueue();
  #sending = false;
  #cast: { readonly size: FrameSize; readonly show: ShowFrame } | undefined;
  #last: string | undefined;
  #pending: string | undefined;
  #next = 0;
  #opening = 0;
  #responsiveUntil = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #settling: ReturnType<typeof setTimeout> | undefined;
  readonly #held: number[] = [];

  constructor(session: PageSession, idleMs: () => number) {
    this.#session = session;
    this.#idleMs = idleMs;
  }

  get running(): boolean {
    return this.#cast !== undefined;
  }

  start(size: FrameSize, show: ShowFrame): Promise<void> {
    this.drop();
    this.#cast = { size, show };
    this.#opening = 3;
    return this.restart();
  }

  /** Begins anew with a picture of the page as it is now, unless it was stopped meanwhile. */
  restart(): Promise<void> {
    this.#settle();
    return this.#begin();
  }

  /**
   * A stream that began while the page was painting can leave Chrome looking for a change fifty times a second, for as
   * long as nothing changes. One that begins in a page at rest does not, so it begins once more there.
   */
  #settle(): void {
    clearTimeout(this.#settling);
    this.#settling = setTimeout(() => {
      this.#settling = undefined;
      void this.#begin().catch(() => undefined);
    }, SETTLED_MS).unref();
  }

  #begin(): Promise<void> {
    const cast = this.#cast;
    return this.#transitions.run(async () => {
      if (cast !== this.#cast) return;
      if (this.#sending) {
        this.#sending = false;
        await this.#session.call("Page.stopScreencast");
        this.#clear();
      }
      if (!cast || cast !== this.#cast) return;
      this.#sending = true;
      const { widthPx, heightPx } = cast.size;
      try {
        await this.#session.call("Page.startScreencast", { format: "png", maxWidth: widthPx, maxHeight: heightPx });
      } catch (error) {
        this.#sending = false;
        if (cast === this.#cast) this.drop();
        throw error;
      }
    });
  }

  drop(): void {
    clearTimeout(this.#settling);
    this.#settling = undefined;
    this.#cast = undefined;
    this.#last = undefined;
    this.#clear();
  }

  stop(): Promise<void> {
    this.drop();
    return this.#begin();
  }

  /** Real input needs a free slot even if Chrome has just sent a burst of animation frames. */
  input(): void {
    if (this.#settling) this.#settle();
    const now = performance.now();
    if (now >= this.#responsiveUntil) this.#next = 0;
    this.#responsiveUntil = now + FRAME_MS * 2;
    for (const id of this.#held) this.#ack(id);
    this.#held.length = 0;
  }

  frame({ data, sessionId }: { data?: unknown; sessionId?: unknown }): void {
    if (!this.#cast || !this.#sending || typeof sessionId !== "number") return;
    if (this.#settling) this.#settle();
    // Chrome drops a change when all three frames are in flight. Free a slot immediately during input;
    // otherwise pace the producer too, so a running animation does not encode frames nobody will see.
    if (performance.now() < this.#responsiveUntil || this.#opening) this.#ack(sessionId);
    else this.#held.push(sessionId);
    if (typeof data === "string") this.#pending = data === this.#last ? undefined : data;
    if (this.#timer && this.#pending && performance.now() >= this.#next) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
    if (!this.#timer) this.#pump();
  }

  #pump(): void {
    if (!this.#cast) return;
    this.#timer = undefined;
    const now = performance.now();
    const least = now < this.#responsiveUntil ? 0 : this.#idleMs() > RESTING_AFTER_MS ? RESTING_FRAME_MS : FRAME_MS;
    if (now >= this.#next) {
      const ack = this.#held.shift();
      if (ack !== undefined) this.#ack(ack);
      const data = this.#pending;
      this.#pending = undefined;
      if (data !== undefined) {
        this.#last = data;
        const spent = this.#cast.show(data);
        // The toolbar, the first canvas and the text above it can arrive in successive paints.
        if (this.#opening) this.#opening--;
        this.#next = now + Math.max(this.#opening ? 0 : least, spent * 3);
      }
    }
    if (this.#pending || this.#held.length) {
      const delay = this.#next > now ? this.#next - now : least;
      this.#timer = setTimeout(() => this.#pump(), Math.ceil(delay)).unref();
    }
  }

  #ack(sessionId: number): void {
    void this.#session.call("Page.screencastFrameAck", { sessionId }).catch(() => undefined);
  }

  #clear(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#pending = undefined;
    this.#held.length = 0;
    this.#next = 0;
  }
}
