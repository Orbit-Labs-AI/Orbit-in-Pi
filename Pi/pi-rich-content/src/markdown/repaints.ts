/** So many new pictures are worth a layout of their own, and the cache need not hold more of them for one answer. */
const MANY = 64;

/** The components that wait for pictures: each for the ones it named, or for whatever comes next. */
export class Repaints<T extends object, Picture> {
  readonly #index = new WeakMap<T, WeakRef<T>>();
  readonly #live = new Set<WeakRef<T>>();
  readonly #waiting = new Map<WeakRef<T>, Map<string, Picture> | "anything">();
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
    // A weak reference, so that waiting doesn't retain old cards.
    const ref = new WeakRef(component);
    this.#index.set(component, ref);
    this.#live.add(ref);
    return ref;
  }

  wait(component: T, picture?: Picture) {
    const ref = this.track(component);
    const known = this.#waiting.get(ref);
    if (!picture) this.#waiting.set(ref, "anything");
    else if (!known) this.#waiting.set(ref, new Map([[JSON.stringify(picture), picture]]));
    else if (known !== "anything") known.set(JSON.stringify(picture), picture);
  }

  /**
   * Lays out again where a picture has come that the user can see, and elsewhere once the last one is there. The answers
   * of a long chat wait for hundreds of formulas, many of them for the same.
   */
  refresh(
    invalidate: (this: T) => void,
    awaited: (picture: Picture, component: T) => boolean,
    seen: (component: T) => boolean,
  ) {
    let count = 0;
    for (const [ref, pictures] of this.#waiting) {
      const component = ref.deref();
      if (component && pictures !== "anything") {
        let missing = 0;
        for (const picture of pictures.values()) if (awaited(picture, component)) missing++;
        const come = pictures.size - missing;
        if (!come || (missing && come < MANY && !seen(component))) continue;
      }
      this.#waiting.delete(ref);
      if (!component) continue;
      invalidate.call(component);
      count++;
    }
    return count;
  }

  forget() {
    this.#waiting.clear();
  }

  clear(invalidate: (this: T) => void) {
    // Purge cached placeholders even from components retained by Pi across /reload.
    for (const ref of this.#live) {
      const component = ref.deref();
      if (component) invalidate.call(component);
    }
    this.#live.clear();
    this.#waiting.clear();
  }
}
