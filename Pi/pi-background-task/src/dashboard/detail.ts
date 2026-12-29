import { fields } from "../kit/layout/columns.ts";
import type { Line } from "../kit/layout/line.ts";
import type { Look } from "../kit/layout/look.ts";
import { Reader } from "../kit/layout/reader.ts";
import type { Action, View } from "../kit/layout/view.ts";
import { errorMessage, formatDuration } from "../kit/text.ts";
import { MIN_BYTES, readLogChunk, type LogChunk } from "../output/log.ts";
import { elapsed, outcome, type TaskSummary } from "../tasks/summary.ts";
import { LOOK } from "../transcript/look.ts";

const PAGE = 32 * 1024;

/** One task, with a fixed command above a reader of the log, or a reader of its full details. */
export class TaskDetail implements View {
  #task: TaskSummary;
  readonly #output: View;
  readonly #redraw: () => void;
  readonly #back: () => void;
  #info: Reader | undefined;
  #chunk: LogChunk | undefined;
  #text = "Reading output…";
  #paused = false;
  #look = 0;
  #disposed = false;

  constructor(task: TaskSummary, output: View, redraw: () => void, back: () => void) {
    this.#task = task;
    this.#output = output;
    this.#redraw = redraw;
    this.#back = back;
    void this.refresh(task);
  }

  get text(): string {
    return this.#text;
  }

  get title(): string {
    const { status, name } = this.#task;
    return `${LOOK[status].glyph} ${name}`;
  }

  get place(): string {
    return this.#info ? this.#info.place : formatDuration(elapsed(this.#task));
  }

  get actions(): readonly Action[] {
    // On a small screen the pages stay longest: a finger has nothing else to scroll with.
    const actions: Action[] = [
      { key: "i", label: this.#info ? "output" : "info", rank: 3, run: () => this.#toggleInfo() },
      { key: "enter", label: "list", rank: 4, run: this.#back },
    ];
    if (!this.#info) {
      const chunk = this.#chunk;
      if (chunk?.offset)
        actions.push({
          key: "[",
          label: "older",
          rank: 2,
          run: () => void this.#older(chunk),
        });
      if (chunk && !chunk.endOfLog)
        actions.push({
          key: "]",
          label: "newer",
          rank: 2,
          run: () => void this.#page("home", chunk.nextOffset),
        });
      if (this.#paused) actions.push({ key: "G", label: "latest", rank: 2, run: () => void this.#page("end", -PAGE) });
    }
    for (const action of (this.#info ?? this.#output).actions)
      actions.push({ ...action, rank: 1, run: () => void this.press(action.key) });
    return actions;
  }

  press(key: string): boolean {
    if (key === "left") {
      if (this.#info) this.#toggleInfo();
      else this.#back();
      return true;
    }
    if (this.#info) return this.#info.press(key);
    if (key === "end" || key === "G") {
      void this.#page("end", -PAGE);
      return true;
    }
    if ((key === "home" || key === "g") && this.#chunk?.offset) {
      void this.#page("home", 0);
      return true;
    }
    if (["up", "k", "pageUp", "b", "home", "g"].includes(key)) this.#pause();
    return this.#output.press(key);
  }

  scroll(rows: number): void {
    if (this.#info) return this.#info.scroll(rows);
    if (rows < 0) this.#pause();
    this.#output.scroll(rows);
  }

  draw(width: number, rows: number, look: Look): readonly Line[] {
    return (this.#info ?? this.#output).draw(width, rows, look);
  }

  async refresh(task: TaskSummary): Promise<void> {
    this.#task = task;
    if (this.#paused || this.#info) return;
    await this.#read(-PAGE);
  }

  dispose(): void {
    this.#disposed = true;
    this.#output.dispose?.();
    this.#info?.dispose();
  }

  #pause(): void {
    if (!this.#chunk) return;
    this.#paused = true;
    this.#look++;
  }

  /** Its end is what stands before the lines the user has read. */
  #older({ offset }: LogChunk): Promise<void> {
    const limit = Math.max(MIN_BYTES, Math.min(PAGE, offset));
    return this.#page("end", Math.max(0, offset - limit), limit);
  }

  async #page(move: "home" | "end", offset: number, limit = PAGE): Promise<void> {
    this.#paused = offset >= 0;
    await this.#read(offset, limit, move);
  }

  async #read(offset: number, limit = PAGE, move?: "home" | "end"): Promise<void> {
    const look = ++this.#look;
    const { taskId, logPath } = this.#task;
    try {
      const chunk = await readLogChunk(taskId, logPath, { offset, limit, cut: move === "home" ? "end" : "start" });
      if (this.#disposed || look !== this.#look) return;
      this.#chunk = chunk;
      if (move) this.#output.press(move);
      this.#text = chunk.text.replace(/\n$/, "") || "No output yet.";
    } catch (error) {
      if (this.#disposed || look !== this.#look) return;
      this.#text = `Cannot read output: ${errorMessage(error)}`;
    }
    this.#redraw();
  }

  #toggleInfo(): void {
    if (this.#info) {
      this.#info.dispose();
      this.#info = undefined;
      void this.refresh(this.#task);
    } else {
      this.#info = new Reader(() => ({
        title: "Task details",
        body: [
          (width, look) => {
            const task = this.#task;
            return fields(
              [
                ["Name", task.name],
                ["Status", outcome(task)],
                ["Time", formatDuration(elapsed(task))],
                ["ID", task.taskId],
                ["Command", task.command],
                ["Folder", task.cwd],
                ["Log", task.logPath],
                ["Owner", task.ownedByCurrentInstance ? "This Pi" : "Project history"],
                ...(task.attachCommand ? [["Attach", task.attachCommand] as const] : []),
                ...(task.reason ? [["Reason", task.reason] as const] : []),
              ],
              width,
              look,
            );
          },
        ],
      }));
    }
    this.#redraw();
  }
}
