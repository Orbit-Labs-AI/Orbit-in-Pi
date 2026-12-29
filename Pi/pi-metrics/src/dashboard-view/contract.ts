import type { Line } from "../kit/layout/line.ts";
import type { Look } from "../kit/layout/look.ts";
import type { Action, View, Views } from "../kit/layout/view.ts";
import type { DashboardDelta, WindowTrim } from "../protocol/delta.ts";
import type { AnswerTo, Question } from "../protocol/questions.ts";
import type { Appearance, DashboardSnapshot } from "../protocol/snapshot.ts";

export interface DashboardHost {
  /** Gets an answer, now or later, exactly once; null also when none came in time. The host draws afterwards. */
  ask<Q extends Question>(question: Q, receive: (answer: AnswerTo<Q>) => void): void;
  refresh(): void;
  appearance?(): Appearance;
}

/** What a tab has around it. */
export interface Surroundings extends Views, DashboardHost {
  readonly look: Look;
}

export interface Update {
  readonly snapshot: DashboardSnapshot;
  readonly delta: DashboardDelta;
  readonly trim?: WindowTrim | undefined;
}

/** What belongs to the selected item. */
export interface Preview {
  readonly view: View;
  open(): void;
}

export interface Tab {
  readonly label: string;
  /** What one finds here, for the menu of the tabs. */
  readonly about: string;
  /** From this width on, what belongs to the selected item stands beside the tab; on a high screen it stands below. */
  readonly beside: number;
  readonly actions: readonly Action[];
  readonly typing?: boolean;
  badge?(snapshot: DashboardSnapshot): string;
  receive(update: Update): void;
  /** As many rows as it needs, and `rows` at most. */
  draw(width: number, rows: number, look: Look): readonly Line[];
  press(key: string, text: string): boolean;
  scroll(rows: number): void;
  preview?(): Preview | undefined;
}
