import { accountSessionKey, parseAccountSessionKey } from "../accounts/account.ts";
import type { AcpPool } from "../pool/pool.ts";
import { conversationRef, type SessionBinding } from "../sessions/binding.ts";
import type { SessionStore } from "../sessions/store.ts";

/** The AGY conversations of Pi's sessions. A session has a binding for each account it was on. */
export class Conversations {
  readonly #store: SessionStore;
  readonly #pool: Pick<AcpPool, "closeSession">;

  constructor(store: SessionStore, pool: Pick<AcpPool, "closeSession">) {
    this.#store = store;
    this.#pool = pool;
  }

  of(piSessionId: string): SessionBinding[] {
    return this.#store
      .list()
      .filter((binding) => parseAccountSessionKey(binding.piSessionId).piSessionId === piSessionId)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** The binding for an account, else the one the session used last. */
  current(piSessionId: string, accountId?: string): SessionBinding | undefined {
    return this.#store.get(accountSessionKey(piSessionId, accountId)) ?? this.of(piSessionId)[0];
  }

  holding(conversationId: string): { readonly binding: SessionBinding; readonly piSessionId: string }[] {
    return this.#store
      .list()
      .filter(({ strictSessionId, orchSessionId }) => [strictSessionId, orchSessionId].includes(conversationId))
      .map((binding) => ({ binding, piSessionId: parseAccountSessionKey(binding.piSessionId).piSessionId }));
  }

  /** It stays on disk, and a turn opens it again. A running Swarm's coordinator stays open: its workers report to it. */
  async close(binding: SessionBinding, options: { keepsCoordinator?: boolean } = {}): Promise<void> {
    const { keepsCoordinator = Boolean(binding.activeSwarmConvId) } = options;
    const open = [
      conversationRef(binding, "strict"),
      keepsCoordinator ? undefined : conversationRef(binding, "orchestration"),
    ];
    for (const conversation of open) if (conversation) await this.#pool.closeSession(conversation);
  }

  /** Closes and forgets the conversations of a session, or of every session. */
  forget(piSessionId?: string): Promise<void> {
    return this.#forget(piSessionId === undefined ? this.#store.list() : this.of(piSessionId));
  }

  forgetAccount(accountId: string): Promise<void> {
    return this.#forget(this.#store.list().filter((binding) => binding.accountId === accountId));
  }

  async #forget(bindings: readonly SessionBinding[]): Promise<void> {
    for (const binding of bindings) {
      await this.close(binding);
      this.#store.delete(binding.piSessionId);
    }
  }
}
