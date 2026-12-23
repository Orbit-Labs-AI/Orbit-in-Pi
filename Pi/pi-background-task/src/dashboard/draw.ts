import { highlightCode } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { formatDuration, plainLine, plainText, plural } from "../kit/text.ts";
import { elapsed, type TaskSummary } from "../tasks/summary.ts";
import { glyph, type Paint } from "../transcript/look.ts";

interface PanelState {
  readonly scope: "session" | "all";
  readonly tasks: readonly TaskSummary[];
  readonly selected: number;
  /** The end of the selected task's output; undefined while its details are closed. */
  readonly output: string | undefined;
}

const VISIBLE_TASKS = 12;
const KEYS = "↑↓ select  Enter details  r refresh  q close";

export function drawPanel({ scope, tasks, selected, output }: PanelState, paint: Paint, width: number): string[] {
  const dim = (text: string): string => paint.fg("dim", text);
  const first = Math.max(0, Math.min(selected - Math.floor(VISIBLE_TASKS / 2), tasks.length - VISIBLE_TASKS));
  const rows = tasks
    .slice(first, first + VISIBLE_TASKS)
    .map((task, index) => row(task, first + index === selected, paint, width));
  const task = tasks[selected];
  const lines = [
    "",
    heading(paint, width),
    `  ${paint.fg("muted", plural(tasks.length, "task"))}  ${dim(scope === "all" ? "all project history" : "current session branch")}`,
    "",
    ...(tasks.length ? rows : [`  ${dim("No background tasks yet.")}`]),
    ...(rows.length < tasks.length ? [`  ${dim(`(${selected + 1}/${tasks.length})`)}`] : []),
    ...(task && output !== undefined ? details(task, output, paint, width) : []),
    "",
    `  ${dim(KEYS)}  ${paint.fg("success", "● live")}`,
    "",
  ];
  return lines.map((line) => truncateToWidth(line, width));
}

function heading(paint: Paint, width: number): string {
  const line = (length: number): string => paint.fg("borderMuted", "─".repeat(Math.max(0, length)));
  return `${line(2)}${paint.fg("accent", paint.bold(" Background Tasks "))}${line(width - 22)}`;
}

function row(task: TaskSummary, selected: boolean, paint: Paint, width: number): string {
  const cells = [
    selected ? paint.fg("accent", ">") : " ",
    glyph(paint, task.status),
    paint.fg("text", truncateToWidth(task.name, Math.max(8, width - 48), "…", true)),
    paint.fg("dim", formatDuration(elapsed(task)).padStart(8)),
    paint.fg("muted", task.taskId.slice(0, 11)),
    ...(task.ownedByCurrentInstance ? [] : [paint.fg("dim", "history")]),
  ];
  return ` ${cells.join(" ")}`;
}

function details(task: TaskSummary, output: string, paint: Paint, width: number): string[] {
  return [
    "",
    ...codeBlock("Command", task.command, "bash", paint, width),
    ...field("Cwd", task.cwd, paint, width),
    ...(task.attachCommand ? field("Attach", task.attachCommand, paint, width) : []),
    ...field("Log", task.logPath, paint, width),
    ...(output ? codeBlock("Latest output", output, "text", paint, width) : []),
  ];
}

function field(label: string, value: string, paint: Paint, width: number): string[] {
  const title = `  ${paint.fg("toolTitle", paint.bold(label))}`;
  const lines = wrapTextWithAnsi(paint.fg("mdCode", plainLine(value)), Math.max(1, width - 4));
  return [title, ...lines.map((line) => `    ${line}`)];
}

function highlighted(code: string, language: string, paint: Paint): string[] {
  try {
    return highlightCode(code, language);
  } catch {
    return code.split("\n").map((line) => paint.fg("mdCodeBlock", line));
  }
}

/** Code in a frame, or bare where the terminal is too narrow for one. */
function codeBlock(label: string, text: string, language: string, paint: Paint, width: number): string[] {
  const code = plainText(text).replaceAll("\t", "   ");
  const frame = width - 2;
  const title = paint.fg("toolTitle", paint.bold(label));
  if (frame < label.length + 6) return [title, ...code.split("\n").map((line) => paint.fg("mdCodeBlock", line))];
  const border = (part: string): string => paint.fg("mdCodeBlockBorder", part);
  const inner = frame - 4;
  const lines = highlighted(code, language, paint).flatMap((line) => wrapTextWithAnsi(line, inner));
  return [
    `  ${border("╭─ ")}${title}${border(` ${"─".repeat(frame - label.length - 5)}╮`)}`,
    ...lines.map((line) => {
      const text = truncateToWidth(line, inner, "");
      const fill = paint.fg("mdCodeBlock", " ".repeat(Math.max(0, inner - visibleWidth(text))));
      return `  ${border("│")} ${text}${fill} ${border("│")}`;
    }),
    `  ${border(`╰${"─".repeat(frame - 2)}╯`)}`,
  ];
}
