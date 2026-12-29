import { isRecord } from "../json.ts";
import { processState } from "../process-state.ts";

export interface TrayItem {
  readonly key: string;
  readonly glyph: string;
  readonly tone: "accent" | "success" | "error" | "muted";
  readonly label: string;
  readonly active?: boolean;
  readonly since?: number;
  open(): void | Promise<void>;
}

export interface TraySource {
  /** Counted from the right: artifact, swarm, tasks. */
  readonly rank: number;
  readonly items: readonly TrayItem[];
  list(): void | Promise<void>;
}

interface Registry {
  readonly sources: Map<string, TraySource>;
  redraw?: () => void;
}

const valid = (value: unknown): value is Registry =>
  isRecord(value) && value.sources instanceof Map && (value.redraw === undefined || typeof value.redraw === "function");

// Packaged plugins each bring their own kit. Bump the key only for an incompatible change.
export const registry = (): Registry => processState<Registry>("orbit.tray.v1", () => ({ sources: new Map() }), valid);
