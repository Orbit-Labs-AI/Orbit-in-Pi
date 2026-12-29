import { pageFile } from "../documents/page-files.ts";
import { PALETTE } from "../documents/style.ts";
import { isRecord } from "../kit/json.ts";
import { MAX_COMMENT_BYTES } from "../kit/prompt.ts";
import type { PageScripts } from "./page-session.ts";

/** A document that takes longer to open is shown from its beginning. */
const ARRIVAL_MS = 15_000;

/** What it is made of, each part after those it needs. */
const SCRIPTS = [
  "page-text.js",
  "passages.js",
  "element-blocks.js",
  "element-words.js",
  "block-picker.js",
  "comment-field.js",
  "reply-marks.js",
  "reveal.js",
  "replies.js",
];

/** The function the bar reports with; it takes it away before any code of the page runs. */
export const REPLIES_BINDING = "__piReplies";

/** A passage as the script in the page reports it, unchecked: its text, comment, place, anchor and source. */
export type PagePassage = Readonly<Record<string, unknown>>;

/** What it takes to find a passage in its page. */
export interface PassagePlace {
  readonly text: string;
  readonly anchor?: string;
}

/** A passage that is answered to at the prompt. Those of one reply have its number and its comment. */
interface PageMark extends PassagePlace {
  readonly id: number;
  readonly comment: string;
  readonly place?: string;
}

/** What waits at the prompt, to be marked in the page, and its bar: whether it comes by itself, and its shortcuts. */
export interface PageMarks {
  readonly marks: readonly PageMark[];
  readonly bar: { readonly shown: boolean; readonly reply: string; readonly aside: string };
}

export interface PageReplyEvents {
  /** The user answers to a passage, asks about it aside, or changes or removes a reply. False when that was refused. */
  quote(passage: PagePassage, aside: boolean): boolean | void;
  /** What waits at the prompt by now. */
  marks(): PageMarks;
  /** A comment that is not saved yet, after each change of it; without one, there is none any more. */
  writing?(passage: PagePassage | undefined): void;
  notice(text: string): void;
  copy(text: string): void;
  /** Choosing blocks began or ended. */
  selecting?(): void;
}

interface PageRepliesOptions {
  readonly events: PageReplyEvents;
  /** A click or key of the user came in just now. */
  recent(): boolean;
  /** Where the cursor of the field is, as the page's own script reports that of its fields. */
  caret(value: string): void;
}

/** The bar beside a selection in a page, the field for a comment and the marks of what was answered to. */
export class PageReplies {
  readonly #scripts: PageScripts;
  readonly #options: PageRepliesOptions;
  #open = false;
  /** A comment outlives the document it is written in: the model may change its file at any moment. */
  #snapshot: PagePassage | undefined;
  #draft: string | undefined;
  /** The chat has a copy of the draft. */
  #copied = false;
  /** Shortcuts that are being carried out. What the page answers with meanwhile is what the user asked for. */
  #asked = 0;
  #selecting = false;
  /** Blocks were chosen in this document, and may still be when it is loaded anew. */
  #used = false;
  /** What was chosen in the document before this one, whose words may not stand there any more. */
  #chosen: { readonly passages: readonly PagePassage[]; readonly on: boolean } | undefined;
  /** Where the user wants to go, also when the document is only on its way. */
  #wanted: { readonly passage: PassagePlace; readonly until: number } | undefined;

  constructor(scripts: PageScripts, options: PageRepliesOptions) {
    this.#scripts = scripts;
    this.#options = options;
  }

