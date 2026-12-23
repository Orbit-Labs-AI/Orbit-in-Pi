import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, type Component } from "@earendil-works/pi-tui";
import { orUndefined } from "../async.ts";
import { readLogTail } from "../output/log.ts";
import type { TaskRegistry } from "../tasks/registry.ts";
import type { TaskSummary } from "../tasks/summary.ts";
import type { Paint } from "../transcript/look.ts";
import { drawPanel } from "./draw.ts";

const TICK_MS = 1_000;
const TAIL_BYTES = 4_096;
const TAIL_LINES = 8;

type Tasks = Pick<TaskRegistry, "on" | "off" | "list">;
type Scope = "session" | "all";

interface PanelOptions {
  readonly tasks: Tasks;
  readonly scope: Scope;
  readonly paint: Paint;
  redraw(): void;
  close(): void;
}

/** The live panel of /bg: the list follows the tasks, the clock and the open output tick once a second. */
export class TaskDashboard implements Component {
  readonly #options: PanelOptions;
  readonly #refresh = (): void => void this.refresh();
  #tasks: readonly TaskSummary[] = [];
  #selected = 0;
  #expanded = false;
  #output = "";
  #drawn: { readonly width: number; readonly lines: string[] } | undefined;
  #timer: NodeJS.Timeout | undefined;
  #reading: Promise<void> | undefined;
  #readAgain = false;
  /** The newest look at an output counts, not the one that answers last. */
  #look = 0;

  constructor(options: PanelOptions) {
    this.#options = options;
  }

  async open(): Promise<void> {
    this.#options.tasks.on("changed", this.#refresh);
    this.#timer = setInterval(() => void this.#showOutput(), TICK_MS).unref();
    await this.refresh();
  }

  dispose(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    this.#options.tasks.off("changed", this.#refresh);
  }

  handleInput(data: string): void {
    if (matchesKey(data, Key.escape) || matchesKey(data, "q") || matchesKey(data, "ctrl+c")) {
      this.dispose();
      this.#options.close();
    } else if (matchesKey(data, Key.up)) this.#select(this.#selected - 1);
    else if (matchesKey(data, Key.down)) this.#select(this.#selected + 1);
    else if (matchesKey(data, "r")) void this.refresh();
    else if (matchesKey(data, Key.enter)) {
      this.#expanded = !this.#expanded;
      void this.#showOutput();
    }
  }

  render(width: number): string[] {
    if (this.#drawn?.width !== width) {
      const state = {
        scope: this.#options.scope,
        tasks: this.#tasks,
        selected: this.#selected,
        output: this.#expanded ? this.#output : undefined,
      };
      this.#drawn = { width, lines: drawPanel(state, this.#options.paint, Math.max(1, width)) };
    }
    return this.#drawn.lines;
  }

  invalidate(): void {
    this.#drawn = undefined;
  }

  async refresh(): Promise<void> {
    if (this.#reading) {
      this.#readAgain = true;
      return this.#reading;
    }
    this.#reading = this.#read().finally(() => (this.#reading = undefined));
    await this.#reading;
    if (!this.#readAgain) return;
    this.#readAgain = false;
    await this.refresh();
  }

  async #read(): Promise<void> {
    const refreshed = await orUndefined(this.#options.tasks.list(this.#options.scope));
    const selected = this.#tasks[this.#selected]?.taskId;
    this.#tasks = refreshed ?? this.#tasks;
    this.#selected = Math.max(
      0,
      this.#tasks.findIndex(({ taskId }) => taskId === selected),
    );
    await this.#showOutput();
  }

  #select(index: number): void {
    this.#selected = Math.max(0, Math.min(this.#tasks.length - 1, index));
    void this.#showOutput();
  }

  async #showOutput(): Promise<void> {
    const look = ++this.#look;
    const task = this.#tasks[this.#selected];
    const tail = this.#expanded && task ? await readLogTail(task.logPath, TAIL_BYTES) : "";
    if (look !== this.#look || !this.#timer) return;
    this.#output = tail.trimEnd().split("\n").slice(-TAIL_LINES).join("\n");
    this.invalidate();
    this.#options.redraw();
  }
}

export async function showDashboard(ui: Pick<ExtensionUIContext, "custom">, tasks: Tasks, scope: Scope): Promise<void> {
  let panel: TaskDashboard | undefined;
  try {
    await ui.custom<void>(async (screen, paint, _keys, done) => {
      panel = new TaskDashboard({
        tasks,
        scope,
        paint,
        redraw: () => screen.requestRender(),
        close: () => done(undefined),
      });
      await panel.open();
      return panel;
    });
  } finally {
    panel?.dispose();
  }
}
