import type { PageMarks } from "../browser/page-replies.ts";
import type { PageEvents } from "../browser/page.ts";
import { fileType } from "../files/types.ts";
import { quoteFrom, type Quote, type WaitingQuote } from "./quote.ts";

interface PageQuotesOptions {
  bar(): PageMarks["bar"];
  /** Puts a passage at the prompt, or opens a side conversation about it. */
  quote(quote: Quote, aside: boolean): void;
  /** The pages that are open mark other passages now. */
  marked(): void;
}

/** The passages of pages and documents the user answers to: as quotes on their way out, as marks on their way back. */
export class PageQuotes {
  readonly #options: PageQuotesOptions;
  #waiting: readonly WaitingQuote[] = [];

  constructor(options: PageQuotesOptions) {
    this.#options = options;
  }

  /** What waits at the prompt by now. */
  mark(waiting: readonly WaitingQuote[]): void {
    this.#waiting = waiting;
    this.#options.marked();
  }

  /** What the page of a file says about answers to it, and asks. */
  events(file: string, title: () => string): Pick<PageEvents, "quote" | "marks"> {
    const reader = fileType(file)?.reader;
    const kind = reader === "web" || reader === "drawing" ? "page" : "document";
    return {
      quote: (passage, aside) => {
        const { anchor, comment, place } = passage;
        const source = { kind, title: title(), path: file, place, anchor };
        const quote = quoteFrom({ text: passage.text, comment, source });
        if (quote) this.#options.quote(quote, aside);
      },
      marks: () => this.#marksOf(file),
    };
  }

  #marksOf(file: string): PageMarks {
    const marks = this.#waiting.flatMap(({ id, source: { anchor, path }, text }) =>
      path === file ? [{ id, text, ...(anchor === undefined ? {} : { anchor }) }] : [],
    );
    return { marks, bar: this.#options.bar() };
  }
}
