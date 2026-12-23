import type { DashboardDelta } from "./delta.ts";
import type { AgentInspection, CodemodeInspection, ContextBlockInspection, TurnInspection } from "./inspection.ts";
import type { DashboardPage, DashboardSnapshot, PagedList } from "./snapshot.ts";

interface Questions {
  turn: { entryId: string };
  context: { blockId: string };
  codemode: { callId: string; spanId?: string | undefined };
  agent: { agentKey: string };
  /** The items of a list from `start` on, at most `limit` and never more than a page. */
  page: { list: PagedList; start: number; limit: number };
}

interface Answers {
  turn: TurnInspection;
  context: ContextBlockInspection;
  codemode: CodemodeInspection;
  agent: AgentInspection;
  page: DashboardPage;
}

type QuestionKind = keyof Questions;

/** What a dashboard asks for once somebody looks at it, and its snapshot does not hold. */
export type Question = { [K in QuestionKind]: Readonly<{ kind: K } & Questions[K]> }[QuestionKind];

/** Null when there is nothing to tell, for example of an entry on a branch that was left. */
export type AnswerTo<Q extends Question> = Answers[Q["kind"]] | null;

/** Where a dashboard gets what it shows. */
export interface DashboardSource {
  getSnapshot(): DashboardSnapshot;
  /** Tells of every change after the snapshot; returns how to stop that. */
  subscribe(listener: (delta: DashboardDelta) => void): () => void;
  answer<Q extends Question>(question: Q): AnswerTo<Q>;
}
