import type { StepCostBreakdown } from "../models/types.ts";

export interface ChildConversation {
  readonly conversationId: string;
  readonly tool: string;
  /** The role AGY gave the agent, such as "Team Member One". */
  readonly role?: string;
  readonly task?: string;
  /** The step that started it, whose arguments have all of that. */
  readonly stepIdx: number;
}

/** One request of AGY to its model, from the conversation's database. */
export interface StepTelemetry {
  readonly stepIdx: number;
  /** AGY compacted the conversation by itself. */
  readonly isCompaction?: true;
  /** AGY still writes it, so its numbers are not the last ones. */
  readonly unfinished?: true;
  readonly modelEnum: number;
  readonly modelSlug: string;
  readonly modelLabel: string;
  /** Without what came from the cache. */
  readonly inputTokens: number;
  /** With the reasoning. */
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  /** All of them together: how full the context was. */
  readonly totalTokens: number;
  /** Where the backend compacts; 0 when it does not say. */
  readonly contextLimit: number;
  readonly ttftMs: number | null;
  readonly streamMs: number | null;
  readonly startedAtMs: number | null;
  readonly endedAtMs: number | null;
  readonly cost: StepCostBreakdown;
}

export interface ContextBreakdown {
  readonly occupancyTokens: number;
  readonly contextWindow: number;
  readonly compactionLimit: number;
  readonly stepCount: number;
  readonly compactionCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly cacheHitRate: number;
  readonly costUsd: number;
  readonly model: string;
}

export interface AgyInputs {
  readonly prompts: number;
  readonly toolResults: number;
}
