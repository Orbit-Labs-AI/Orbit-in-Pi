import type { TurnHandle } from "../acp/turn-types.ts";
import { asNonEmptyString } from "../values.ts";
import type { BridgeTools } from "./types.ts";

/** Ended forks whose late calls are still recognized; ids are never used twice. */
const MAX_ENDED_FORKS = 256;

function conversationsIn(meta: Record<string, unknown>): string[] {
  return ["antigravity.google/conversation_id", "antigravity.google/root_conversation_id"].flatMap(
    (name) => asNonEmptyString(meta[name]) ?? [],
  );
}

/** Sessions share a bridge: a call of no certain running turn is refused, or it would act in a stranger's session. */
export class SessionRoutes {
  readonly #tools = new Map<string, BridgeTools>();
  readonly #turns = new Map<string, TurnHandle>();
  readonly #forks = new Set<string>();
  readonly #endedForks = new Set<string>();
  #latest: string | undefined;

  setTools(piSessionId: string, tools: BridgeTools): void {
    this.#tools.set(piSessionId, tools);
    this.#latest = piSessionId;
  }

  tools(piSessionId: string | undefined): BridgeTools | undefined {
    return piSessionId === undefined ? undefined : this.#tools.get(piSessionId);
  }

  setTurn(piSessionId: string, turn: TurnHandle | undefined): void {
    if (turn) this.#turns.set(piSessionId, turn);
    else this.#turns.delete(piSessionId);
  }

  turn(piSessionId: string | undefined): TurnHandle | undefined {
    return piSessionId === undefined ? undefined : this.#turns.get(piSessionId);
  }

  forget(piSessionId: string): void {
    this.#tools.delete(piSessionId);
    this.#turns.delete(piSessionId);
    if (this.#latest === piSessionId) this.#latest = undefined;
  }

  /** A side question runs in a fork of a conversation. A call it sent just before it ended can still arrive. */
  setFork(conversationId: string, running: boolean): void {
    if (running) {
      this.#forks.add(conversationId);
      return;
    }
    this.#forks.delete(conversationId);
    this.#endedForks.add(conversationId);
    const [oldest] = this.#endedForks;
    if (oldest && this.#endedForks.size > MAX_ENDED_FORKS) this.#endedForks.delete(oldest);
  }

  clearTurns(): void {
    this.#turns.clear();
  }

  /** The session whose tools to list; AGY may ask before the turn it asks for is bound. */
  forListing(named: string | undefined): string | undefined {
    return named ?? this.#onlyTurn() ?? this.#latest ?? this.#tools.keys().next().value;
  }

  /** The session a tool call runs in; undefined when that is not certain. */
  forCall(named: string | undefined, meta: Record<string, unknown>): string | undefined {
    const conversations = conversationsIn(meta);
    if (conversations.some((id) => this.#forks.has(id) || this.#endedForks.has(id))) return undefined;
    if (!conversations.length) return this.#forks.size ? undefined : (named ?? this.#onlyTurn());
    const matching = [...this.#turns].filter(([, { sessionId }]) => conversations.includes(sessionId));
    const session = matching.length === 1 ? matching[0]?.[0] : undefined;
    return named === undefined || named === session ? session : undefined;
  }

  #onlyTurn(): string | undefined {
    return this.#turns.size === 1 ? this.#turns.keys().next().value : undefined;
  }
}
