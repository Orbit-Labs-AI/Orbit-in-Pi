import { orUndefined } from "../async.ts";
import { hasEnded } from "../records/task.ts";
import type { CompletionLedger } from "./ledger.ts";
import type { TaskSummary } from "./summary.ts";

export interface WaitOptions {
  readonly mode?: "any" | "all" | undefined;
  readonly timeoutSeconds?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface WaitResult {
  readonly mode: "any" | "all";
  readonly completed: readonly TaskSummary[];
  readonly pending: readonly string[];
  readonly timedOut: boolean;
}

interface WaitHost {
  readonly ledger: CompletionLedger;
  get(taskId: string): Promise<TaskSummary>;
  follows(taskId: string): boolean;
  onChange(listener: () => void): () => void;
  announce(task: TaskSummary): void;
}

/** A wait looks at what this process knows anyway; the pause only keeps Pi alive until the next change. */
const PAUSE_MS = 1_000;

/** Waits until any or all of the tasks have ended. Their ends go to this wait, or back to the agent when it fails. */
export async function waitForTasks(
  host: WaitHost,
  wanted: readonly string[],
  { mode = "all", timeoutSeconds, signal }: WaitOptions = {},
): Promise<WaitResult> {
  const taskIds = [...new Set(wanted)];
  if (!taskIds.length) throw new Error("taskIds must not be empty");
  const deadline = timeoutSeconds === undefined ? Infinity : Date.now() + timeoutSeconds * 1_000;
  const letGo = host.ledger.hold(taskIds);
  let returned: readonly string[] = [];
  try {
    await assertWaitable(host, taskIds);
    for (;;) {
      signal?.throwIfAborted();
      const result = await round(host, taskIds, mode, deadline);
      signal?.throwIfAborted();
      if (result) {
        const completed = result.completed.map(({ taskId }) => taskId);
        await host.ledger.settle(completed, signal);
        returned = completed;
        return result;
      }
      await change(host, Math.min(PAUSE_MS, deadline - Date.now()), signal);
    }
  } finally {
    letGo();
    void orUndefined(
      giveBack(
        host,
        taskIds.filter((taskId) => !returned.includes(taskId)),
      ),
    );
  }
}

async function assertWaitable(host: WaitHost, taskIds: readonly string[]): Promise<void> {
  for (const task of await Promise.all(taskIds.map((taskId) => host.get(taskId))))
    if (!task.ownedByCurrentInstance && !hasEnded(task.status))
      throw new Error(`Cannot wait for a running task owned by another Pi instance: ${task.taskId}`);
}

async function round(
  host: WaitHost,
  taskIds: readonly string[],
  mode: "any" | "all",
  deadline: number,
): Promise<WaitResult | undefined> {
  const running = taskIds.filter((taskId) => host.follows(taskId)).length;
  const late = Date.now() >= deadline;
  if (!late && (mode === "all" ? running > 0 : running === taskIds.length)) return undefined;
  const tasks = await Promise.all(taskIds.map((taskId) => host.get(taskId)));
  const completed = tasks.filter(({ status }) => hasEnded(status));
  const pending = tasks.filter(({ status }) => !hasEnded(status)).map(({ taskId }) => taskId);
  const satisfied = mode === "all" ? !pending.length : completed.length > 0;
  return satisfied || late ? { mode, completed, pending, timedOut: !satisfied } : undefined;
}

function change(host: WaitHost, ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      stopListening();
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, Math.max(1, ms));
    const stopListening = host.onChange(done);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** An end that the wait held and did not return is news again. */
async function giveBack(host: WaitHost, taskIds: readonly string[]): Promise<void> {
  for (const taskId of taskIds) {
    if (host.follows(taskId) || !(await orUndefined(host.ledger.isDue(taskId)))) continue;
    const task = await orUndefined(host.get(taskId));
    if (task && hasEnded(task.status) && host.ledger.isStillDue(taskId)) host.announce(task);
  }
}
