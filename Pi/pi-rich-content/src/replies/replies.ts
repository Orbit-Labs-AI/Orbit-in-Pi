import type { PassagePlace } from "../browser/page-replies.ts";
import type { SessionScope } from "../host/scope.ts";
import { errorMessage } from "../kit/text.ts";
import type { Content } from "../messages/content.ts";
import { answerText, lastAnswer } from "../messages/last-answer.ts";
import { Asides } from "./asides.ts";
import { ChatPassages } from "./chat-passages.ts";
import { Mailbox } from "./mailbox.ts";
import type { Quote } from "./quote.ts";
import { SelectionBar } from "./selection-bar.ts";

interface RepliesHost {
  /** Puts a passage at the prompt; false when the prompt cannot take one now. */
  reply(quote: Quote): boolean;
  /** Shows the page or document a passage is from. */
  open(path: string, passage: PassagePlace): void;
  /** Gives the chat the keyboard, which a viewer beside it may have. */
  focus(): void;
  repaint(): void;
}

/** Answers to a passage of the chat: at the prompt with a comment, or in a side conversation. */
export class Replies {
  readonly asides: Asides;
  readonly #scope: SessionScope;
  readonly #host: RepliesHost;
  readonly #mailbox: Mailbox;
  readonly #passages: ChatPassages;
  readonly #bar: SelectionBar;
  /** What the model says since the user spoke, as far as it has come. */
  #answer: { readonly content: Exclude<Content, string>; readonly complete: boolean } | undefined;

  constructor(scope: SessionScope, host: RepliesHost) {
    this.#scope = scope;
    this.#host = host;
    this.#mailbox = new Mailbox(scope, {
      reply: (quote) => host.reply(quote),
      arrived: () => this.asides.returnKeyboard(),
    });
    this.asides = new Asides(scope, host, this.#mailbox);
    this.#passages = new ChatPassages({
      pressed: (x, y) => this.#bar.pressed(x, y),
      made: (x) => {
        host.focus();
        if (scope.settings.get("replies.bar")) this.#bar.show(x);
      },
    });
    const { settings } = scope;
    // Nobody waits for the end of what a click began.
    const press = (act: () => Promise<void>) => () =>
      void act().catch((error: unknown) => scope.notify(errorMessage(error), "warning"));
    this.#bar = new SelectionBar(scope, this.#passages, [
      { label: "Reply", key: settings.get("keys.reply"), run: press(() => this.reply()) },
      {
        label: this.asides.isAside ? "Send back" : "Ask aside",
        key: settings.get("keys.aside"),
        run: press(() => this.aside()),
      },
    ]);
  }

  /** The session draws from here on. */
  begin(reloaded: boolean): void {
    this.asides.begin(reloaded);
    this.#mailbox.listen();
  }

  /** A message begins, goes on or ends. */
  hear({ content, role }: { readonly role: string; readonly content?: unknown }, complete = false): void {
    if (role === "user") this.#answer = undefined;
    // SAFETY: an answer has blocks as its content.
    if (role === "assistant") this.#answer = { content: content as Exclude<Content, string>, complete };
  }

  /** The prompt can take passages again, after it held a command. */
  collect(): void {
    this.#mailbox.collect();
  }

  /** Puts a passage at the prompt, as soon as that has room for one; false when it has to wait. */
  deliver(quote: Quote): boolean {
    if (this.#host.reply(quote)) return true;
    this.#mailbox.send(this.#scope.ctx.sessionManager.getSessionId(), quote);
    this.#mailbox.listen();
    return false;
  }

  /** Answers to what is selected, or lets the user pick a passage. */
  async reply(): Promise<void> {
    const quote = this.#passages.take() ?? (await this.#pick("Reply to"));
    if (quote) this.deliver(quote);
  }

  /** Asks about it in a side conversation; in one, takes it back to the chat it is from. */
  async aside(): Promise<void> {
    const selected = this.#passages.take();
    if (this.asides.isAside) return this.asides.handBack(selected);
    const quote = selected ?? (await this.#pick("Ask aside about"));
    if (quote) await this.asides.open(quote);
  }

  /** Goes to where a passage stands: in the page or document it is from, or in the chat. */
  show({ source: { anchor, path }, text }: Quote): void {
    if (path) this.#host.open(path, { text, ...(anchor === undefined ? {} : { anchor }) });
    else if (anchor === undefined) this.#scope.notify("Where this passage stands was not noted.");
    else if (!this.#passages.show(anchor)) this.#scope.notify("This passage has changed or is no longer in the chat.");
  }

  dispose(): void {
    this.#mailbox.dispose();
    this.#bar.dispose();
    this.#passages.dispose();
  }

  async #pick(title: string): Promise<Quote | undefined> {
    const { ctx, surface } = this.#scope;
    // The session gets an answer when it is complete. Between two prompts it may have gone back to an earlier one.
    const said = ctx.isIdle() ? "" : answerText(this.#answer?.content ?? []);
    const text = said || lastAnswer(ctx);
    const complete = !said || this.#answer?.complete === true;
    const { passagesToPick } = await import("./pick.ts");
    // Pi draws an arrow and some space in front of each.
    const passages = await passagesToPick({ text, complete }, (surface.screen?.terminal.columns ?? 80) - 6);
    if (!this.#scope.live) return undefined;
    const labels = passages.map(({ label }) => label);
    if (!labels.length) {
      this.#scope.notify(
        complete
          ? "There is nothing to answer to yet: no answer, and no text in the clipboard."
          : "The answer is still being written. Each of its parts can be picked as soon as the next one begins.",
      );
      return undefined;
    }
    const chosen = await ctx.ui.select(complete ? title : `${title} · the answer is still being written`, labels);
    return !this.#scope.live || chosen === undefined ? undefined : passages[labels.indexOf(chosen)]?.quote;
  }
}
