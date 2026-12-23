import type { DashboardDelta, WindowTrim } from "../protocol/delta.ts";
import type { AnswerTo, Question } from "../protocol/questions.ts";
import type { DashboardSnapshot } from "../protocol/snapshot.ts";
import type { Palette, ThemeMode } from "./palette.ts";
import type { Row } from "./rows.ts";

export interface DashboardHost {
  /** Gets an answer, now or later, exactly once; null also when none came in time. The host draws afterwards. */
  ask<Q extends Question>(question: Q, receive: (answer: AnswerTo<Q>) => void): void;
  refresh(): void;
  close(): void;
}

export interface DashboardLook {
  readonly theme: ThemeMode;
  readonly truecolor: boolean;
}

/** What the mouse did at a cell, counted from the top left of the dashboard. */
export interface DashboardPointer {
  readonly kind: "click" | "wheelUp" | "wheelDown";
  readonly column: number;
  readonly row: number;
}

export interface Update {
  readonly snapshot: DashboardSnapshot;
  readonly delta: DashboardDelta;
  readonly trim?: WindowTrim;
}

export interface Frame {
  readonly snap: DashboardSnapshot;
  readonly p: Palette;
  readonly cols: number;
  readonly bodyRows: number;
  readonly includeAllAgents: boolean;
}

/** A key, and what it does. */
export type Hint = readonly [key: string, does: string];

export interface Tab {
  readonly label: string;
  readonly short: string;
  readonly hints: readonly Hint[];
  /** Its figures are those of all agents or of the main session alone, as the user likes. */
  readonly scoped?: true;
  badge?(snapshot: DashboardSnapshot): string;
  receive?(change: Update): void;
  enter?(): void;
  capture?(key: string): boolean;
  prompt?(p: Palette): string | undefined;
  press(key: string, columns: number): void;
  draw(frame: Frame): Row[];
}
