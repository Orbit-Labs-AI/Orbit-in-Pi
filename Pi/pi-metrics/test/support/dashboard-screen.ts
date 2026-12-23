import { stripVTControlCharacters as plain } from "node:util";
import {
  DashboardView,
  type DashboardHost,
  type DashboardPointer,
  type DashboardLook,
} from "../../src/dashboard-view/view.ts";
import type { DashboardSnapshot } from "../../src/protocol/snapshot.ts";

export function dashboardScreen(host: DashboardHost, look: DashboardLook, snapshot: DashboardSnapshot | null) {
  const view = new DashboardView(host, look);
  if (snapshot) view.receive({ type: "snapshot", snapshot });
  const lines = (width = 110, height = 32) => view.render(width, height);
  const screen = (...size: [number?, number?]) => plain(lines(...size).join("\n"));
  /** The row with the sign of the selection. */
  const selected = (...size: [number?, number?]) =>
    screen(...size)
      .split("\n")
      .find((row) => row.startsWith(" › ")) ?? "";
  return {
    view,
    lines,
    screen,
    selected,
    keys(...keys: string[]) {
      for (const key of keys) view.press(key);
    },
    point(column: number, row: number, kind: DashboardPointer["kind"] = "click") {
      view.point({ column, row, kind });
    },
  };
}
