import { stripVTControlCharacters as plain } from "node:util";
import { Colors } from "../../src/dashboard-view/colors.ts";
import { DashboardView, type DashboardHost } from "../../src/dashboard-view/view.ts";
import { cellWidth } from "../../src/kit/layout/cells.ts";
import { Panel } from "../../src/kit/layout/panel.ts";
import type { Appearance, DashboardSnapshot } from "../../src/protocol/snapshot.ts";

type Size = [columns?: number, rows?: number];

/** The dashboard on a panel, as its pane and Pi show it, without a terminal. */
export function dashboardScreen(
  host: DashboardHost & { close(): void },
  { theme, truecolor }: { theme: Appearance; truecolor: boolean },
  snapshot: DashboardSnapshot | null,
) {
  const colors = new Colors(theme, truecolor);
  const panel = new Panel({ look: colors, quit: "q", close: () => host.close(), redraw: () => undefined });
  const view = new DashboardView(panel, host, colors);
  panel.open(view);
  if (snapshot) view.receive({ type: "snapshot", snapshot });
  let size: [number, number] = [110, 32];
  const lines = (...[columns, rows]: Size): string[] => {
    size = [columns ?? size[0], rows ?? size[1]];
    return panel.draw(...size);
  };
  const screen = (...at: Size): string => plain(lines(...at).join("\n"));
  const click = (column: number, row: number): void => panel.at(column, row)?.();
  return {
    view,
    panel,
    colors,
    lines,
    screen,
    click,
    /** The rows of the selected item. */
    selected: (...at: Size): string =>
      screen(...at)
        .split("\n")
        .find((row) => row.startsWith("›")) ?? "",
    keys(...keys: string[]): void {
      for (const key of keys) panel.press(key, key === "space" ? " " : [...key].length === 1 ? key : "");
    },
    /** Clicks the first place that shows a text at the size drawn last. */
    clickOn(text: string): void {
      const rows = screen(...size).split("\n");
      const row = rows.findIndex((line) => line.includes(text));
      if (row < 0) throw new Error(`${text} is not on the screen:\n${rows.join("\n")}`);
      const line = rows[row] ?? "";
      click(cellWidth(line.slice(0, line.indexOf(text))), row);
    },
  };
}
