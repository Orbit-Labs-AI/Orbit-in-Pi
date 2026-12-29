import { isRecord } from "../json.ts";
import { processState } from "../process-state.ts";
import type { PaneRole } from "./layout.ts";

export interface PaneMark {
  save(block: string): void;
  forget(block: string): void;
}

interface StripState {
  readonly blocks: Set<string>;
  roles?: Map<string, PaneRole>;
  marks?: Map<string, PaneMark>;
  queue: Promise<unknown>;
}

function isStripState(value: unknown): value is StripState {
  return (
    isRecord(value) &&
    value.blocks instanceof Set &&
    (value.roles === undefined || value.roles instanceof Map) &&
    (value.marks === undefined || value.marks instanceof Map) &&
    value.queue instanceof Promise
  );
}

/** Shared by every Orbit package in a Pi process, whatever their versions: an incompatible change takes a new key. */
export const registry = (): StripState =>
  processState<StripState>(
    "orbit.rex.side-strip.v1",
    () => ({ blocks: new Set<string>(), queue: Promise.resolve() }),
    isStripState,
  );
