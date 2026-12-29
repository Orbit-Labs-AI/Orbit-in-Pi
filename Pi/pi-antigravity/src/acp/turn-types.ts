import type { AcpProfile } from "../agy/types.ts";
import type { SteerMode } from "../settings.ts";
import type { AcpContentBlock, AcpPromptUsage, AcpUpdateEvent } from "./types.ts";

export type McpToolResultContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

export interface McpToolResult {
  content: McpToolResultContent[];
  isError?: boolean;
}

export interface BridgeToolCall {
  readonly callId: string;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  reject(error: Error): void;
}

export interface TurnOutcome {
  readonly sessionId: string;
  readonly profile: AcpProfile;
  readonly status: "ok" | "error" | "aborted";
  readonly stopReason: string;
  readonly usage?: AcpPromptUsage;
  readonly error?: string;
}

/** News of a conversation. The list of its commands is none: the connection keeps that itself. */
export type TurnUpdate = Exclude<AcpUpdateEvent, { type: "available_commands" }>;

export type TurnActivity =
  | TurnUpdate
  | { type: "bridge_call"; call: BridgeToolCall }
  /** What follows answers a steer that cut the turn off. */
  | { type: "steer_boundary" };

export interface SteerDeliveryResult {
  readonly delivered: boolean;
  readonly via: "concurrent-prompt" | "interrupt-prompt" | "none";
  readonly reason?: string;
}

export interface TurnHandle {
  readonly id: string;
  readonly profile: AcpProfile;
  readonly sessionId: string;
  readonly outcome: Promise<TurnOutcome>;
  /** What AGY did next; null once the turn has ended. */
  next(): Promise<TurnActivity | null>;
  nextWithin(ms: number): Promise<TurnActivity | null>;
  pushBridgeCall(call: BridgeToolCall): void;
  noteUnparked(): void;
  /** Whether the user is asked something, during which silence means nothing. */
  readonly isPaused: boolean;
  steer(blocks: AcpContentBlock[], mode?: SteerMode): Promise<SteerDeliveryResult>;
  cancel(): Promise<void>;
}