  async install(): Promise<void> {
    const styles = {
      bar: [PALETTE.replaceAll(":root", ":host"), pageFile("replies.css")].join("\n"),
      field: [PALETTE, pageFile("comment-field.css")].join("\n"),
    };
    await this.#scripts.install(
      REPLIES_BINDING,
      `
      ${["among.mjs", "block-set.mjs"].map((name) => pageFile(name).replace("export ", "")).join("\n")}
      ${SCRIPTS.map(pageFile).join("\n")}
      const texts = globalThis.piPageText();
      const elements = globalThis.piElementWords(texts, globalThis.piElementBlocks(texts));
      const passages = globalThis.piPassages(texts, elements);
      globalThis.piReplies = post && globalThis.piReplies(post, ${JSON.stringify(styles)}, passages, { BlockSet, elements, maxBytes: ${MAX_COMMENT_BYTES} });
    `,
    );
  }

  /** Our own script says this, and no code of the page can: still a click or key of the user comes before an answer. */
  heard(payload: unknown): void {
    const report: unknown = typeof payload === "string" ? JSON.parse(payload) : undefined;
    if (!isRecord(report)) return;
    const { type, value } = report;
    const { caret, events } = this.#options;
    if (type === "snapshot" && isRecord(value)) {
      this.#snapshot = value;
      this.report();
    } else if (typeof value !== "string") return;
    else if (type === "reply" || type === "aside" || type === "remove") this.#take(value, type);
    else if (type === "ready") void this.#begin().catch(() => undefined);
    else if (type === "caret") caret(value);
    else if (type === "copy") {
      if (this.#asked || this.#options.recent()) events.copy(value);
    } else if (type === "selecting") {
      this.#selecting = value !== "";
      this.#used = true;
      events.selecting?.();
    }
    // A passage the user wanted to see.
    else if (type === "lost")
      events.notice("This passage is not there any more, or not in one place only. Press / to search for it.");
    // What is there to be closed, and the comment being written with its passage; empty for nothing.
    else if (type === "open") {
      this.#open = value !== "";
      if (!this.#open || value === "blocks") this.#forget();
    } else if (type === "draft") {
      this.#draft = value;
      this.report();
    }
  }

  /** What is written and not saved. */
  get #unsaved(): PagePassage | undefined {
    const { saved = "" } = this.#snapshot ?? {};
    const comment = this.#draft?.trim();
    if (comment === undefined || comment === saved) return undefined;
    return { ...this.#snapshot, comment };
  }

  /** The viewer can end at any moment. The chat has a copy of what would go with it. */
  report(): void {
    const draft = this.#unsaved;
    if (!draft && !this.#copied) return;
    this.#copied = draft !== undefined;
    this.#options.events.writing?.(draft);
  }

  #forget(): void {
    this.#snapshot = this.#draft = undefined;
    this.report();
  }

  /** The page goes. What is written in it goes to the prompt. */
  end(): void {
    const draft = this.#unsaved;
    if (draft) this.#options.events.quote(draft, false);
    this.#forget();
  }

  /** Whether the user chooses blocks of the page instead of using it. */
  get selecting(): boolean {
    return this.#selecting;
  }

  /** Switches that on or off, or over, and says whether it is on. */
  select(on?: boolean): Promise<boolean> {
    return this.#run<boolean>(`select(${on ?? ""})`);
  }

  /** The document is about to be loaded anew. What was chosen in it stays chosen, with the words it had. */
  async leave(): Promise<void> {
    if (!this.#used) return;
    const on = this.#selecting;
    this.#selecting = this.#used = false;
    const passages = await this.#run<readonly PagePassage[] | undefined>("chosen()").catch(() => undefined);
    this.#chosen = passages && { passages, on };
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
    this.#asked++;
    try {
      return (await this.#run<boolean | undefined>(`act(${JSON.stringify(what)})`)) === true;
    } finally {
      this.#asked--;
    }
  }

  /** Goes to a passage and selects it. */
  async reveal(passage: PassagePlace): Promise<void> {
    this.#wanted = { passage, until: performance.now() + ARRIVAL_MS };
    await this.#run(`reveal(${JSON.stringify(passage)})`);
  }

  /** A comment goes out once, and its field closes when it has. Any other stays there, and the user reads why. */
  #take(comment: string, as: "aside" | "remove" | "reply"): void {
    const { events, recent } = this.#options;
    const passage = this.#snapshot;
    if (!passage) return;
    if (Buffer.byteLength(comment) > MAX_COMMENT_BYTES)
      return events.notice("Comment too long. Shorten it to 128 KiB or less.");
    if (!this.#asked && !recent())
      return events.notice("The page was busy, so nothing was sent. Press Enter or the button again.");
    const said = { ...passage, comment, ...(as === "remove" ? { remove: true } : {}) };
    if (events.quote(said, as === "aside") === false)
      return events.notice("This comment could not be taken. Copy it, and select the passage again.");
    this.#forget();
    void this.#run("taken()").catch(() => undefined);
  }

  async #begin(): Promise<void> {
    const draft = this.#draft === undefined ? undefined : { ...this.#snapshot, comment: this.#draft };
    const wanted = this.#wanted;
    const chosen = this.#chosen;
    this.#open = false;
    this.#chosen = undefined;
    await this.refresh();
    if (chosen) await this.#run(`choose(${JSON.stringify(chosen.passages)}, ${chosen.on})`);
    if (draft) await this.#run(`resume(${JSON.stringify(draft)})`);
    if (wanted && performance.now() < wanted.until) await this.#run(`reveal(${JSON.stringify(wanted.passage)})`);
  }

  #run<T = void>(call: string): Promise<T> {
    const expression = `globalThis.piReplies?.${call}`;
    return this.#scripts.run<T>(expression);
  }
}
