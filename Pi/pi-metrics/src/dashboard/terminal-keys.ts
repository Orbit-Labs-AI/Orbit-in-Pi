import type { DashboardPointer, DashboardView } from "../dashboard-view/view.ts";

/**
 * A report of the mouse, an escape sequence, Alt with a key, or one character. Left whole, a sequence the dashboard does
 * not know does nothing; cut to pieces, its letters would be keys.
 */
const INPUT =
  /\x1b\[<(\d+);(\d+);(\d+)([Mm])|\x1b\[[0-9:;?]*[ -/]*[@-~]|\x1bO[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[^\x1b]|\x1b|[\s\S]/gu;

const NAMES: ReadonlyMap<string, string> = new Map([
  ["\x1b[A", "up"],
  ["\x1bOA", "up"],
  ["\x1b[B", "down"],
  ["\x1bOB", "down"],
  ["\x1b[C", "right"],
  ["\x1bOC", "right"],
  ["\x1b[D", "left"],
  ["\x1bOD", "left"],
  ["\x1b[H", "home"],
  ["\x1bOH", "home"],
  ["\x1b[1~", "home"],
  ["\x1b[F", "end"],
  ["\x1bOF", "end"],
  ["\x1b[4~", "end"],
  ["\x1b[5~", "pageUp"],
  ["\x1b[6~", "pageDown"],
  ["\x1b[Z", "shift+tab"],
  ["\x1b", "escape"],
  ["\t", "tab"],
  ["\r", "enter"],
  ["\n", "enter"],
  ["\x7f", "backspace"],
  ["\b", "backspace"],
  [" ", "space"],
  ["\x03", "ctrl+c"],
  ["\x04", "ctrl+d"],
  ["\x15", "ctrl+u"],
]);
const KNOWN: ReadonlySet<string> = new Set(NAMES.values());

const POINTERS: Readonly<Record<string, DashboardPointer["kind"]>> = { 0: "click", 64: "wheelUp", 65: "wheelDown" };

/** Whether the dashboard has a use for a key with this name. */
export const isKnownKey = (name: string): boolean => KNOWN.has(name);

/** Hands what a terminal sent to the dashboard, which can be several keys at once. */
export function feed(view: DashboardView, data: string): void {
  for (const [input, button = "", column, row, end] of data.matchAll(INPUT)) {
    const kind = POINTERS[button];
    const key = NAMES.get(input) ?? (/[\x00-\x1f]/.test(input) ? undefined : input);
    if (end === "M" && kind) view.point({ kind, column: Number(column) - 1, row: Number(row) - 1 });
    else if (!end && key) view.press(key);
  }
}
