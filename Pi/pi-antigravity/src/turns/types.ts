import type { AskQuestionItem, ConversationRef } from "../acp/types.ts";
import type { McpBridge } from "../bridge/bridge.ts";
import type { AgyEvent } from "../entries.ts";
import type { UsageReports } from "../metrics/usage-reports.ts";
import type { AcpPool } from "../pool/pool.ts";
import type { Silence } from "../transcript/widget.ts";

export interface TurnListener {
  show(piSessionId: string, event: AgyEvent): void;
  /** How long AGY has been silent; undefined once it is heard again. */
  silence(silence: Silence | undefined): void;
  swarm(piSessionId: string, conversation: ConversationRef): void;
  /** AGY's `ask_question` waits for an answer, which goes to it as the next prompt. */
  asked(piSessionId: string, questions: readonly AskQuestionItem[]): void;
}

export type TurnPool = Pick<AcpPool, "activeTurn" | "startTurn" | "closeSession" | "askAside">;
export type TurnBridge = Pick<
  McpBridge,
  "setSessionTools" | "forgetSession" | "bindTurn" | "pendingCallIds" | "resolveToolResult" | "failPendingCalls"
>;
export type TurnUsage = Pick<UsageReports, "outOfTurn" | "turnBound" | "turnSettled">;
