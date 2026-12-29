/** For steps whose failure changes nothing: the value of a promise, or undefined when it rejects. */
export async function orUndefined<T>(promise: Promise<T>): Promise<T | undefined> {
  try {
    return await promise;
  } catch {
    return undefined;
  }
}

/** How long a call that was stopped may go on. What it has begun ends in that time, unless tmux hangs. */
const STOPPED_MS = 1000;

/** What a call gives, or a failure soon after it was stopped: Pi waits for the calls it aborts, also when it quits. */
export async function unlessStopped<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  const late = Promise.withResolvers<never>();
  let timer: NodeJS.Timeout | undefined;
  const stop = (): void => {
    timer = setTimeout(() => late.reject(new Error("Stopped before tmux answered")), STOPPED_MS);
  };
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([work, late.promise]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}
