import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { Sessions } from "../pi-view.ts";

/** Follows the entries of a session, which Pi and extensions append, and hands out each of them once. */
export class SessionCursor {
  readonly sessionId: string;
  readonly branch: Set<string>;
  /** Entries Pi Metrics appended itself after one it had not seen yet. */
  readonly #own = new Set<string>();
  #count: number;
  #leaf: string | null;

  constructor(sessions: Sessions, branch: readonly SessionEntry[]) {
    this.sessionId = sessions.getSessionId();
    this.branch = new Set(branch.map(({ id }) => id));
    this.#count = sessions.getEntryCount();
    this.#leaf = sessions.getLeafId();
  }

  /** What was appended since the last call; undefined when the session, or its active branch, is another one. */
  next(sessions: Sessions): SessionEntry[] | undefined {
    if (sessions.getSessionId() !== this.sessionId) return undefined;
    const count = sessions.getEntryCount();
    const leaf = sessions.getLeafId();
    const chain = this.#chainTo(leaf, count - this.#count, sessions);
    if (!chain) return undefined;
    this.#count = count;
    this.#leaf = leaf;
    for (const { id } of chain) this.branch.add(id);
    return chain.filter(({ id }) => !this.#own.delete(id));
  }

  /** Passes over the entry Pi Metrics just appended, whose content it knows. Its id, unless Pi appended one before it. */
  passOwn(sessions: Sessions): string | undefined {
    const leaf = sessions.getLeafId();
    if (!leaf) return undefined;
    this.branch.add(leaf);
    const follows = sessions.getEntry(leaf)?.parentId === this.#leaf && sessions.getEntryCount() === this.#count + 1;
    if (!follows) {
      this.#own.add(leaf);
      return undefined;
    }
    this.#count++;
    this.#leaf = leaf;
    return leaf;
  }

  /** The way from the last known entry to the leaf, when everything that was added lies on it. */
  #chainTo(leaf: string | null, added: number, sessions: Sessions): SessionEntry[] | undefined {
    const chain: SessionEntry[] = [];
    for (let id = leaf; id !== this.#leaf;) {
      const entry = id === null || chain.length >= added ? undefined : sessions.getEntry(id);
      if (!entry) return undefined;
      chain.push(entry);
      id = entry.parentId;
    }
    return chain.length === added ? chain.reverse() : undefined;
  }
}
