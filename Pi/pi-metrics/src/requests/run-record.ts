/** One activity from agent_start to agent_settled. A shutdown leaves its outcome unknown. */
export interface RunSummary {
  readonly run: string;
  readonly ttftMs: number | null;
  readonly toolMs: number;
  readonly aborted: boolean | null;
}

export interface RunRecord extends RunSummary {
  readonly state: "running" | "settled" | "interrupted";
  readonly effectiveTps: number | null;
}

export function finishedRun(summary: RunSummary, effectiveTps: number | null): RunRecord {
  return { ...summary, state: summary.aborted === null ? "interrupted" : "settled", effectiveTps };
}
