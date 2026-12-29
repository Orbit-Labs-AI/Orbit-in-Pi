import type { CallState } from "./acp/tool-calls.ts";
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
  /** Who gets it; missing in sessions of releases up to 0.1.0. */
  readonly to?: string;
  readonly imageCount?: number;
  readonly timestamp: number;
}

/** The agent of a conversation that has no team, and the user. */
export const AGY = "AGY";
export const YOU = "you";

/** Who speaks or acts, as it was known when that was written. */
export interface Speaker {
  readonly name: string;
  readonly role?: string;
  readonly model?: string;
  readonly task?: string;
  readonly conversationId?: string;
}

export interface BackgroundDetails {
  readonly agySessionId: string;
  /** Missing in sessions of releases up to 0.1.0. */
  readonly from?: Speaker;
  /** The content ends with a line for each. */
  readonly tools: readonly { name: string; status: string; title?: string }[];
  readonly steps: number;
  readonly usage: { input: number; output: number; cacheRead: number; costUsd: number };
}

interface EventOf<K extends string> {
  readonly kind: K;
  readonly timestamp?: number;
  /** Missing in sessions of releases up to 0.1.0, and where this package itself says something. */
  readonly from?: Speaker;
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

/** One of several calls that share a line. Its result is not kept: AGY's own records have it. */
export interface CallLine {
  readonly name: string;
  readonly state: CallState;
  readonly about?: string;
  readonly path?: string;
}

/** What an agent did since it was told of last. */
export interface AgentWork {
  readonly calls?: readonly CallLine[];
  /** Calls before these, when there were too many. */
  readonly earlier?: number;
  /** How the agent stood after them, unless it went on. */
  readonly state?: string;
  readonly reason?: string;
  /** The last step of its conversation that is told with this. */
  readonly step?: number;
  /** The conversation of the coordinator it works for. */
  readonly team?: string;
}

/** Calls that need no card of their own, and that no message follows. */
export interface ToolCallsEvent extends EventOf<"tool_calls">, AgentWork {
  readonly from: Speaker;
}

/** What one agent says to others after its work; without a text, whose reply follows. */
export interface AgentMessageEvent extends EventOf<"agent_message">, AgentWork {
  readonly from: Speaker;
  /** Names; none when it is for whoever reads the board. */
  readonly to: readonly string[];
  readonly text?: string;
  readonly isBrief?: true;
  readonly seq?: number;
  /** The conversation of the agent that starts with it. */
  readonly starts?: string;
}

export interface PlanEvent extends EventOf<"plan"> {
  readonly planEntries?: readonly AcpPlanEntry[];
  readonly planText?: string;
}

/** A Swarm at its end; releases up to 0.0.20 wrote one whenever it changed. */
export interface SwarmEvent extends EventOf<"swarm_activity"> {
  readonly swarmTitle?: string;
  readonly swarmMembers?: readonly (Speaker & {
    readonly role: string;
    readonly phase: string;
    readonly killed?: boolean;
  })[];
  /** The conversation of its coordinator; missing where it says how the Swarm stood in between. */
  readonly team?: string;
  readonly isCutOff?: true;
  readonly messages?: number;
  readonly durationMs?: number;
}

export interface ContentEvent extends EventOf<"content_block"> {
  readonly block?: AcpContentBlock;
}

export type AgyEvent =
  | ToolCallEvent
  | ToolCallsEvent
  | AgentMessageEvent
  | PlanEvent
  | SwarmEvent
  | ContentEvent
  | (EventOf<"mode_change"> & { readonly mode?: string })
  | (EventOf<"unknown_update"> & { readonly name?: string; readonly raw?: unknown })
  | (EventOf<"notice"> & { readonly text?: string });
