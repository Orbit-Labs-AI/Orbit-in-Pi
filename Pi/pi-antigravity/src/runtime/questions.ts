import type { Api, Model } from "@earendil-works/pi-ai";
import type { AgentEndEvent, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AskQuestionItem } from "../acp/types.ts";
import { askQuestions } from "../dialogs/questions.ts";
import type { PiHost } from "../host.ts";
import { errorMessage } from "../kit/text.ts";
import { piSessionIdOf } from "../sessions/active.ts";
import { selectModel } from "./agy-commands.ts";

function endedWell({ messages }: AgentEndEvent): boolean {
  const last = messages.findLast(({ role }) => role === "assistant");
  return last?.role === "assistant" && last.stopReason !== "aborted" && last.stopReason !== "error";
}

/** Asked once Pi is idle: the answer is a new prompt, and the time the user thinks is no time AGY streamed. */
export class PendingQuestions {
  readonly #host: PiHost;
  readonly #asked = new Map<string, { questions: readonly AskQuestionItem[]; model: Model<Api> }>();

  constructor(host: PiHost) {
    this.#host = host;
  }

  add(piSessionId: string, questions: readonly AskQuestionItem[], model: Model<Api>): boolean {
    // A follow-up already in Pi's queue was written before the question, and is not its answer.
    if (this.#host.session.context?.hasPendingMessages()) return false;
    this.#asked.set(piSessionId, { questions, model });
    return true;
  }

  forget(piSessionId?: string): void {
    if (piSessionId === undefined) this.#asked.clear();
    else this.#asked.delete(piSessionId);
  }

  /** A run that failed or was stopped waits for no answer. */
  runEnded(event: AgentEndEvent, ctx: ExtensionContext): void {
    if (!endedWell(event)) this.forget(piSessionIdOf(ctx));
  }

  async ask(ctx: ExtensionContext): Promise<boolean> {
    const id = piSessionIdOf(ctx);
    const pending = this.#asked.get(id);
    this.forget(id);
    if (!pending || ctx.mode !== "tui" || ctx.hasPendingMessages()) return false;
    const answer = await askQuestions(ctx, pending.questions);
    const host = this.#host;
    if (!host.session.is(id)) return false;
    try {
      await selectModel(host, ctx, pending.model, "the answer to AGY's question");
    } catch (error) {
      host.session.notify(`Answer not sent. ${errorMessage(error)}`, "warning");
      return false;
    }
    if (!answer || !host.session.is(id)) return false;
    host.pi.sendUserMessage(answer.startsWith("/") ? `Answer: ${answer}` : answer, { expandPromptTemplates: false });
    return true;
  }
}
