interface Running<T> {
  readonly result: Promise<T>;
  readonly controller: AbortController;
  waiting: number;
}

/** One request for several callers, cancelled only when none of them waits any more. */
export class SharedRequest<T> {
  #running: Running<T> | undefined;

  get running(): boolean {
    return this.#running !== undefined;
  }

  /** Undefined when `signal` aborts first. */
  async join(start: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T | undefined> {
    if (signal.aborted) return undefined;
    const request = (this.#running ??= this.#start(start));
    const { promise: left, resolve: leave } = Promise.withResolvers<undefined>();
    const giveUp = (): void => leave(undefined);
    signal.addEventListener("abort", giveUp, { once: true });
    request.waiting++;
    try {
      return await Promise.race([request.result, left]);
    } finally {
      signal.removeEventListener("abort", giveUp);
      if (--request.waiting === 0 && this.#running === request) {
        this.#running = undefined;
        request.controller.abort();
      }
    }
  }

  #start(start: (signal: AbortSignal) => Promise<T>): Running<T> {
    const controller = new AbortController();
    const result = start(controller.signal).finally(() => {
      if (this.#running?.controller === controller) this.#running = undefined;
    });
    return { result, controller, waiting: 0 };
  }
}
