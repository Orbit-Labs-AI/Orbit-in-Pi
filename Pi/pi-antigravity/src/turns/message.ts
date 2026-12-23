import type { Api, AssistantMessage, Model, Usage } from "@earendil-works/pi-ai";

/** What a message has before anything is billed: every number at zero. */
export function noUsage(): Usage {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, totalFromProvider: false };
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost };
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
