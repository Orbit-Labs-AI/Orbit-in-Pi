import type { AcpConnection, SessionSetup } from "../acp/connection.ts";
import {
  AcpAuthError,
  AgyConversationUnavailableError,
  isMethodMissing,
  isSessionNotFoundError,
} from "../acp/errors.ts";
import { errorMessage } from "../kit/text.ts";

/** Turns in a row that may fail to open a conversation before a new one takes its place. */
const MAX_FAILURES = 3;

/** Whether an error says something about the process or the account, and not about the conversation. */
const isFatal = (error: unknown, connection: AcpConnection): boolean =>
  error instanceof AcpAuthError || !connection.alive;

export class ConversationOpener {
  readonly #failures = new Map<string, number>();

  /**
   * Undefined when AGY no longer has it. Only `session/load` tells that: `session/resume` answers the same when another
   * process holds its database. Such a failure fails the turn, for a new conversation would read nothing of the history
   * from the provider's cache; one that lasts gives the conversation up.
   */
  async open(
    connection: AcpConnection,
    id: string,
    setup: SessionSetup,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    try {
      return this.#opened(id, await connection.resumeSession(id, setup));
    } catch (error) {
      if (isFatal(error, connection)) throw error;
    }
    signal.throwIfAborted();
    try {
      return this.#opened(id, await connection.loadSession(id, setup));
    } catch (error) {
      if (isFatal(error, connection)) throw error;
      const isGone = isSessionNotFoundError(error) || isMethodMissing(error);
      const failures = (this.#failures.get(id) ?? 0) + 1;
      if (!isGone && failures < MAX_FAILURES) {
        this.#failures.set(id, failures);
        throw new AgyConversationUnavailableError(errorMessage(error));
      }
      this.#failures.delete(id);
      connection.drop(id);
      return undefined;
    }
  }

  /** Gives a conversation opened ahead the turn's prompt; undefined when AGY refuses, which loses nothing. */
  async prompt(connection: AcpConnection, id: string, setup: SessionSetup): Promise<string | undefined> {
    if (connection.holds(id, setup.prompt)) return id;
    try {
      return await connection.resumeSession(id, setup);
    } catch (error) {
      if (isFatal(error, connection)) throw error;
      connection.drop(id);
      return undefined;
    }
  }

  #opened(id: string, now: string): string {
    this.#failures.delete(id);
    return now;
  }
}
