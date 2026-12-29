import type { Reading } from "../kit/layout/reader.ts";
import { Reader } from "../kit/layout/reader.ts";
import type { AnswerTo, Question } from "../protocol/questions.ts";
import {
  PAGE_LIMIT,
  CODEMODE_HISTORY,
  type DashboardPage,
  type ListItems,
  type PagedList,
} from "../protocol/snapshot.ts";
import type { DashboardHost } from "./contract.ts";

// Install the ticket first: overlay answers are synchronous, pane answers may arrive out of order.
class Latest<Q extends Question> {
  readonly #host: DashboardHost;
  #pending?: Q;
  constructor(host: DashboardHost) {
    this.#host = host;
  }
  get loading() {
    return this.#pending !== undefined;
  }
  cancel() {
    this.#pending = undefined;
  }
  ask(query: Q, receive: (answer: AnswerTo<Q>) => void) {
    this.#pending = query;
    this.#host.ask(query, (answer) => {
      if (this.#pending !== query) return;
      this.#pending = undefined;
      receive(answer);
    });
  }
}

/** What is known of the item one looks at. It is asked for when it is drawn, and again when its version changes. */
export class Detail<Q extends Exclude<Question, { kind: "page" }>> {
  readonly #request: Latest<Q>;
  #subject = "";
  #version = "";
  #value: AnswerTo<Q> | undefined;

  constructor(host: DashboardHost) {
    this.#request = new Latest(host);
  }

  /** Undefined while the first answer is on its way; null when there is none. */
  of(question: Q, version = ""): AnswerTo<Q> | undefined {
    const subject = JSON.stringify(question);
    if (subject !== this.#subject) this.#value = undefined;
    if (subject !== this.#subject || version !== this.#version) {
      this.#subject = subject;
      this.#version = version;
      this.#request.ask(question, (answer) => {
        this.#value = answer;
      });
    }
    return this.#value;
  }

  forget(): void {
    this.#request.cancel();
    this.#subject = "";
  }
}

/** The reader of what is selected, which begins at the top with every other item. */
export class Glance {
  #id: string | undefined;
  #reader: Reader | undefined;

  of(id: string, read: () => Reading): Reader {
    if (id !== this.#id) this.#reader = undefined;
    this.#id = id;
    return (this.#reader ??= new Reader(read));
  }
}

type PageQuestion = Extract<Question, { kind: "page" }>;
type Page<L extends PagedList> = { list: L; start: number; items: ListItems[L][] };

function matches<L extends PagedList>(page: DashboardPage, list: L): page is DashboardPage & Page<L> {
  return page.list === list;
}

export type Toward = "oldest" | "older" | "newer" | "latest";

export class History<L extends PagedList> {
  readonly #request: Latest<PageQuestion>;
  readonly #list: L;
  #live: readonly ListItems[L][] = [];
  #first = 0;
  #page?: Page<L>;

  constructor(host: DashboardHost, list: L) {
    this.#request = new Latest(host);
    this.#list = list;
  }

  update(items: readonly ListItems[L][], total: number, replaced: boolean) {
    if (replaced) this.#resume();
    this.#live = items;
    this.#first = Math.max(0, total - items.length);
  }

  get items(): readonly ListItems[L][] {
    return this.#page?.items ?? this.#live;
  }
  get first() {
    return this.#page?.start ?? this.#first;
  }
  /** Whether an older page is on show instead of the latest items. */
  get reading() {
    return !!this.#page;
  }
  get last() {
    return this.first + this.items.length - 1;
  }

  /**
   * Goes where the items that are here do not reach: beyond the edge one is at, or to an end. False where they do, so
   * that it is a step like any other. `select` gets the position of the item to go on with, now or with a later answer.
   */
  turn(toward: Toward, isAtEdge: boolean, select: (index: number) => void): boolean {
    if (toward === "latest") {
      if (!this.#resume()) return false;
      select(this.items.length - 1);
    } else if (toward === "newer") {
      if (!isAtEdge || !this.reading) return false;
      this.#go(this.last + 1, "newer", select);
    } else {
      if (this.first === 0 || (toward === "older" && !isAtEdge)) return false;
      this.#go(toward === "oldest" ? 0 : this.first - 1, "older", select);
    }
    return true;
  }

  #resume(): boolean {
    const away = this.reading || this.#request.loading;
    this.#request.cancel();
    this.#page = undefined;
    return away;
  }

  // Older pages end at the target, newer pages start at it. The live list continues to grow underneath.
  #go(target: number, direction: "older" | "newer", select: (index: number) => void) {
    const absolute = Math.max(0, target);
    if (absolute >= this.#first) {
      this.#resume();
      select(absolute - this.#first);
      return;
    }
    const list = this.#list;
    const size = list === "codemode" ? CODEMODE_HISTORY : PAGE_LIMIT;
    const start = direction === "older" ? Math.max(0, absolute + 1 - size) : absolute;
    this.#request.ask({ kind: "page", list, start, limit: Math.min(size, this.#first - start) }, (page) => {
      if (!page || !matches(page, list)) return;
      this.#page = page;
      select(Math.max(0, Math.min(absolute - page.start, page.items.length - 1)));
    });
  }
}
