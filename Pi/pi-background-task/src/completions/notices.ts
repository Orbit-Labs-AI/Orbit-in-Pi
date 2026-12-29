import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { orUndefined } from "../async.ts";
import type { TaskRegistry } from "../tasks/registry.ts";
import { outcome, type TaskSummary } from "../tasks/summary.ts";
import { announcedTasks } from "../transcript/branch.ts";
import { COMPLETION_MESSAGE, type CompletionDetails } from "../transcript/entries.ts";

const BATCH_MS = 150;
/** A compaction or a cancelled branch summary ends without an event: only Pi's idle flag tells. */
const IDLE_CHECK_MS = 1_000;

type Tasks = Pick<TaskRegistry, "on" | "off" | "get" | "unannounced" | "ledger">;
type Session = Pick<ExtensionContext, "sessionManager" | "isIdle">;

/**
 * Tells the agent which tasks ended, in one message that wakes it. A message waits here until Pi is idle, because Esc
 * discards what waits in Pi, and it counts as delivered only once the session holds it.
 */
export class CompletionNotices {
  readonly #pi: Pick<ExtensionAPI, "sendMessage">;
  readonly #tasks: Tasks;
  readonly #session: Session;
  readonly #due = new Map<string, TaskSummary>();
  readonly #sent = new Map<string, TaskSummary>();
  #timer: NodeJS.Timeout | undefined;
  #resume: NodeJS.Timeout | undefined;
  #branch = 0;
  #disposed = false;
  readonly #onEnd = (task: TaskSummary): void => {
    this.#due.set(task.taskId, task);
    this.#flushIn(BATCH_MS);
  };

  constructor(pi: Pick<ExtensionAPI, "sendMessage">, tasks: Tasks, session: Session) {
    this.#pi = pi;
    this.#tasks = tasks;
    this.#session = session;
    tasks.on("ended", this.#onEnd);
  }

  async catchUp(): Promise<void> {
    clearTimeout(this.#resume);
    const branch = ++this.#branch;
    await this.#recover(await this.#tasks.unannounced(), branch, 20);
  }

  /** After a crash the old runner may still be at its start gate or waiting for its next owner check. */
  async #recover(tasks: readonly TaskSummary[], branch: number, tries: number): Promise<void> {
    if (this.#disposed || branch !== this.#branch) return;
    const pending = tasks.filter(({ status }) => status === "unknown");
    if (pending.length && tries > 0) {
      const check = async (): Promise<void> => {
        const found = await Promise.all(pending.map(({ taskId }) => orUndefined(this.#tasks.get(taskId))));
        await this.#recover(
          found.filter((task) => task !== undefined),
          branch,
          tries - 1,
        );
      };
      this.#resume = setTimeout(() => void orUndefined(check()), IDLE_CHECK_MS).unref();
    }
    await this.#sort(tasks.filter(({ status, reason }) => status !== "unknown" && reason !== "cancelled"));
  }

  async settled(): Promise<void> {
    const sent = [...this.#sent.values()];
    this.#sent.clear();
    await this.#sort(sent);
  }

  async flush(): Promise<void> {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#mustWait()) return;
    const { ledger } = this.#tasks;
    const candidates = [...this.#due.values()];
    this.#due.clear();
    const due = await Promise.all(candidates.map(({ taskId }) => ledger.isDue(taskId).catch(() => false)));
    if (this.#mustWait()) {
      for (const task of candidates) this.#due.set(task.taskId, task);
      return;
    }
    // No pause from here to the message: a wait could return one of the tasks, or the branch could change.
    const tasks = candidates.filter(
      ({ taskId }, index) => due[index] && !this.#sent.has(taskId) && ledger.isStillDue(taskId),
    );
    for (const task of tasks) this.#sent.set(task.taskId, task);
    if (!tasks.length) return;
    try {
      this.#send(tasks);
    } catch {
      for (const task of tasks) {
        this.#sent.delete(task.taskId);
        this.#due.set(task.taskId, task);
      }
      if (!this.#disposed) this.#flushIn(IDLE_CHECK_MS).unref();
    }
  }

  dispose(): void {
    this.#disposed = true;
    clearTimeout(this.#resume);
    clearTimeout(this.#timer);
    this.#tasks.off("ended", this.#onEnd);
  }

  /** What the session holds is delivered, also when Pi ended before that was recorded; the rest is due. */
  async #sort(tasks: readonly TaskSummary[]): Promise<void> {
    if (this.#disposed) return;
    const announced = tasks.length ? announcedTasks(this.#session.sessionManager) : new Set<string>();
    const previous: TaskSummary[] = [];
    const delivered: string[] = [];
    for (const task of tasks) {
      if (announced.has(task.taskId)) delivered.push(task.taskId);
      else if (task.ownedByCurrentInstance) this.#due.set(task.taskId, task);
      else previous.push(task);
    }
    // Append to this branch now. A nextTurn message could instead follow the user to a different branch.
    if (previous.length) this.#send(previous, false);
    await this.#tasks.ledger.settle(delivered);
    if (this.#due.size) await this.flush();
  }

  #mustWait(): boolean {
    if (this.#disposed) return true;
    if (this.#session.isIdle()) return false;
    this.#flushIn(IDLE_CHECK_MS).unref();
    return true;
  }

  #flushIn(ms: number): NodeJS.Timeout {
    // The session can be gone by then, and its context throws.
    return (this.#timer ??= setTimeout(() => void orUndefined(this.flush()), ms));
  }

  #send(tasks: readonly TaskSummary[], wake = true): void {
    const lines = tasks.map((task) => `- ${task.taskId} (${task.name}): ${outcome(task)}`);
    const details = tasks.map(({ taskId, name, status, exitCode, durationMs, logPath }) => ({
      taskId,
      name,
      status,
      exitCode,
      durationMs,
      logPath,
    }));
    this.#pi.sendMessage<CompletionDetails>(
      {
        customType: COMPLETION_MESSAGE,
        content: `Background task completion:\n${lines.join("\n")}\nUse task_logs if output is needed.`,
        display: true,
        details: { tasks: details },
      },
      wake ? { triggerTurn: true, deliverAs: "followUp" } : { triggerTurn: false },
    );
  }
}
