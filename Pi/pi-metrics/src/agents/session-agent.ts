import type { AgentMode } from "../contract/observation.ts";
import type { AgentStatus } from "../protocol/snapshot.ts";
import type { Totals } from "../usage/totals.ts";

/** An agent that has a Pi session of its own. */
export interface SessionAgent {
  readonly key: string;
  readonly sessionId: string | null;
  readonly sessionFile: string | null;
  /** The file of the session it was forked from. */
  readonly parentSession: string | null;
  readonly parentAgentId: string | null;
  readonly mode: AgentMode;
  readonly label: string;
  readonly toolCallId: string | null;
  readonly assistantId?: string | undefined;
  readonly nativeIncluded: boolean;
  readonly provider: string | null;
  readonly model: string | null;
  readonly turns: number;
  readonly requests: number;
  readonly tokens: Totals;
  readonly status: AgentStatus;
}

export interface SessionAgentSource {
  readonly version: number;
  readonly agents: readonly SessionAgent[];
}
