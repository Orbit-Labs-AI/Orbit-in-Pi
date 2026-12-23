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

export class Detail<Q extends Exclude<Question, { kind: "page" }>> {
  readonly #request: Latest<Q>;
  open = false;
  target?: Q;
  value: AnswerTo<Q> = null;

  constructor(host: DashboardHost) {
    this.#request = new Latest(host);
  }
  get loading() {
    return this.#request.loading;
  }

  load(query: Q) {
    this.target = query;
    this.#request.ask(query, (answer) => {
      this.value = answer;
    });
  }

  clear() {
    this.#request.cancel();
    this.value = null;
    this.target = undefined;
  }
}

type PageQuestion = Extract<Question, { kind: "page" }>;
type Page<L extends PagedList> = { list: L; start: number; items: ListItems[L][] };

function matches<L extends PagedList>(page: DashboardPage, list: L): page is DashboardPage & Page<L> {
  return page.list === list;
}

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

  update(items: readonly ListItems[L][], total: number) {
    this.#live = items;
    this.#first = Math.max(0, total - items.length);
  }

  get items(): readonly ListItems[L][] {
    return this.#page?.items ?? this.#live;
  }
  get first() {
    return this.#page?.start ?? this.#first;
  }
  get reading() {
    return !!this.#page;
  }
  get last() {
    return this.first + this.items.length - 1;
  }
  get note() {
    return this.#page && this.items.length ? `${this.first}–${this.last}, End: latest` : "";
  }

  resume(): boolean {
    const away = this.reading || this.#request.loading;
    this.#request.cancel();
    this.#page = undefined;
    return away;
  }

  // Older pages end at the target, newer pages start at it. The live list continues to grow underneath.
  go(target: number, direction: "older" | "newer", select: (index: number, absolute: number) => void) {
    const absolute = Math.max(0, target);
    if (absolute >= this.#first) {
      this.resume();
      select(absolute - this.#first, absolute);
      return;
    }
    const list = this.#list;
    const size = list === "codemode" ? CODEMODE_HISTORY : PAGE_LIMIT;
    const start = direction === "older" ? Math.max(0, absolute + 1 - size) : absolute;
    this.#request.ask({ kind: "page", list, start, limit: Math.min(size, this.#first - start) }, (page) => {
      if (!page || !matches(page, list)) return;
      this.#page = page;
      select(Math.max(0, Math.min(absolute - page.start, page.items.length - 1)), absolute);
    });
  }
}
