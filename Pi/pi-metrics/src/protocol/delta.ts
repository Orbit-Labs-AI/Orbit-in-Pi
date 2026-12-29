import {
  CODEMODE_HISTORY,
  DASHBOARD_WINDOW,
  windowed,
  type DashboardCodemode,
  type DashboardSessionMeta,
  type DashboardSnapshot,
  type LiveFigures,
  type TimingCorrection,
  type TrajectoryEvent,
  type TrajectoryPoint,
  type TurnSummary,
} from "./snapshot.ts";

/** The parts of a snapshot a patch replaces whole. */
export type SnapshotSection = "session" | "model" | "telemetry" | "agents" | "context" | "contents" | "codemode";

interface LiveTick extends LiveFigures {
  type: "live_tick";
  version: number;
  status: DashboardSessionMeta["status"];
  /** The counters with the running scripts alone, which replace their earlier copies. */
  codemodeLive?: DashboardCodemode;
}

export interface SnapshotPatch extends Partial<Pick<DashboardSnapshot, SnapshotSection | "listTotals">> {
  type: "patch";
  version: number;
  /** The same with the scripts that changed, also those that ended. */
  codemodeLive?: DashboardCodemode;
  turnsAppend?: TurnSummary[];
  pointsAppend?: TrajectoryPoint[];
  eventsAppend?: TrajectoryEvent[];
  timings?: TimingCorrection[];
  /** Turns whose tool results have arrived since a reader could have asked for them. */
  resultsFor?: string[];
}

export type DashboardDelta = { type: "snapshot"; snapshot: DashboardSnapshot } | LiveTick | SnapshotPatch;

/** What left a dashboard's window when a patch was applied. */
export interface WindowTrim {
  turns: TurnSummary[];
  points: number;
  events: number;
}

type TrimListener = (snapshot: DashboardSnapshot, trim: WindowTrim) => void;

/** A list is cut only once it is this much too long, so that trimming costs nothing for each item. */
const SLACK = DASHBOARD_WINDOW / 4;

function append<T>(list: T[], items: readonly T[] = []): T[] {
  for (const item of items) list.push(item);
  return list.length > DASHBOARD_WINDOW + SLACK ? list.splice(0, list.length - DASHBOARD_WINDOW) : [];
}

function mergeLive(known: DashboardCodemode, live: DashboardCodemode): DashboardCodemode {
  const executions = [...known.executions];
  for (const execution of live.executions) {
    const at = executions.findLastIndex(({ callId }) => callId === execution.callId);
    executions[at < 0 ? executions.length : at] = execution;
  }
  return { ...live, executions: executions.slice(-CODEMODE_HISTORY) };
}

function applyLiveTick(known: DashboardSnapshot, tick: LiveTick): DashboardSnapshot {
  const { version, status, waitingMs, activeTtftMs, liveObsTps, effTps, codemodeLive } = tick;
  const { session, telemetry, codemode } = known;
  return {
    ...known,
    version,
    session: { ...session, status },
    telemetry: { ...telemetry, latency: { ...telemetry.latency, waitingMs, activeTtftMs, liveObsTps, effTps } },
    codemode: codemodeLive ? mergeLive(codemode, codemodeLive) : codemode,
  };
}

function correctTiming({ turns, trajectory: { points } }: DashboardSnapshot, correction: TimingCorrection): void {
  const { entryId, turnIndex, stepIndex, ...timing } = correction;
  const turn = turns[turnIndex - (turns[0]?.turnIndex ?? 0)];
  const point = points[stepIndex - (points[0]?.stepIndex ?? 0)];
  if (turn?.entryId === entryId) Object.assign(turn, timing);
  if (point?.entryId === entryId) Object.assign(point, timing);
}

function applyPatch(known: DashboardSnapshot, patch: SnapshotPatch, onTrim?: TrimListener): DashboardSnapshot {
  const {
    type: _type,
    turnsAppend,
    pointsAppend,
    eventsAppend,
    timings = [],
    resultsFor: _results,
    codemodeLive,
    ...sections
  } = patch;
  const { turns, trajectory } = known;
  const trim: WindowTrim = {
    turns: append(turns, turnsAppend),
    points: append(trajectory.points, pointsAppend).length,
    events: append(trajectory.events, eventsAppend).length,
  };
  for (const correction of timings) correctTiming(known, correction);
  const next = { ...known, ...sections };
  if (codemodeLive) next.codemode = mergeLive(next.codemode, codemodeLive);
  if (trim.turns.length || trim.points || trim.events) onTrim?.(next, trim);
  return next;
}

/** A copy whose lists belong to the caller, cut to the window. */
function ownSnapshot(snapshot: DashboardSnapshot): DashboardSnapshot {
  const { turns, trajectory } = snapshot;
  return {
    ...snapshot,
    turns: windowed(turns),
    trajectory: { points: windowed(trajectory.points), events: windowed(trajectory.events) },
  };
}

/**
 * The snapshot after a delta. The lists of `known`, which belong to the caller, grow in place: a patch costs its own
 * size and not that of the session. `onTrim` hears what left the window, so that a selection can stay on its item.
 */
export function applyDashboardDelta(
  known: DashboardSnapshot | null,
  delta: DashboardDelta,
  onTrim?: TrimListener,
): DashboardSnapshot | null {
  if (delta.type === "snapshot") return ownSnapshot(delta.snapshot);
  if (!known) return null;
  return delta.type === "live_tick" ? applyLiveTick(known, delta) : applyPatch(known, delta, onTrim);
}
