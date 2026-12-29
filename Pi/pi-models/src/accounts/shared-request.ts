import type { RefreshModelsContext } from "@earendil-works/pi-ai";

type Caller = Pick<RefreshModelsContext, "publish" | "signal">;
type Start = (shared: Caller) => Promise<void>;
type Waiting = Caller & { error?: unknown };

interface Running {
  readonly result: Promise<void>;
  readonly controller: AbortController;
  readonly callers: Set<Waiting>;
  reported: boolean;
}

/** Share both the fetch and the publication. Only a caller whose generation Pi accepts can commit the result. */
export class SharedRequest {
  #running: Running | undefined;

  async join({ signal, publish }: Caller, start: Start): Promise<void> {
    if (signal.aborted) return;
    const request = (this.#running ??= this.#start(start));
    const caller: Waiting = { signal, publish };
    request.callers.add(caller);
    const { promise: left, resolve: leave } = Promise.withResolvers<void>();
    const giveUp = (): void => {
      request.callers.delete(caller);
      // A replacement can start synchronously from the same abort.
      if (!request.callers.size && this.#running === request) {
        this.#running = undefined;
        request.controller.abort();
      }
      leave();
    };
    signal.addEventListener("abort", giveUp, { once: true });
    try {
      await Promise.race([request.result, left]);
    } catch (error) {
      if (!signal.aborted && !request.reported) {
        request.reported = true;
        throw error;
      }
    } finally {
      signal.removeEventListener("abort", giveUp);
    }
    if (!signal.aborted && "error" in caller) throw caller.error;
  }

  #start(start: Start): Running {
    const controller = new AbortController();
    const callers = new Set<Waiting>();
    const publish: Caller["publish"] = async (publication) => {
      for (const caller of callers) {
        if (caller.signal.aborted || "error" in caller) continue;
        try {
          if (await caller.publish(publication)) return true;
        } catch (error) {
          // A failed store belongs to its account. A sibling can still save this publication.
          if (!caller.signal.aborted) caller.error = error;
        }
      }
      return false;
    };
    const result = Promise.resolve()
      .then(() => start({ signal: controller.signal, publish }))
      .finally(() => {
        if (this.#running?.controller === controller) this.#running = undefined;
      });
    return { result, controller, callers, reported: false };
  }
}
