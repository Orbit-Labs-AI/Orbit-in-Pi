import type { Message } from "@earendil-works/pi-ai";
import { boundaryFingerprint } from "../history/messages.ts";
import { asNonEmptyString, plainObject } from "../values.ts";

/** Where a Pi reply came from: an AGY conversation, and the message in it that AGY can branch after. */
export interface AgyMessageRef {
  readonly conversationId: string;
  readonly messageId: string;
  readonly accountId?: string;
}

interface ForkPoint extends AgyMessageRef {
  /** The Pi reply the branched conversation ends with. */
  readonly boundary: string;
}

/** The field of a Pi reply that keeps the reference; Pi stores it and other providers ignore it. */
export const MESSAGE_REF = "antigravity";

function refOf(message: Record<string, unknown> | undefined): AgyMessageRef | undefined {
  const raw = message?.role === "assistant" ? plainObject(message[MESSAGE_REF]) : undefined;
  const [conversationId, messageId, accountId] = [raw?.conversationId, raw?.messageId, raw?.accountId].map(
    asNonEmptyString,
  );
  return conversationId && messageId ? { conversationId, messageId, ...(accountId ? { accountId } : {}) } : undefined;
}

/** The last AGY reply before the fork; replies of other models after it reach AGY as history. */
export function forkPoint(
  branch: readonly { type: string; message?: unknown }[],
  position: "before" | "at",
): ForkPoint | undefined {
  const entries = position === "before" ? branch.slice(0, -1) : branch;
  for (const { type, message } of [...entries].reverse()) {
    const ref = type === "message" ? refOf(plainObject(message)) : undefined;
    const boundary = ref && boundaryFingerprint(message as Message);
    if (ref && boundary) return { ...ref, boundary };
  }
  return undefined;
}
