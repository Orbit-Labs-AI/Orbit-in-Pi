import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

/** A reply as the session holds it, with the results of the tools it called. */
export interface StoredTurn {
  readonly entryId: string;
  readonly message: AssistantMessage;
  readonly results: readonly { readonly entryId: string; readonly message: ToolResultMessage }[];
}

/** The turn at the end of the branch; undefined when its reply was not stored. */
function lastTurn({ sessionManager: sessions }: ExtensionContext): StoredTurn | undefined {
  const results: StoredTurn["results"][number][] = [];
  for (let id = sessions.getLeafId(); id;) {
    const entry = sessions.getEntry(id);
    if (entry?.type === "message") {
      const { id: entryId, message } = entry;
      if (message.role === "assistant") return { entryId, message, results: results.reverse() };
      if (message.role !== "toolResult") return undefined;
      results.push({ entryId, message });
    }
    id = entry?.parentId ?? null;
  }
  return undefined;
}

/**
 * Hands out each turn once Pi has stored it, without a `turn_end` handler: while any extension has one, Pi rebuilds its
 * message list after every turn and stops keeping the prompt cache warm (earendil-works/pi#10956). Call `take` from
 * the events that follow a stored turn: `turn_start`, `session_before_compact` and `agent_end`.
 */
export class StoredTurns {
  #pending = false;

  /** A reply ended. Pi stores it and the results of its tools before any of those events. */
  replied(): void {
    this.#pending = true;
  }

  take(ctx: ExtensionContext): StoredTurn | undefined {
    if (!this.#pending) return undefined;
    this.#pending = false;
    return lastTurn(ctx);
  }
}
