import type { UserGestures } from "./gestures.ts";
import { oneLine, type PageProblems } from "./page-problems.ts";
import type { PageServer } from "./page-server.ts";
import type { PageSession } from "./page-session.ts";

/** An address in a question is shown this far; beyond it the question says how long it is. */
const MAX_ADDRESS = 400;

interface PageQuestionsOptions {
  readonly session: PageSession;
  readonly server: Pick<PageServer, "trusted" | "invented">;
  readonly gestures: UserGestures;
  readonly problems: Pick<PageProblems, "add">;
  readonly events: {
    open(url: string): void;
    notice(text: string): void;
    /** There is a question, or none any more. */
    question(): void;
  };
  /** Whether anybody sees the page, and with it the question. */
  seen(): boolean;
}

/** What a page wants a yes or no to: its own question, or an address outside of it that it wants to open. */
export class PageQuestions {
  readonly #options: PageQuestionsOptions;
  #asked: string | undefined;
  /** An address the page wants to open and no link the user pressed leads to, and since when they are asked about it. */
  #leaving: { readonly address: string; readonly since: number } | undefined;

  constructor(options: PageQuestionsOptions) {
    this.#options = options;
  }

  get text(): string | undefined {
    if (this.#asked !== undefined || !this.#leaving) return this.#asked;
    const { address } = this.#leaving;
    const long = address.length > MAX_ADDRESS ? ` of ${address.length} characters` : "";
    return `Let the page open this address${long}? ${address.slice(0, MAX_ADDRESS)}`;
  }

  /** Since when the user is asked about an address. A key that was meant for the page must not say yes to one. */
  get leaving(): number | undefined {
    return this.#asked === undefined ? this.#leaving?.since : undefined;
  }

  async answer(accept: boolean): Promise<void> {
    const { events, session } = this.#options;
    const leaving = this.#leaving;
    const asked = this.#asked !== undefined;
    this.drop();
    if (asked || leaving) events.question();
    if (asked) {
      const answered = session.callNow("Page.handleJavaScriptDialog", { accept });
      session.resume();
      await answered;
    } else if (leaving && accept) events.open(leaving.address);
  }

  /**
   * An address outside the page. It can carry whatever the page read, so it opens at once only for a press on a link that
   * leads there, and that link must stand in the page's file if the page had anything else to read. Any other is asked
   * about. A reader is our own code and opens only what the document links.
   */
  async leave(address: string): Promise<void> {
    const { events, gestures, problems, seen, server } = this.#options;
    const url = URL.parse(address)?.href;
    const pressed = gestures.target;
    if (!url || !/^(?:https?|mailto):/.test(url) || !gestures.recent) return;
    const objection = gestures.spend("open");
    if (objection) {
      problems.add(objection);
      return;
    }
    const { link, written } = await pressed;
    if (server.trusted || (link === url && !server.invented(written))) {
      events.open(url);
      return;
    }
    if (!seen()) return;
    this.#leaving = { address: url, since: performance.now() };
    events.question();
  }

  dialog(type: string, message: string): void {
    const { events, gestures, problems, session } = this.#options;
    if (type === "confirm" && gestures.recent) {
      this.#leaving = undefined;
      this.#asked = oneLine(message);
      session.wait();
      events.question();
      return;
    }
    if (type === "alert") events.notice(oneLine(message));
    if (type === "prompt") problems.add("prompt() cannot be answered here: ask with a field in the page.");
    if (type === "confirm") problems.add("confirm() is answered with no unless a click or key came before it.");
    const accept = type === "alert" || type === "beforeunload";
    void session.call("Page.handleJavaScriptDialog", { accept }).catch(() => undefined);
  }

  /** The user answered the browser itself. */
  answered(): void {
    this.#asked = undefined;
    this.#options.session.resume();
  }

  /** Nobody sees the page any more, so nobody is asked about an address. */
  hidden(): void {
    this.#leaving = undefined;
  }

  drop(): void {
    this.#leaving = undefined;
    this.#asked = undefined;
  }
}
