import { basename } from "node:path";
import type { SessionScope } from "../host/scope.ts";
import { plainLine } from "../kit/text.ts";
import { textOf, type Content } from "../messages/content.ts";

/** A message that waits for Pi looks this often whether Pi takes one again. */
const WAIT_MS = 200;

export class Outbox {
  readonly #scope: SessionScope;
  readonly #notice: (text: string) => void;
  #last: Promise<void> = Promise.resolve();
  /** Those Pi was given and the chat does not show yet. */
  readonly #handed = new Set<string>();

  constructor(scope: SessionScope, notice: (text: string) => void) {
    this.#scope = scope;
    this.#notice = notice;
  }

  send(page: { file: string; title: string | undefined }, text: string): void {
    const message = `From the artifact “${plainLine(page.title ?? basename(page.file))}”:\n\n${text}`;
    this.#last = this.#last.then(() => this.#hand(message)).catch(() => this.#notice("The message could not be sent."));
  }

  /** A message is in the chat: only now it is certain that one of a page got there. */
  messageStart({ role, content }: { role: string; content?: unknown }): void {
    if (role === "user" && this.#handed.delete(textOf(content as Content))) this.#notice("Sent to the chat");
  }

  /**
   * Pi refuses any message while it compacts by hand or summarizes a branch: it is busy then without a run that could
   * take the message in, and this one waits until that is over.
   */
  async #hand(message: string): Promise<void> {
    if (!this.#scope.live) return;
    const { ctx } = this.#scope;
    for (let told = false; !ctx.isIdle() && !ctx.signal; told = true) {
      if (!told) this.#notice("Pi is busy; the message is sent when it is done.");
      await new Promise((resolve) => setTimeout(resolve, WAIT_MS).unref());
      if (!this.#scope.live) return;
    }
    const idle = ctx.isIdle();
    this.#scope.send(message);
    this.#handed.add(message);
    this.#notice(idle ? "Sending to the chat…" : "Pi reads the message after its current step.");
  }
}
