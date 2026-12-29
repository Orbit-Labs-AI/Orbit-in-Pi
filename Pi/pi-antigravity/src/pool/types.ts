import type { AcpCapabilitiesSummary, AcpContentBlock, ConversationRef } from "../acp/types.ts";
import type { AcpProfile, AgyEffort } from "../agy/types.ts";
import type { McpToolDefinition } from "../bridge/types.ts";
import type { AgyMode } from "../settings.ts";

export interface StrictPrompt {
  readonly systemPrompt: string;
  readonly bridgeTools: readonly McpToolDefinition[];
}

export interface BoundSession {
  readonly sessionId: string;
  readonly profile: AcpProfile;
  /** Whether it is a new one, which holds nothing yet. */
  readonly fresh: boolean;
  /** The effort that applies, which can be lower than the one asked for. */
  readonly effort?: string;
}

export interface TurnRequest extends Partial<StrictPrompt> {
  readonly piSessionId: string;
  readonly accountId: string;
  readonly cwd: string;
  readonly profile: AcpProfile;
  /** The conversation to go on with; a new one without it. */
  readonly agySessionId?: string;
  readonly model: string;
  readonly effort?: AgyEffort;
  readonly mode: AgyMode;
  readonly promptBlocks: AcpContentBlock[];
  /** The command of AGY's that the prompt opens with, without its slash. It is not sent where AGY does not offer it. */
  readonly command?: string;
  /** The prompt with all of the history, for when a new conversation has to take the place of the one asked for. */
  readonly resolveFreshPromptBlocks?: () => AcpContentBlock[];
  /** A request beside the session, such as a compaction summary; it does not tell what the session sends next. */
  readonly oneOff?: boolean;
  readonly signal?: AbortSignal;
  onSessionBound?(bound: BoundSession): void;
}

export interface AsideRequest extends Pick<TurnRequest, "cwd" | "promptBlocks" | "signal"> {
  readonly conversation: ConversationRef;
  onForked?(agySessionId: string): void;
}

export interface ProcessStatus {
  readonly alive: boolean;
  readonly pid?: number;
  readonly sessions: number;
  readonly capabilities?: AcpCapabilitiesSummary;
}

export type AccountPoolStatus = Readonly<Record<AcpProfile, ProcessStatus>>;
