import { cellWidth } from "../../src/layout/cells.ts";
import { Panel } from "../../src/layout/panel.ts";

/** The sizes of split panes, phones in both directions, and large screens. */
export const WIDTHS = [32, 40, 48, 60, 80, 100, 120, 160, 240];
export const HEIGHTS = [10, 15, 24, 45, 80];
export const SIZES = WIDTHS.flatMap((columns) => HEIGHTS.map((rows) => [columns, rows]));

/** Colors as marks, so that a test can see them. */
export const plainLook = { fg: (_color, text) => text, bg: (_color, text) => text, bold: (text) => text };

export const NAME = "报告📊 工程师👩‍💻 Café é 研究记录 Alpha-beta-0123456789";

/** A panel without Pi: `open` makes its first view. */
export function panelOf(open, look = plainLook) {
  const record = { closed: [], redraws: 0 };
  const panel = new Panel({ look, close: (result) => record.closed.push(result), redraw: () => record.redraws++ });
  const view = open(panel);
  panel.open(view);
  const rows = (columns, height) => panel.draw(columns, height).map((row) => row.trimEnd());
  const press = (...keys) => {
    for (const key of keys) panel.press(key, key.length === 1 ? key : "");
  };
  /** Clicks the first place that shows a text, as it stands at this size. */
  const clickOn = (text, columns, height) => {
    const shown = panel.draw(columns, height);
    const row = shown.findIndex((line) => line.includes(text));
    if (row < 0) throw new Error(`${text} is not on the screen:\n${shown.join("\n")}`);
    panel.at(cellWidth(shown[row].slice(0, shown[row].indexOf(text))), row)?.();
  };
  return { panel, view, record, rows, press, clickOn };
}
