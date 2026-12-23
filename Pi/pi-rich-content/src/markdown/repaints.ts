// A component can wait on several workers at once. One weak reference covers all of them without retaining old cards.
export class Repaints<T extends object> {
  readonly #index = new WeakMap<T, WeakRef<T>>();
  readonly #live = new Set<WeakRef<T>>();
  #waiting = new Set<WeakRef<T>>();
  #sweepAt = 128;

  track(component: T) {
    const known = this.#index.get(component);
    if (known) return known;
    if (this.#live.size >= this.#sweepAt) {
      for (const ref of this.#live)
        if (!ref.deref()) {
          this.#live.delete(ref);
          this.#waiting.delete(ref);
        }
      this.#sweepAt = Math.max(128, this.#live.size * 2);
    }
    const ref = new WeakRef(component);
    this.#index.set(component, ref);
    this.#live.add(ref);
    return ref;
  }

  wait(component: T) {
    this.#waiting.add(this.track(component));
  }

  refresh(invalidate: (this: T) => void) {
    if (!this.#waiting.size) return 0;
    const batch = this.#waiting;
    this.#waiting = new Set();
    return this.#invalidate(batch, invalidate);
  }

  clear(invalidate: (this: T) => void) {
    // Purge cached placeholders even from components retained by Pi across /reload.
    this.#invalidate(this.#live, invalidate);
    this.#live.clear();
    this.#waiting.clear();
  }

  #invalidate(batch: Set<WeakRef<T>>, invalidate: (this: T) => void) {
    let count = 0;
    for (const ref of batch) {
      const component = ref.deref();
      if (!component) continue;
      invalidate.call(component);
      count++;
    }
    return count;
  }
}
