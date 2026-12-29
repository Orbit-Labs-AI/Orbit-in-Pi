import type { ExtensionContext, SessionBeforeForkEvent } from "@earendil-works/pi-coding-agent";
import { accountSessionKey } from "../accounts/account.ts";
import type { Accounts } from "../accounts/accounts.ts";
import type { ConversationRef } from "../acp/types.ts";
import { PROVIDER_ID } from "../identity.ts";
import type { AcpPool } from "../pool/pool.ts";
import { piSessionIdOf } from "../sessions/active.ts";
import { bindConversation, currentConversation, type BindingPatch, type SessionBinding } from "../sessions/binding.ts";
import { forkPoint } from "../sessions/fork.ts";
import type { SessionStore } from "../sessions/store.ts";
import type { Conversations } from "./conversations.ts";

/** Pi opens the fork right after it asked; one that never came must not be taken for a later one. */
const VALID_MS = 30_000;

/** Where AGY has to branch for a fork of the Pi session, and what the new session's binding begins with. */
interface PlannedFork {
  readonly from: string;
  readonly plannedAt: number;
  readonly conversation: ConversationRef;
  /** The message in it to branch after; all of the conversation without one. */
  readonly messageId?: string;
  readonly through: number;
  readonly binding: BindingPatch;
}

export interface ForkOptions {
  readonly accounts: Pick<Accounts, "has">;
  readonly store: Pick<SessionStore, "patch">;
  readonly conversations: Pick<Conversations, "current">;
  readonly pool: Pick<AcpPool, "forkSession">;
}

function sameState(binding: SessionBinding): BindingPatch {
  const { lastSyncedCount, lastSyncedBoundary, syncedByProfile, strictPromptHash, strictPromptThrough } = binding;
  return { lastSyncedCount, lastSyncedBoundary, syncedByProfile, strictPromptHash, strictPromptThrough };
}

/** Branches AGY's conversation with a fork of the Pi session, so that the fork goes on from the provider's cache. */
export class SessionForks {
  readonly #options: ForkOptions;
  #planned: PlannedFork | undefined;

  constructor(options: ForkOptions) {
    this.#options = options;
  }

  /** Pi is about to fork: the conversation is known now, and the new session only later. */
  plan({ entryId, position }: SessionBeforeForkEvent, ctx: ExtensionContext): void {
    const { sessionManager, model } = ctx;
    const point = forkPoint(sessionManager.getBranch(entryId), position);
    const { accounts, conversations } = this.#options;
    const from = piSessionIdOf(ctx);
    const provider = accounts.has(model?.provider) ? model?.provider : undefined;
    const binding = conversations.current(from, point?.accountId ?? provider);
    this.#planned = undefined;
    if (!binding) return;
    const planned = (id: string) => ({
      from,
      plannedAt: Date.now(),
      through: point?.stepIdx ?? binding.lastTelemetryStepIdx[id] ?? -1,
    });
    const accountId = point?.accountId ?? binding.accountId ?? PROVIDER_ID;
    if (point) {
      const { conversationId: id, messageId, boundary } = point;
      const profile = binding.orchSessionId === id ? "orchestration" : "strict";
      const { strictPromptThrough } = binding;
      // The first turn finds the message in the new transcript, and with it how much AGY has.
      this.#planned = {
        ...planned(id),
        conversation: { id, profile, accountId },
        messageId,
        binding: {
          forkBoundary: boundary,
          lastSyncedCount: 0,
          ...(profile === "strict" ? { strictPromptThrough } : {}),
        },
      };
      return;
    }
    const conversation = currentConversation(binding);
    const isWhole = position === "at" && entryId === sessionManager.getLeafId();
    if (conversation && isWhole)
      this.#planned = { ...planned(conversation.id), conversation, binding: sameState(binding) };
  }

  /** The new session has begun. When AGY cannot branch, its first turn begins with Pi's history instead. */
  async apply(ctx: ExtensionContext): Promise<void> {
    const planned = this.#planned;
    this.#planned = undefined;
    const piSessionId = piSessionIdOf(ctx);
    if (!planned || Date.now() - planned.plannedAt >= VALID_MS || planned.from === piSessionId) return;
    const { conversation, messageId, binding } = planned;
    const { store, pool } = this.#options;
    const forked = await pool.forkSession(conversation, ctx.cwd, messageId).catch(() => undefined);
    if (!forked) return;
    store.patch(accountSessionKey(piSessionId, conversation.accountId), {
      ...binding,
      ...bindConversation(conversation.profile, forked),
      unusedFork: forked,
      lastTelemetryStepIdx: { [forked]: planned.through },
    });
  }

  forget(): void {
    this.#planned = undefined;
  }
}
