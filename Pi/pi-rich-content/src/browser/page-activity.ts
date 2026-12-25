import { JobQueue } from "../kit/process-state.ts";
import { HANG_MS, unanswered, type PageSession } from "./page-session.ts";

interface Hooks {
  /** Keeps what the page stored, before it stops running. */
  save(): Promise<void>;
  /** It is stuck in a script, so nothing can put it to sleep. */
  hangs(): Error;
}

/** A new window runs until its first visibility decision. Reading a page keeps it alive but does not show it. */
export class PageActivity {
  readonly #session: PageSession;
  readonly #hooks: Hooks;
  readonly #changes = new JobQueue();
  #shown: boolean | undefined;
  #holds = 0;
  #active: boolean | undefined = true;

  constructor(session: PageSession, hooks: Hooks, window: boolean) {
    this.#session = session;
    this.#hooks = hooks;
    if (window) this.#shown = true;
  }

  /** Only a confirmed active page can be expected to run JavaScript. */
  get active(): boolean {
    return this.#active === true;
  }

  /** A preceding hide may already have saved storage and suspended script execution. */
  finish(): Promise<void> {
    return this.#changes.run(async () => {
      if (this.active && this.#session.open) await this.#hooks.save();
    });
  }

  get shown(): boolean {
    return this.#shown === true;
  }

  display(shown: boolean): Promise<void> {
    this.#shown = shown;
    return this.update();
  }

  /** A report may be the only reason this window exists. A stage or a native window decides otherwise. */
  inspect<T>(work: () => Promise<T>): Promise<T> {
    this.#shown ??= false;
    return this.hold(work);
  }

  async hold<T>(work: () => Promise<T>): Promise<T> {
    this.#holds++;
    try {
      await this.update();
      return await work();
    } finally {
      this.#holds--;
      await this.update();
    }
  }

  get #needed(): boolean {
    return this.#shown !== false || this.#holds > 0;
  }

  /** A dialog already suspends the page. Its answer checks again, without queuing a stale freeze behind it. */
  update(): Promise<void> {
    return this.#changes.run(async () => {
      const session = this.#session;
      if (this.#active === this.#needed || !session.open || session.waiting) return;
      if (!this.#needed) await this.#hooks.save();
      const active = this.#needed;
      if (active === this.#active || !session.open || session.waiting) return;
      // Focus lives in the renderer, freezing in the browser. Never ask a suspended renderer for a reply.
      this.#active = undefined;
      if (active) await session.callNow("Page.setWebLifecycleState", { state: "active" });
      try {
        await session.callNow("Emulation.setFocusEmulationEnabled", { enabled: active }, HANG_MS);
      } catch (error) {
        throw unanswered(error) ? this.#hooks.hangs() : error;
      }
      if (!active) await session.callNow("Page.setWebLifecycleState", { state: "frozen" });
      this.#active = active;
    });
  }
}
