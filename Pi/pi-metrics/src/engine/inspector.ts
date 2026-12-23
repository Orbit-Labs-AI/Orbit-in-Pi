import type { TurnInspection } from "../protocol/inspection.ts";
import type { AnswerTo, Question } from "../protocol/questions.ts";
import { CODEMODE_HISTORY, PAGE_LIMIT, type DashboardPage, type ListTotals } from "../protocol/snapshot.ts";
import type { MetricsEngine } from "./engine.ts";
import { entrySections, turnFacts } from "./entry-sections.ts";
import type { SessionMetrics } from "./session-metrics.ts";

type OfKind<K extends Question["kind"]> = Extract<Question, { kind: K }>;
type Answering = { readonly [K in Question["kind"]]: (question: OfKind<K>) => AnswerTo<OfKind<K>> };

/** Whole numbers from 0 on, whatever a dashboard asked for. */
const whole = (value: number): number => Math.max(0, Math.floor(value) || 0);

export function listTotals({ timeline, codemode }: SessionMetrics): ListTotals {
  const { turns, points, events } = timeline;
  return { turns: turns.length, points: points.length, events: events.length, codemode: codemode.count };
}

/** Answers what a dashboard asks about a session beside its snapshot. */
export class Inspector {
  readonly #engine: MetricsEngine;
  readonly #answers: Answering = {
    turn: ({ entryId }) => this.#turn(entryId),
    context: ({ blockId }) => this.#session.context.inspect(blockId),
    codemode: ({ callId, spanId }) => this.#session.codemode.inspect(callId, spanId),
    agent: ({ agentKey }) => this.#session.agents.inspect(agentKey, this.#engine.mainAgent),
    page: (question) => this.#page(question),
  };

  constructor(engine: MetricsEngine) {
    this.#engine = engine;
  }

  answer<Q extends Question>(question: Q): AnswerTo<Q> {
    // SAFETY: the table answers each kind of question with what belongs to it.
    const answer = this.#answers[question.kind] as (asked: Question) => AnswerTo<Q>;
    return answer(question);
  }

  get #session(): SessionMetrics {
    return this.#engine.session;
  }

  #turn(entryId: string): TurnInspection | null {
    const { sessions } = this.#engine.pi;
    const entry = sessions?.getEntry(entryId);
    if (!sessions || !entry) return null;
    const { timeline, context, injections } = this.#session;
    const latest = timeline.turns.at(-1)?.entryId === entryId;
    const injected = injections.get(entryId) ?? (latest ? context.injections : []);
    const facts = turnFacts(timeline.turn(entryId), entry);
    return { entryId, ...facts, sections: [...entrySections(entry, sessions), ...injected] };
  }

  #page({ list, start, limit }: OfKind<"page">): DashboardPage {
    const { timeline, codemode } = this.#session;
    const total = listTotals(this.#session)[list];
    const from = Math.min(whole(start), total);
    const count = Math.min(whole(limit), list === "codemode" ? CODEMODE_HISTORY : PAGE_LIMIT);
    const items = list === "codemode" ? codemode.page(from, count) : timeline[list].slice(from, from + count);
    // SAFETY: the items were taken from the list the page names.
    return { list, start: from, total, items } as DashboardPage;
  }
}
