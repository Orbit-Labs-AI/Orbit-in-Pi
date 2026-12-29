import type { Api, AssistantMessage, Model, Usage } from "@earendil-works/pi-ai";
import type { Transcript } from "../history/messages.ts";
import { asNonEmptyString } from "../values.ts";

/** The field of a Pi reply that names the AGY conversation whose question it leaves open. Other providers ignore it. */
export const ASKS = "antigravityAsks";

/** What a message has before anything is billed: every number at zero. */
export function noUsage(): Usage {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, totalFromProvider: false };
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost };
}

/** The conversation that waits for an answer. A reply that failed answered nothing, so the one before it counts. */
export function askingConversation(messages: Transcript): string | undefined {
  const last = messages.findLast(
    (message) => message.role === "assistant" && !["error", "aborted"].includes(message.stopReason),
  );
  return last && ASKS in last ? asNonEmptyString(last[ASKS]) : undefined;
}

export function emptyMessage({ api, provider, id }: Model<Api>): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api,
    provider,
    model: id,
    usage: noUsage(),
    stopReason: "pending",
    timestamp: Date.now(),
  };
}
