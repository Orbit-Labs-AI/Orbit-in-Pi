import type { AcpProfile } from "../agy/types.ts";
import type { Form, FormAnswer } from "./forms.ts";

/** An AGY conversation, and the account and profile whose process has it. */
export interface ConversationRef {
  readonly id: string;
  readonly profile: AcpProfile;
  readonly accountId: string;
}

export interface AcpAvailableCommand {
  name: string;
  description?: string;
  input?: { hint?: string };
}

/** A block of a prompt or an answer. AGY may send kinds this package does not know; they are kept whole. */
export type AcpContentBlock =
  | { type: "text"; text: string }
  | { type: "image" | "audio"; data: string; mimeType: string }
  | { type: "resource"; resource: { uri: string; mimeType?: string; text?: string; blob?: string } }
  | { type: "resource_link"; uri: string; name?: string; mimeType?: string; title?: string; description?: string }
  | { type: string; [key: string]: unknown };

export interface AcpMcpServer {
  readonly name: string;
  readonly type: "http";
  readonly url: string;
  readonly headers: readonly { readonly name: string; readonly value: string }[];
}

export interface AcpEditDiff {
  path: string;
  oldText?: string;
  newText: string;
}

export interface AcpPlanEntry {
  content: string;
  status?: string;
  priority?: string;
}

/** What AGY says a prompt used: `inputTokens` without cache reads, `outputTokens` with the thoughts inside. */
export interface AcpPromptUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
}

/** What AGY's own review said of a call, and what made it ask: `trigger` has a type and sometimes a detail. */
export interface AcpAutoReviewMeta {
  decision?: string;
  mode?: string;
  trigger?: Record<string, unknown>;
}

export interface AcpPermissionOption {
  optionId?: string;
  kind?: string;
  name?: string;
}

export interface AcpPermissionToolCall {
  toolCallId?: string;
  name?: string;
  title?: string;
  kind?: string;
  args?: Record<string, unknown>;
  rawInput?: unknown;
  content?: unknown[];
  locations?: unknown[];
}

export interface AcpPermissionRequest {
  sessionId?: string;
  options: AcpPermissionOption[];
  toolCall?: AcpPermissionToolCall;
  autoReview?: AcpAutoReviewMeta;
}

export interface AskQuestionItem {
  source?: string;
  /** The user has answered it in the turn already. */
  handled?: true;
  question: string;
  options: string[];
  isMultiSelect?: boolean;
}

export interface ArtifactWriteMeta {
  path?: string;
  summary?: string;
  userFacing?: boolean;
  requestFeedback?: boolean;
}

export interface AcpToolCall {
  type: "tool_call";
  toolCallId: string;
  name: string;
  status: string;
  title?: string;
  args: Record<string, unknown>;
  output?: string;
  diffs?: AcpEditDiff[];
  mcpServer?: string;
  isBridgeCall?: true;
  /** The conversation of the agent that makes the call, when it is not the one the news came for. */
  agentId?: string;
  askQuestions?: AskQuestionItem[];
}

export interface AcpToolCallUpdate extends Omit<Partial<AcpToolCall>, "type"> {
  type: "tool_call_update";
  toolCallId: string;
  status: string;
}

export type AcpUpdateEvent =
  | { type: "thought_delta" | "text_delta"; delta: string; signature?: string; messageId?: string }
  | { type: "content_block"; block: AcpContentBlock }
  | AcpToolCall
  | AcpToolCallUpdate
  | { type: "plan_update"; entries: AcpPlanEntry[] }
  | { type: "usage_update"; used: number; size?: number }
  | { type: "available_commands"; commands: AcpAvailableCommand[] }
  | { type: "mode_update"; mode: string }
  /** A replayed message of the user. */
  | { type: "user_chunk" }
  | { type: "unknown_update"; sessionUpdate: string; raw: unknown };

export interface AcpCapabilitiesSummary {
  serverVersion?: string;
  plan?: string;
  audioPrompt?: boolean;
  httpMcp?: boolean;
  autoReview?: boolean;
}

/** Nothing has come from AGY or its agents for so long that the turn will be ended. */
export interface Quiet {
  readonly quietMs: number;
  readonly limitMs: number;
}

export interface DialogContext {
  readonly mode: string | undefined;
  readonly source: string;
  readonly signal: AbortSignal;
}

/** What AGY tells or asks outside of a turn's own stream. */
export interface ConversationListener {
  readonly supportsForms: boolean;
  readonly autoApprovesPermissions?: boolean;
  owns(conversation: ConversationRef): boolean;
  workerName(conversation: ConversationRef, workerId: string): string | undefined;
  permission(request: AcpPermissionRequest, context: DialogContext): Promise<string | undefined>;
  elicit(form: Form, context: DialogContext): Promise<FormAnswer>;
  /** AGY names a conversation after its first turn. */
  title(conversation: ConversationRef, title: string): void;
  contextWindow(conversation: ConversationRef, size: number): void;
  /** An update while no turn runs, such as a Swarm coordinator woken by its workers. */
  betweenTurns(conversation: ConversationRef, event: AcpUpdateEvent): void;
  /** When an agent the conversation started last did something; 0 without any. */
  agentsSeenAt(conversation: ConversationRef): number;
  /** Its turn ends soon unless somebody is heard; undefined once that has happened. */
  quiet(conversation: ConversationRef, quiet: Quiet | undefined): void;
}
