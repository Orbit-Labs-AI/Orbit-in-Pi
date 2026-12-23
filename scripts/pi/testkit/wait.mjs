import { setTimeout as delay } from "node:timers/promises";

/** The first truthy answer of `check`; fails with `what` when there is none in time. */
export async function until(check, what = "the condition", { timeoutMs = 5_000, everyMs = 10 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline)
      throw new Error(`Timed out after ${timeoutMs} ms waiting for ${typeof what === "function" ? what() : what}`);
    await delay(everyMs);
  }
}
