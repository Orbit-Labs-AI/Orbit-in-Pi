import { accountSessionKey } from "../accounts/account.ts";
import { newBinding, patchBinding, type BindingPatch, type SessionBinding } from "../sessions/binding.ts";
import type { SessionStore } from "../sessions/store.ts";

type Bindings = Pick<SessionStore, "get" | "patch">;

/** Remembers a binding only as long as the request it belongs to runs. */
class UnsavedBindings implements Bindings {
  readonly #bindings = new Map<string, SessionBinding>();

  get(key: string): SessionBinding | undefined {
    return this.#bindings.get(key);
  }

  patch(key: string, patch: BindingPatch): SessionBinding {
    const next = patchBinding(this.#bindings.get(key) ?? newBinding(key), patch);
    this.#bindings.set(key, next);
    return next;
  }
}

/** A Pi session on one account, as its turns see it. */
export class TurnSession {
  readonly id: string;
  readonly accountId: string;
  /** A request beside the session, such as a compaction summary: it has a key of its own, and nothing is saved of it. */
  readonly isOneOff: boolean;
  readonly #bindings: Bindings;

  constructor(id: string, accountId: string, store?: Bindings) {
    this.id = id;
    this.accountId = accountId;
    this.isOneOff = store === undefined;
    this.#bindings = store ?? new UnsavedBindings();
  }

  get binding(): SessionBinding | undefined {
    return this.#bindings.get(this.#key);
  }

  patch(patch: BindingPatch): SessionBinding {
    return this.#bindings.patch(this.#key, patch);
  }

  get #key(): string {
    return accountSessionKey(this.id, this.accountId);
  }
}
