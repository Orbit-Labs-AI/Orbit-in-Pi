import type { AgentEndEvent, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AskQuestionItem } from "../acp/types.ts";
import { askQuestions } from "../dialogs/questions.ts";
import type { PiHost } from "../host.ts";
import { piSessionIdOf } from "../sessions/active.ts";

function endedWell({ messages }: AgentEndEvent): boolean {
  const last = messages.findLast(({ role }) => role === "assistant");
  return last?.role === "assistant" && last.stopReason !== "aborted" && last.stopReason !== "error";
}

/** Asked once Pi is idle: the answer is a new prompt, and the time the user thinks is no time AGY streamed. */
export class PendingQuestions {
  readonly #host: PiHost;
  readonly #asked = new Map<string, readonly AskQuestionItem[]>();

  constructor(host: PiHost) {
    this.#host = host;
  }

  add(piSessionId: string, questions: readonly AskQuestionItem[]): void {
    this.#asked.set(piSessionId, questions);
  }

  forget(piSessionId?: string): void {
    if (piSessionId === undefined) this.#asked.clear();
    else this.#asked.delete(piSessionId);
  }

  /** A run that failed or was stopped waits for no answer. */
  runEnded(event: AgentEndEvent, ctx: ExtensionContext): void {
    if (!endedWell(event)) this.forget(piSessionIdOf(ctx));
  }

  async ask(ctx: ExtensionContext): Promise<void> {
    const piSessionId = piSessionIdOf(ctx);
    const questions = this.#asked.get(piSessionId);
    this.forget(piSessionId);
    if (!questions || ctx.mode !== "tui" || ctx.hasPendingMessages()) return;
    const answer = await askQuestions(ctx, questions);
    if (answer) this.#host.pi.sendUserMessage(answer, { expandPromptTemplates: false });
  }
}
