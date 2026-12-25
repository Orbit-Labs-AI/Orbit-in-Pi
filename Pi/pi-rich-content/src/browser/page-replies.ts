import { pageFile } from "../documents/page-files.ts";
import { PALETTE } from "../documents/style.ts";
import { fileType } from "../files/types.ts";
import { isRecord } from "../kit/json.ts";
import { WORLD, type PageSession } from "./page-session.ts";

/** A document that takes longer to open is shown from its beginning. */
const ARRIVAL_MS = 15_000;

/** The function the bar reports with; it takes it away before any code of the page runs. */
export const REPLIES_BINDING = "__piReplies";

/** A passage as the script in the page reports it, unchecked: its text, comment, place, anchor and source. */
export type PagePassage = Readonly<Record<string, unknown>>;

/** What it takes to find a passage in its page. */
export interface PassagePlace {
  readonly text: string;
  readonly anchor?: string;
}

/** What waits at the prompt, to be marked in the page, and its bar: whether it comes by itself, and its shortcuts. */
export interface PageMarks {
  readonly marks: readonly { readonly id: number; readonly text: string; readonly anchor?: string }[];
  readonly bar: { readonly shown: boolean; readonly reply: string; readonly aside: string };
}

interface PageRepliesOptions {
  readonly events: {
    /** The user answers to a passage, or asks about it aside. */
    quote(passage: PagePassage, aside: boolean): void;
    /** What waits at the prompt by now. */
    marks(): PageMarks;
    notice(text: string): void;
  };
  /** A click or key of the user came in just now. */
  recent(): boolean;
  /** Where the cursor of the field is, as the page's own script reports that of its fields. */
  caret(value: string): void;
}

/** The bar beside a selection in a page, the field for a comment and the marks of what was answered to. */
export class PageReplies {
  readonly #session: PageSession;
  readonly #options: PageRepliesOptions;
  /** The page runs code that is not ours, so the bar lives in a world of its own. */
  readonly #foreign: boolean;
  #open = false;
  /** A comment outlives the document it is written in: the model may change its file at any moment. */
  #snapshot: PagePassage | undefined;
  #draft: string | undefined;
  /** Where the user wants to go, also when the document is only on its way. */
  #wanted: { readonly passage: PassagePlace; readonly until: number } | undefined;

  constructor(session: PageSession, file: string, options: PageRepliesOptions) {
    this.#session = session;
    this.#options = options;
    const reader = fileType(file)?.reader;
    this.#foreign = reader === "web" || reader === "drawing";
  }

  async install(): Promise<void> {
    const css = [PALETTE.replaceAll(":root", ":host"), pageFile("replies.css")].join("\n");
    // A frame inside the page has a document of its own; the bar and the marks belong to the page.
    const source = `if (top === globalThis) {
      const post = globalThis.${REPLIES_BINDING};
      delete globalThis.${REPLIES_BINDING};
      ${pageFile("among.mjs").replace("export ", "")}
      ${pageFile("passages.js")}
      ${pageFile("replies.js")}
      globalThis.piReplies = post && globalThis.piReplies(post, ${JSON.stringify(css)}, globalThis.piPassages());
    }`;
    await Promise.all([
      this.#session.call("Runtime.addBinding", {
        name: REPLIES_BINDING,
        ...(this.#foreign ? { executionContextName: WORLD } : {}),
      }),
      this.#session.call("Page.addScriptToEvaluateOnNewDocument", {
        source,
        ...(this.#foreign ? { worldName: WORLD } : {}),
      }),
    ]);
  }

  /** Our own script says this, and no code of the page can: still a click or key of the user comes before an answer. */
  heard(payload: unknown): void {
    const report: unknown = typeof payload === "string" ? JSON.parse(payload) : undefined;
    if (!isRecord(report)) return;
    const { type, value } = report;
    const { caret, events, recent } = this.#options;
    if (type === "snapshot" && isRecord(value)) this.#snapshot = value;
    else if (typeof value !== "string") return;
    else if (type === "reply" || type === "aside") {
      if (this.#snapshot && recent()) events.quote({ ...this.#snapshot, comment: value }, type === "aside");
    } else if (type === "large") events.notice("Comment too long. Shorten it to 128 KiB or less.");
    else if (type === "ready") void this.#begin().catch(() => undefined);
    else if (type === "caret") caret(value);
    // A passage the user wanted to see.
    else if (type === "lost")
      events.notice("This passage is not there any more, or not in one place only. Press / to search for it.");
    // What is there to be closed, and the comment being written with its passage; empty for nothing.
    else if (type === "open") {
      this.#open = value !== "";
      if (!this.#open) this.#snapshot = this.#draft = undefined;
    } else if (type === "draft") this.#draft = value;
  }

  /** Whether the bar or the field for a comment is open, which Escape closes. */
  get open(): boolean {
    return this.#open;
  }

  async selection(): Promise<string> {
    const field = await this.#run<string | undefined>("copy(true)");
    const held = this.#snapshot?.text;
    return field ?? (typeof held === "string" ? held : "");
  }

  async refresh(): Promise<void> {
    const { bar, marks } = this.#options.events.marks();
    await this.#run(`set(${JSON.stringify(marks)}, ${JSON.stringify(bar)})`);
  }

  /** What a button of the bar does, for its shortcut; false when nothing is selected. */
  async act(what: "reply" | "aside"): Promise<boolean> {
    return (await this.#run<boolean | undefined>(`act(${JSON.stringify(what)})`)) === true;
  }

  /** Goes to a passage and selects it. */
  async reveal(passage: PassagePlace): Promise<void> {
    this.#wanted = { passage, until: performance.now() + ARRIVAL_MS };
    await this.#run(`reveal(${JSON.stringify(passage)})`);
  }

  async #begin(): Promise<void> {
    const draft = this.#draft === undefined ? undefined : { ...this.#snapshot, comment: this.#draft };
    const wanted = this.#wanted;
    this.#open = false;
    await this.refresh();
    if (draft) await this.#run(`resume(${JSON.stringify(draft)})`);
    if (wanted && performance.now() < wanted.until) await this.#run(`reveal(${JSON.stringify(wanted.passage)})`);
  }

  #run<T = void>(call: string): Promise<T> {
    const expression = `globalThis.piReplies?.${call}`;
    return this.#foreign ? this.#session.inspect<T>(expression) : this.#session.evaluate<T>(expression);
  }
}
