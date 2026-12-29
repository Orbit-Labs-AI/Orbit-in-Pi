import { isAbsolute } from "node:path";
import type { PageMarks, PagePassage } from "../browser/page-replies.ts";
import type { PageEvents } from "../browser/page.ts";
import { fileType } from "../files/types.ts";
import { isRecord } from "../kit/json.ts";
import { pictureRegion } from "./picture-region.ts";
import { replyFrom, type Reply, type WaitingReply } from "./reply.ts";

export interface PageReply extends Reply {
  readonly id?: number;
  readonly remove?: true;
}

interface PageQuotesOptions {
  bar(): PageMarks["bar"];
  quote(quote: PageReply, aside: boolean): void;
  /** What is being written in a page, or nothing any more. */
  writing?(page: string, draft: PageReply | undefined): void;
  marked(): void;
}

/** Only page or document passages can come from the viewer. Never trust a number without its passages. */
export function pageReplyFrom(value: unknown): PageReply | undefined {
  if (!isRecord(value) || !Array.isArray(value.passages)) return;
  const { id, remove } = value;
  if (id !== undefined && (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1)) return;
  if (remove !== undefined && (remove !== true || id === undefined)) return;
  const reply = replyFrom(value);
  if (
    !reply ||
    !reply.passages.every(
      ({ source }) =>
        source.kind !== "answer" &&
        (source.path ? isAbsolute(source.path) : source.kind === "document" && !!pictureRegion(source.anchor)),
    )
  )
    return;
  return { ...reply, ...(id !== undefined ? { id } : {}), ...(remove ? { remove: true } : {}) };
}

export class PageQuotes {
  readonly #options: PageQuotesOptions;
  #waiting: readonly WaitingReply[] = [];

  constructor(options: PageQuotesOptions) {
    this.#options = options;
  }

  mark(waiting: readonly WaitingReply[]): void {
    this.#waiting = waiting;
    this.#options.marked();
  }

  events(file: string, title: () => string): Pick<PageEvents, "quote" | "writing" | "marks"> {
    const reader = fileType(file)?.reader;
    const kind = reader === "web" || reader === "drawing" ? "page" : "document";
    const replyOf = (passage: PagePassage): PageReply | undefined => {
      const { id, remove, comment } = passage;
      const parts = passage.passages === undefined ? [passage] : passage.passages;
      if (!Array.isArray(parts)) return undefined;
      const name = title();
      const passages = parts.map((part: unknown) =>
        isRecord(part)
          ? { text: part.text, source: { kind, title: name, path: file, place: part.place, anchor: part.anchor } }
          : undefined,
      );
      return pageReplyFrom({ passages, comment, id, remove });
    };
    return {
      quote: (passage, aside) => {
        const quote = replyOf(passage);
        if (!quote || (aside && quote.id !== undefined)) return false;
        this.#options.quote(quote, aside);
        return true;
      },
      writing: (passage) => this.#options.writing?.(file, passage && replyOf(passage)),
      marks: () => this.#marksOf(file),
    };
  }

  #marksOf(file: string): PageMarks {
    const marks = this.#waiting.flatMap(({ id, comment, passages }) => {
      if (!passages.every(({ source }) => source.path === file)) return [];
      return passages.map(({ text, source: { anchor, place } }) => ({
        id,
        text,
        comment,
        ...(anchor === undefined ? {} : { anchor }),
        ...(place === undefined ? {} : { place }),
      }));
    });
    return { marks, bar: this.#options.bar() };
  }
}
