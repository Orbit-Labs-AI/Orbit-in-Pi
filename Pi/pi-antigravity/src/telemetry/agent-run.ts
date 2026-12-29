import type { MemberRun } from "../swarm/status.ts";
import type { AgentStep } from "./agent-steps.ts";

/** What Pi allows by itself is allowed within milliseconds. */
const ASKS_AFTER_MS = 1_500;
/** AGY tries again some seconds after a failure; one that stays the last step has ended the run. */
const FAILED_AFTER_MS = 30_000;
/** An answer can take minutes, and nothing is written meanwhile; the longest seen took seven. */
const ANSWER_MS = 10 * 60_000;

const isOpen = ({ state }: AgentStep): boolean => state === "running" || state === "asking";

/** As AGY tells it: a run ends with an answer that calls no tool, or once the wait for the board was granted. */
function hasEnded(steps: readonly AgentStep[]): boolean {
  const last = steps.at(-1);
  if (last?.state === "cancelled") return true;
  const asked = steps.findLastIndex(({ kind }) => kind !== "tool");
  const [answer, results] = [steps[asked], steps.slice(asked + 1)];
  if (answer?.kind !== "answer" || answer.state !== "done") return false;
  if (!answer.calls.length) return !results.length;
  const wait = answer.calls.find(({ name }) => name === "swarm_wait");
  const isGranted = results.some(({ callId, state }) => callId === wait?.id && state === "done");
  return isGranted && results.length >= answer.calls.length;
}

export function runOf(steps: readonly AgentStep[], now = Date.now()): MemberRun | undefined {
  const last = steps.at(-1);
  if (!last) return undefined;
  const tools = steps.filter((step) => step.kind === "tool" && isOpen(step));
  const asks = tools.find(({ state, since }) => state === "asking" && now - since >= ASKS_AFTER_MS);
  const works = tools.findLast(({ name, isDaemon }) => name !== "schedule" && !isDaemon);
  const answer = steps.findLast(({ kind }) => kind !== "tool");
  const run = {
    doing: asks ?? works ?? last,
    wakesItself: tools.some(({ name }) => name === "schedule"),
    aliveUntil: 0,
  };
  if (asks) return { ...run, state: "asking" };
  if (works) return { ...run, state: "working", aliveUntil: Number.POSITIVE_INFINITY };
  if (answer && isOpen(answer)) return { ...run, state: "working", aliveUntil: answer.at + ANSWER_MS };
  const failed = last.state === "failed" || last.kind === "error";
  if (failed && now - last.since >= FAILED_AFTER_MS) return { ...run, state: "failed" };
  return { ...run, state: hasEnded(steps) ? "waiting" : "working" };
}
