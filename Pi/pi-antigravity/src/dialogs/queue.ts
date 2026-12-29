import type { ExtensionContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { lazy } from "../kit/lazy.ts";
import { JobQueue } from "../kit/process-state.ts";

const rested = lazy(() => import("./rested.ts"), "tui");

export interface Prompt {
  readonly ui: ExtensionUIContext;
  readonly signal: AbortSignal;
}

const queues = new WeakMap<ExtensionUIContext, { jobs: JobQueue; lifetime: AbortController }>();

/** A request can end while waiting behind another conversation. Reply immediately, without opening its dialog later. */
export async function inDialog<T>(
  { ui, signal: turn }: Pick<ExtensionContext, "ui" | "signal">,
  request: AbortSignal | undefined,
  run: (prompt: Prompt) => Promise<T>,
): Promise<T | undefined> {
  let queue = queues.get(ui);
  if (!queue) {
    queue = { jobs: new JobQueue(), lifetime: new AbortController() };
    queues.set(ui, queue);
  }
  // The UI's streaming turn may have nothing to do with a background worker.
  const owner = request ?? turn;
  const signal = owner ? AbortSignal.any([queue.lifetime.signal, owner]) : queue.lifetime.signal;
  if (signal.aborted) return undefined;
  const dismissed = Promise.withResolvers<undefined>();
  const abort = () => dismissed.resolve(undefined);
  signal.addEventListener("abort", abort, { once: true });
  try {
    const job = queue.jobs.run(async () => {
      const { restedUi } = await rested();
      return signal.aborted ? undefined : Promise.race([dismissed.promise, run({ ui: restedUi(ui), signal })]);
    });
    const answer = await Promise.race([dismissed.promise, job]);
    return signal.aborted ? undefined : answer;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export function cancelDialogs(ui: ExtensionUIContext): void {
  queues.get(ui)?.lifetime.abort();
  queues.delete(ui);
}
