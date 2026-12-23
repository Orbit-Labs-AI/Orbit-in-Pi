import { isRecord } from "../json.ts";
import { processState } from "../process-state.ts";
interface StripState {
  readonly blocks: Set<string>;
  queue: Promise<unknown>;
}

function isStripState(value: unknown): value is StripState {
  return isRecord(value) && value.blocks instanceof Set && value.queue instanceof Promise;
}

/** Shared by every Orbit package in a Pi process, whatever their versions: an incompatible change takes a new key. */
export const registry = (): StripState =>
  processState(
    "orbit.rex.side-strip.v1",
    () => ({ blocks: new Set<string>(), queue: Promise.resolve() }),
    isStripState,
  );
