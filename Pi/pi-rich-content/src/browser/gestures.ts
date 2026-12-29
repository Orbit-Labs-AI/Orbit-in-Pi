import type { Hit } from "./page-script.ts";

/** What a click or key of the user can make a page do outside itself, each once. */
const ONCE = {
  send: "One click sends one message.",
  open: "One click opens one address.",
  save: "One click saves one file.",
} as const;
type Act = keyof typeof ONCE;

type Target = Omit<Hit, "x" | "y">;

/** A click or key counts as the user's for this long: work a page does before it answers fits in it. */
const GESTURE_MS = 5000;

/** What the user does in a page, which decides what the page may do outside itself. */
export class UserGestures {
  #at = Number.NEGATIVE_INFINITY;
  #target: Promise<Target> = Promise.resolve({ filled: false });
  /** When the user last did something that only our own bar and marks heard of. */
  #apart = Number.NEGATIVE_INFINITY;
  readonly #spent = new Set<Act>();
  #touched = performance.now();
  #hiddenAt: number | undefined;
  #used = false;

  /** The user did something since the page was loaded, which another load would lose. */
  get used(): boolean {
    return this.#used;
  }

  get idleMs(): number {
    return performance.now() - this.#touched;
  }

  /** A click or key came in just now, so what the page does next is the user's. */
  get recent(): boolean {
    return performance.now() - this.#at < GESTURE_MS;
  }

  /** The same for what stands over the page, which also takes what the page does not get to hear. */
  get recentAnywhere(): boolean {
    return this.recent || performance.now() - this.#apart < GESTURE_MS;
  }

  get target(): Promise<Target> {
    return this.#target;
  }

  /** Out of sight a page stands still, and so does the time that its last click counts for. */
  hidden(): void {
    this.#hiddenAt ??= performance.now();
  }

  shown(): void {
    this.#touched = performance.now();
    if (this.#hiddenAt !== undefined) this.#at += this.#touched - this.#hiddenAt;
    this.#hiddenAt = undefined;
  }

  touch(): void {
    this.shown();
    this.#used = true;
  }

  begin(target: Promise<Target>): void {
    this.touch();
    this.#at = this.#touched;
    this.#target = target;
    this.#spent.clear();
  }

  /** The page did not hear of this click or key, and may do nothing because of it. */
  apart(): void {
    this.touch();
    this.expire();
    this.#apart = this.#touched;
  }

  goOn(): void {
    this.touch();
    this.#at = this.#touched;
  }

  /** What the page does from here on is nobody's wish. */
  expire(): void {
    this.#at = Number.NEGATIVE_INFINITY;
  }

  reset(): void {
    this.expire();
    this.#used = false;
  }

  /** Uses the latest click or key for this; it stands for it once. Returns the objection, if there is one. */
  spend(act: Act): string | undefined {
    if (this.#spent.has(act)) return ONCE[act];
    this.#spent.add(act);
    return undefined;
  }

  /** Whether the user did something that lets the page send or save: a click on something in it, or a key in a field. */
  async allows(act: "send" | "save"): Promise<{ yes: boolean; objection?: string }> {
    const target = this.#target;
    if (this.recent) {
      const objection = this.spend(act);
      if (objection) return { yes: false, objection };
      if ((await target).filled) return { yes: true };
    }
    return { yes: false };
  }
}
