import type { AcpContentBlock, AcpEditDiff, AcpPlanEntry, ArtifactWriteMeta, AskQuestionItem } from "./acp/types.ts";

// What this package writes into Pi's sessions. Old sessions hold these types and shapes, so they stay readable.

export const AGY_ENTRY_TYPE = "antigravity-event";
export const AGY_STEER_ENTRY_TYPE = "antigravity-steer";
export const AGY_BACKGROUND_MESSAGE_TYPE = "antigravity-background";
/** Also recognize these entry IDs when opening an older transcript. */
export const LEGACY_ENTRY_TYPES = { event: "orbit-agy-event", steer: "orbit-agy-steer" } as const;

/** Text the model of AGY has seen already stands in Pi's transcript behind one of these marks, and is not sent again. */
export const STEER_TRANSCRIPT_PREFIX = "[Antigravity live steer]";
export const BACKGROUND_TRANSCRIPT_PREFIX = "[Antigravity background reply]";
const STEER_PREFIXES = [STEER_TRANSCRIPT_PREFIX, "[Orbit AGY live steer]"];

const prefixIn = (text: string, prefixes: readonly string[]): string | undefined =>
  prefixes.find((prefix) => text.trimStart().startsWith(prefix));

export const steerPrefixOf = (text: string): string | undefined => prefixIn(text, STEER_PREFIXES);

export const deliveredPrefixOf = (text: string): string | undefined =>
  prefixIn(text, [...STEER_PREFIXES, BACKGROUND_TRANSCRIPT_PREFIX]);

/** A message the user sent into a running turn, stored as a custom entry in older transcripts. */
export interface SteerEntry {
  readonly text: string;
  readonly via: string;
  readonly imageCount?: number;
}

export interface SteerDetails {
  readonly via: string;
  readonly imageCount?: number;
  readonly timestamp: number;
}

export interface BackgroundDetails {
  readonly agySessionId: string;
  readonly tools: readonly { name: string; status: string; title?: string }[];
  readonly steps: number;
  readonly usage: { input: number; output: number; cacheRead: number; costUsd: number };
}

interface EventOf<K extends string> {
  readonly kind: K;
  readonly timestamp?: number;
}

export interface ToolCallEvent extends EventOf<"tool_call"> {
  readonly toolCallId?: string;
  readonly name?: string;
  readonly title?: string;
  readonly status?: string;
  readonly mcpServer?: string;
  readonly args?: Record<string, unknown>;
  readonly output?: string;
  readonly diff?: AcpEditDiff;
  readonly allDiffs?: readonly AcpEditDiff[];
  readonly artifactMeta?: ArtifactWriteMeta;
  readonly askQuestions?: readonly AskQuestionItem[];
  /** The plan of an `exit_plan_mode` in sessions of early releases. */
  readonly planText?: string;
}

export interface PlanEvent extends EventOf<"plan"> {
  readonly planEntries?: readonly AcpPlanEntry[];
  readonly planText?: string;
}

export interface SwarmEvent extends EventOf<"swarm_activity"> {
  readonly swarmTitle?: string;
  readonly swarmMembers?: readonly {
    readonly name: string;
    readonly role: string;
    readonly phase: string;
    readonly model?: string;
    readonly killed?: boolean;
  }[];
}

export type AgyEvent =
  | ToolCallEvent
  | PlanEvent
  | SwarmEvent
  | (EventOf<"content_block"> & { readonly block?: AcpContentBlock })
  | (EventOf<"mode_change"> & { readonly mode?: string })
  | (EventOf<"unknown_update"> & { readonly name?: string; readonly raw?: unknown })
  | (EventOf<"notice"> & { readonly text?: string });
