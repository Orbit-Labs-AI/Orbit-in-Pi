import type { Api, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { explainAgyError } from "../acp/errors.ts";
import type { Transcript } from "../history/messages.ts";
import type { Reply } from "./reply.ts";
import type { TurnSession } from "./session.ts";

/** What Pi asks with one call of the provider, and the reply it gets. */
export class PiRequest {
  readonly reply: Reply;
  messages: Transcript;
  readonly options: SimpleStreamOptions;
  readonly session: TurnSession;
  readonly cwd: string;
  /** Pi deliberately resumes with a new prompt instead of returning to the parked tool call. */
  continuingTools = false;
  #answered = false;

  constructor(reply: Reply, messages: Transcript, options: SimpleStreamOptions, session: TurnSession, cwd: string) {
    this.reply = reply;
    this.messages = messages;
    this.options = options;
    this.session = session;
    this.cwd = cwd;
  }

  get model(): Model<Api> {
    return this.reply.model;
  }

  get signal(): AbortSignal | undefined {
    return this.options.signal;
  }

  /** Tells Pi's extensions how it went, as the answer of an HTTP provider does. */
  async respond(status: number): Promise<void> {
    this.#answered = true;
    await this.options.onResponse?.({ status, headers: {} }, this.model);
  }

  /** Ends the reply with AGY's error and what the user can do about it. After a 200, only a used-up quota is news. */
  async fail(error: string, prefix = ""): Promise<void> {
    const { message, status } = explainAgyError(error, this.session.accountId);
    if (status && (status === 429 || !this.#answered)) await this.respond(status);
    this.reply.fail("error", `${prefix}${message}`);
  }
}
