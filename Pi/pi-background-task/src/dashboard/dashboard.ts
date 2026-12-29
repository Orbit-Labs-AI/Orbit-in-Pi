import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { shorten } from "../kit/layout/cells.ts";
import { Line } from "../kit/layout/line.ts";
import { List } from "../kit/layout/list.ts";
import type { Look } from "../kit/layout/look.ts";
import type { Panel } from "../kit/layout/panel.ts";
import { showPanel } from "../kit/layout/show.ts";
import type { Action, View } from "../kit/layout/view.ts";
import { errorMessage, formatDuration, plainLine, plural } from "../kit/text.ts";
import { isLive } from "../records/task.ts";
import type { TaskRegistry } from "../tasks/registry.ts";
import { elapsed, type TaskSummary } from "../tasks/summary.ts";
import { glyph, LOOK, type Paint } from "../transcript/look.ts";
import { TaskDetail } from "./detail.ts";

type Tasks = Pick<TaskRegistry, "on" | "off" | "list" | "get">;
type Scope = "session" | "all";
type Ui = Pick<ExtensionUIContext, "custom" | "theme">;
const open = new WeakMap<Tasks, TaskDashboard>();

interface Wanted {
  readonly scope: Scope;
  /** Opens its output instead of the list. */
  readonly taskId?: string | undefined;
  /** The shortcut that shows tasks: it closes the panel too. */
  readonly closeKey: string;
}

/** A single panel per registry: a click below it switches the task in it, and one on the same task closes it. */
export async function showDashboard(ui: Ui, tasks: Tasks, { scope, taskId, closeKey }: Wanted): Promise<void> {
  const current = open.get(tasks);
  if (current) return current.toggle(scope, taskId);
  let dashboard: TaskDashboard | undefined;
  try {
    await showPanel(
      ui,
      (panel) => {
        dashboard = new TaskDashboard(panel, ui.theme, tasks);
        open.set(tasks, dashboard);
        void dashboard.show(scope, taskId);
        return dashboard;
      },
      { closeKey },
    );
  } finally {
    dashboard?.dispose();
    if (open.get(tasks) === dashboard) open.delete(tasks);
  }
}

class TaskDashboard implements View {
  readonly #panel: Panel;
  readonly #tasks: Tasks;
  readonly #list: List<TaskSummary>;
  readonly #changed = (): void => void this.#refresh();
  readonly #redraw = (): void => this.#panel.redraw();
  #items: readonly TaskSummary[] = [];
  #scope: Scope = "session";
  #wanted: string | undefined;
  #detail: TaskDetail | undefined;
  #message = "Reading tasks…";
  #timer: NodeJS.Timeout | undefined;
  #reading: Promise<void> | undefined;
  #again = false;
  #disposed = false;

  constructor(panel: Panel, paint: Paint, tasks: Tasks) {
    this.#panel = panel;
    this.#tasks = tasks;
    this.#list = new List<TaskSummary>(
      {
        open: (reader) => this.#inspect(reader),
        back: () => this.#back(),
        redraw: this.#redraw,
      },
      {
        title: "Background Tasks",
        items: () => this.#items,
        id: (task) => task.taskId,
        empty: "No background tasks yet.",
        columns: [
          { head: "", cell: (task) => LOOK[task.status].glyph, paint: (_, task) => glyph(paint, task.status) },
          { head: "Task", min: 12, cell: (task) => task.name || task.taskId },
          { head: "Time", align: "right", cell: (task) => formatDuration(elapsed(task)) },
        ],
        detail: (task) => ({
          title: "Output",
          head: [(width, look) => [look.fg("muted", `$ ${shorten(plainLine(task.command).trim(), width - 2)}`)]],
          body: this.#detail?.text ?? "",
          live: true,
        }),
      },
    );
    tasks.on("changed", this.#changed);
  }

  get title(): string {
    return this.#view.title;
  }

  get place(): string {
    return this.#view.place;
  }

  get actions(): readonly Action[] {
    return [...this.#view.actions, { key: "r", label: "refresh", rank: 5, run: this.#changed }];
  }

  get #view(): View {
    return this.#detail ?? this.#list;
  }

  async toggle(scope: Scope, taskId?: string): Promise<void> {
    const isShown = this.#detail ? this.#list.reading === taskId : !taskId && scope === this.#scope;
    if (isShown) this.#panel.close();
    else await this.show(scope, taskId);
  }

  show(scope: Scope, taskId?: string): Promise<void> {
    while (this.#panel.view && this.#panel.view !== this) this.#panel.back();
    this.#detail?.dispose();
    this.#detail = undefined;
    this.#scope = scope;
    this.#wanted = taskId;
    return this.#refresh();
  }

  press(key: string, text: string): boolean {
    if (key === "ctrl+c") {
      this.#panel.close();
      return true;
    }
    return this.#view.press(key, text);
  }

  scroll(rows: number): void {
    this.#view.scroll(rows);
  }

  draw(width: number, rows: number, look: Look): readonly Line[] {
    if (this.#detail) return this.#detail.draw(width, rows, look);
    const scope = this.#scope === "all" ? "all project history" : "current session branch";
    const count = `${plural(this.#items.length, "task")}  ${scope}`;
    const label = this.#message || (count.length + 2 <= width ? count : scope);
    const caption = new Line(`  ${look.fg(this.#message ? "warning" : "muted", label)}`);
    return [caption, ...this.#list.draw(width, Math.max(1, rows - 1), look)].slice(-rows);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    clearInterval(this.#timer);
    this.#detail?.dispose();
    this.#tasks.off("changed", this.#changed);
  }

  #inspect(reader: View): void {
    const task = this.#list.selected;
    if (!task) return;
    this.#detail?.dispose();
    this.#detail = new TaskDetail(task, reader, this.#redraw, () => this.#back());
    this.#redraw();
  }

  #back(): void {
    this.#detail?.dispose();
    this.#detail = undefined;
    if (this.#wanted) {
      this.#wanted = undefined;
      this.#changed();
    }
    this.#redraw();
  }

  #refresh(): Promise<void> {
    if (this.#reading) {
      this.#again = true;
      return this.#reading;
    }
    this.#reading = this.#read().finally(() => {
      this.#reading = undefined;
      if (this.#again && !this.#disposed) return this.#refresh();
    });
    return this.#reading;
  }

  async #read(): Promise<void> {
    this.#again = false;
    try {
      const items = this.#wanted ? [await this.#tasks.get(this.#wanted)] : await this.#tasks.list(this.#scope);
      if (this.#again || this.#disposed) return;
      this.#items = items;
      this.#message = "";
    } catch (error) {
      if (this.#disposed) return;
      if (this.#wanted) {
        this.#wanted = undefined;
        this.#items = [];
        this.#back();
      }
      this.#message = plainLine(errorMessage(error));
      this.#redraw();
      return;
    }
    if (this.#wanted && !this.#detail) this.#list.open(this.#wanted);
    else if (this.#detail) {
      const task = this.#list.selected;
      if (!task || task.taskId !== this.#list.reading) this.#back();
      else await this.#detail.refresh(task);
    }
    if (this.#disposed) return;
    clearInterval(this.#timer);
    if (this.#items.some(({ status }) => isLive(status)))
      this.#timer = setInterval(() => {
        const task = this.#list.selected;
        if (task && isLive(task.status)) void this.#detail?.refresh(task);
        this.#redraw();
      }, 1_000).unref();
    this.#redraw();
  }
}
