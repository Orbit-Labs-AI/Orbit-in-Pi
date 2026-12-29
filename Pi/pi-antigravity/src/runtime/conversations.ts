import { accountSessionKey, parseAccountSessionKey } from "../accounts/account.ts";
import { PROVIDER_ID } from "../identity.ts";
import type { AcpPool } from "../pool/pool.ts";
import { conversationRef, NOTHING_SYNCED, type SessionBinding } from "../sessions/binding.ts";
import type { SessionStore } from "../sessions/store.ts";

/** The AGY conversations of Pi's sessions. A session has a binding for each account it was on. */
export class Conversations {
  readonly #store: SessionStore;
  readonly #pool: Pick<AcpPool, "closeSession" | "orchestrationBusy">;

  constructor(store: SessionStore, pool: Pick<AcpPool, "closeSession" | "orchestrationBusy">) {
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
  close(binding: SessionBinding, options: { keepsCoordinator?: boolean } = {}): void {
    const { keepsCoordinator = Boolean(binding.activeSwarmConvId) } = options;
    const open = [
      conversationRef(binding, "strict"),
      keepsCoordinator ? undefined : conversationRef(binding, "orchestration"),
    ];
    // Its answer is of no use here, and one that hangs would hold up the session or branch the user goes to.
    for (const conversation of open) if (conversation) void this.#pool.closeSession(conversation);
  }

  /** Pi's history is another one than AGY has. A Swarm goes on: its report finds this session through the binding. */
  startOver(piSessionId: string): void {
    for (const binding of this.of(piSessionId)) {
      const keepsCoordinator = this.#awaitsSwarm(binding);
      this.close(binding, { keepsCoordinator });
      const coordinator = keepsCoordinator ? {} : { orchSessionId: undefined, activeSwarmConvId: undefined };
      this.#store.patch(binding.piSessionId, { ...NOTHING_SYNCED, ...coordinator });
    }
  }

  /** Closes and forgets the conversations of a session, or of every session. */
  forget(piSessionId?: string): void {
    this.#forget(piSessionId === undefined ? this.#store.list() : this.of(piSessionId));
  }

  forgetAccount(accountId: string): void {
    this.#forget(this.#store.list().filter((binding) => binding.accountId === accountId));
  }

  /** Whether a Swarm's report is still to come: workers are at work, or they are done and the coordinator writes it. */
  #awaitsSwarm({
    orchSessionId,
    activeSwarmConvId,
    lastSwarmConvId,
    accountId = PROVIDER_ID,
  }: SessionBinding): boolean {
    if (!orchSessionId) return false;
    if (activeSwarmConvId) return true;
    return lastSwarmConvId === orchSessionId && this.#pool.orchestrationBusy(accountId);
  }

  #forget(bindings: readonly SessionBinding[]): void {
    for (const binding of bindings) {
      this.close(binding);
      this.#store.delete(binding.piSessionId);
    }
  }
}
