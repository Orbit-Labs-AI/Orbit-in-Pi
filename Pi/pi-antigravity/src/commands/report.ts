import { wrapText } from "../kit/layout/cells.ts";
import { fields } from "../kit/layout/columns.ts";
import type { Look } from "../kit/layout/look.ts";
import type { Reading } from "../kit/layout/reader.ts";
import { lazy } from "../kit/lazy.ts";
import type { CommandCall } from "./call.ts";

const panelModule = lazy(() => import("../kit/layout/show.ts"), "tui");
const readerModule = lazy(() => import("../kit/layout/reader.ts"), "tui");

/** Text, or rows drawn to a width, such as a table. */
export type Part = Exclude<Reading["body"], string>[number];
export type Row = readonly [name: string, value: string];

export const heading = (text: string, width: number, look: Look): string[] =>
  wrapText(text, width).map((row) => look.bold(row));

export const warning = (text: string, width: number, look: Look): string[] =>
  wrapText(text, width).map((row) => look.fg("warning", row));

/** Names and values under a heading. */
export const section =
  (title: string, rows: readonly Row[]): Part =>
  (width, look) => [...heading(title, width, look), ...fields(rows, width, look)];

const PLAIN: Look = { fg: (_color, text) => text, bg: (_color, text) => text, bold: (text) => text };
const PLAIN_WIDTH = 100;

/** Shows parts a row apart, of any length: in Pi's terminal as a panel that fits every width, elsewhere as plain text. */
export async function report(call: CommandCall, title: string, parts: readonly Part[]): Promise<void> {
  const body = parts.flatMap((part, index) => (index ? ["", part] : [part]));
  if (call.ctx.mode === "tui") {
    const [{ showPanel }, { Reader }] = await Promise.all([panelModule(), readerModule()]);
    await showPanel(call.ctx.ui, () => new Reader(() => ({ title, body })));
    return;
  }
  const rows = body.flatMap((part) => (typeof part === "string" ? [part] : part(PLAIN_WIDTH, PLAIN)));
  call.say([`${title}:`, ...rows].join("\n"));
}
