import type { Api, Model } from "@earendil-works/pi-ai";
import type { AskQuestionItem, ConversationRef } from "../acp/types.ts";
import type { McpBridge } from "../bridge/bridge.ts";
import type { AgyEvent } from "../entries.ts";
import type { UsageReports } from "../metrics/usage-reports.ts";
import type { AcpPool } from "../pool/pool.ts";
import type { Silence } from "../transcript/widget.ts";

export interface TurnListener {
  show(piSessionId: string, event: AgyEvent, conversation?: ConversationRef): void;
  /** How long AGY has been silent; undefined once it is heard again. */
  silence(silence: Silence | undefined): void;
  swarm(piSessionId: string, conversation: ConversationRef): void;
  subagent(piSessionId: string, conversation: ConversationRef): void;
  /** A reply with words is complete, and Pi stores it next: what stands above it is written now. */
  replied(conversation: ConversationRef): void;
  /** Whether a Swarm still works: until then what the user says goes to its coordinator. */
  swarmWorks(coordinator: ConversationRef): boolean;
  /** AGY's `ask_question` waits for an answer, which goes to it as the next prompt. */
  asked(piSessionId: string, questions: readonly AskQuestionItem[], model: Model<Api>): boolean;
}

export type TurnPool = Pick<AcpPool, "activeTurn" | "startTurn" | "closeSession" | "askAside">;
export type TurnBridge = Pick<
  McpBridge,
  "setSessionTools" | "forgetSession" | "bindTurn" | "pendingCallIds" | "resolveToolResult" | "failPendingCalls"
>;
export type TurnUsage = Pick<UsageReports, "outOfTurn" | "turnBound" | "turnSettled">;
