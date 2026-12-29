import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { showDashboard } from "../dashboard/dashboard.ts";
import { IDENTITY } from "../identity.ts";
import { Tray } from "../kit/tray/tray.ts";
import { paneIsOpen, type TaskPanes } from "../panes/panes.ts";
import { hasEnded, isLive, type TaskStatus } from "../records/task.ts";
import type { TaskRegistry } from "../tasks/registry.ts";
import { LOOK } from "../transcript/look.ts";

interface Entry {
  readonly taskId: string;
  readonly label: string;
  readonly since: number;
  status: Exclude<TaskStatus, "unknown">;
}

interface TrayParts {
  readonly ctx: ExtensionContext;
  readonly tasks: TaskRegistry;
  readonly closeKey: string;
  panes(): Promise<TaskPanes | undefined>;
}

/** The human sees all this Pi's live tasks, even when a new branch cannot use their tools. */
export class TaskTray {
  readonly #parts: TrayParts;
  readonly #tray: Tray;
  readonly #entries = new Map<string, Entry>();
  #ready = false;

  constructor(parts: TrayParts) {
    const { ctx, tasks } = parts;
    this.#parts = parts;
    this.#tray = new Tray(IDENTITY.packageName, ctx);
    tasks.on("following", ({ taskId, name, startedAt, createdAt }) => {
      this.#entries.set(taskId, {
        taskId,
        label: name || taskId,
        since: Date.parse(startedAt ?? createdAt),
        status: "running",
      });
      if (this.#ready) this.refresh();
    });
    tasks.on("ended", ({ taskId, status }) => {
      const entry = this.#entries.get(taskId);
      if (!entry || !hasEnded(status) || entry.status === status) return;
      if (status === "cancelled") this.#entries.delete(taskId);
      else entry.status = status;
      if (this.#ready) this.refresh();
    });
    tasks.on("removed", (ids) => this.#remove(ids));
  }

  dispose(): void {
    this.#ready = false;
    this.#tray.dispose();
  }

  sent(): void {
    this.#remove([...this.#entries.values()].filter(({ status }) => hasEnded(status)).map(({ taskId }) => taskId));
  }

  #remove(ids: readonly string[]): void {
    const before = this.#entries.size;
    for (const id of ids) this.#entries.delete(id);
    if (this.#ready && this.#entries.size !== before) this.refresh();
  }

  /** The newest first, but what runs before what ended: an agent at work can leave dozens of those in one turn. */
  #ordered(): Entry[] {
    const rank = ({ status }: Entry): number => Number(isLive(status));
    return this.#byAge().sort((a, b) => rank(b) - rank(a));
  }

  #byAge(): Entry[] {
    return [...this.#entries.values()].sort((a, b) => b.since - a.since);
  }

  refresh(): void {
    this.#ready = true;
    this.#tray.show({
      rank: 2,
      items: this.#ordered().map(({ taskId, label, status, since }) => ({
        key: taskId,
        label,
        glyph: LOOK[status].glyph,
        tone: LOOK[status].color,
        ...(isLive(status) ? { since, active: paneIsOpen(taskId) } : {}),
        open: () => this.#open(taskId),
      })),
      list: () => this.#open(),
    });
  }

  newest(): Promise<void> {
    return this.#open(this.#byAge()[0]?.taskId);
  }

  async #open(taskId?: string): Promise<void> {
    const { ctx, tasks, closeKey } = this.#parts;
    const entry = taskId && this.#entries.get(taskId);
    if (entry && isLive(entry.status)) {
      const panes = await this.#parts.panes();
      if (panes && this.#ready) {
        const task = await tasks.get(entry.taskId);
        if (this.#ready && isLive(task.status) && (await panes.toggle(task))) return;
      }
    }
    if (!this.#ready) return;
    if (entry && hasEnded(entry.status)) this.#remove([entry.taskId]);
    await showDashboard(ctx.ui, tasks, { scope: "all", taskId, closeKey });
  }
}
