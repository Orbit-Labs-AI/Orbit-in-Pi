import type { ExtensionAPI, ExtensionContext, SessionShutdownEvent } from "@earendil-works/pi-coding-agent";
import { processState } from "./process-state.ts";

/** How long all Orbit plugins together may hold up a Pi that quits. */
const PATIENCE_MS = 2000;

// Each packed plugin has a copy of the kit. Pi hands them all the same event.
const deadlines = processState(
  "orbit.quit.deadlines.v1",
  () => new WeakMap<object, number>(),
  (known): known is WeakMap<object, number> => known instanceof WeakMap,
);

type Stop = (event: SessionShutdownEvent, ctx: ExtensionContext) => unknown;

async function inTime(stop: Stop, event: SessionShutdownEvent, ctx: ExtensionContext): Promise<void> {
  const now = Date.now();
  const deadline = deadlines.get(event) ?? now + PATIENCE_MS;
  deadlines.set(event, deadline);
  const late = Promise.withResolvers<void>();
  // After the deadline still start each cleanup, but do not add another timeout to Pi's way out.
  const timer = deadline > now ? setTimeout(late.resolve, deadline - now) : undefined;
  if (!timer) late.resolve();
  try {
    await Promise.race([stop(event, ctx), late.promise]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Pi asks its extensions to stop one after another and waits for each without a limit, while its last frame stands there.
 * A Pi that quits is not kept by what hangs in a plugin, such as a `rex` that never answers: that is left as after a
 * crash of Pi, when everything a plugin started ends by itself.
 */
export function quitsInTime(pi: ExtensionAPI): ExtensionAPI {
  const on = (name: string, handler: Stop): unknown => {
    const bounded: Stop = (event, ctx) => (event.reason === "quit" ? inTime(handler, event, ctx) : handler(event, ctx));
    return pi.on(name as "session_shutdown", (name === "session_shutdown" ? bounded : handler) as () => void);
  };
  return Object.create(pi, { on: { value: on } }) as ExtensionAPI;
}
