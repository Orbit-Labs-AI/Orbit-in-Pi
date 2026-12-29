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

const BUTTON = "0";
const WHEEL: Readonly<Record<string, number>> = { 64: -1, 65: 1 };

/** What takes the input of a terminal; cells are counted from the top left. */
export interface InputTarget {
  /** `text` is what the key types. */
  press(key: string, text: string): void;
  click(column: number, row: number): void;
  scroll(rows: number): void;
}

/** Hands on what a terminal sent, which can be several keys at once. */
export function feed(target: InputTarget, data: string): void {
  for (const [input, button = "", column, row, end] of data.matchAll(INPUT)) {
    const isTyped = !/[\x00-\x1f\x7f]/.test(input);
    const key = NAMES.get(input) ?? (isTyped ? input : undefined);
    const turned = WHEEL[button];
    if (end === "M" && button === BUTTON) target.click(Number(column) - 1, Number(row) - 1);
    else if (end === "M" && turned) target.scroll(turned);
    else if (!end && key) target.press(key, isTyped ? input : "");
  }
}
