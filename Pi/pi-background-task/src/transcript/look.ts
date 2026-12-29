import type { Theme } from "@earendil-works/pi-coding-agent";
import { plural } from "../kit/text.ts";
import type { TaskStatus } from "../records/task.ts";

export type Paint = Pick<Theme, "fg" | "bold">;
type Color = Parameters<Theme["fg"]>[0];

export const LOOK = {
  starting: { glyph: "●", color: "accent" },
  running: { glyph: "●", color: "accent" },
  completed: { glyph: "✓", color: "success" },
  failed: { glyph: "×", color: "error" },
  cancelled: { glyph: "■", color: "muted" },
  timed_out: { glyph: "×", color: "error" },
  interrupted: { glyph: "×", color: "error" },
  unknown: { glyph: "?", color: "dim" },
} as const satisfies Readonly<Record<TaskStatus, { readonly glyph: string; readonly color: Color }>>;

export function glyph(theme: Paint, status: TaskStatus): string {
  return theme.fg(LOOK[status].color, LOOK[status].glyph);
}

export function word(theme: Paint, status: TaskStatus): string {
  return theme.fg(LOOK[status].color, status);
}

export function badge(theme: Paint, status: TaskStatus): string {
  return theme.fg(LOOK[status].color, `${LOOK[status].glyph} ${status}`);
}

export function statusLine(running: number): string | undefined {
  return running ? plural(running, "bg task") : undefined;
}
