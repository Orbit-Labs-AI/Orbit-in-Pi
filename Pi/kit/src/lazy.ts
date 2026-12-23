import { setTimeout as delay } from "node:timers/promises";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

type Lazy<T> = () => Promise<T>;
const pending = new Map<Lazy<unknown>, "all" | "tui">();

export function lazy<T>(load: Lazy<T>, scope: "all" | "tui" = "all"): Lazy<T> {
  let loaded: Promise<T> | undefined;
  const get = (): Promise<T> => (loaded ??= Promise.resolve().then(load));
  pending.set(get, scope);
  return get;
}

// A long-running Pi can outlive an update that replaces its package on disk.
export async function loadRest(afterMs = 1000, mode: ExtensionContext["mode"] = "tui"): Promise<void> {
  if (afterMs > 0) await delay(afterMs, undefined, { ref: false });
  while (pending.size) {
    const batch = [...pending].flatMap(([load, scope]) => (scope === "all" || mode === "tui" ? [load] : []));
    if (!batch.length) break;
    for (const load of batch) pending.delete(load);
    await Promise.allSettled(batch.map((load) => load()));
  }
}
