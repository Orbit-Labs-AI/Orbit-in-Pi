import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { showPanel } from "../kit/layout/show.ts";
import { Timer } from "../system/timer.ts";
import { View } from "../transcript/view.ts";
import { ActivityRecords, type ActivitySource } from "./records.ts";
import { targetOf } from "./target.ts";
import { ActivityViews } from "./views.ts";

const LOOK_MS = 1_000;

export async function showActivity(ui: ExtensionUIContext, source: ActivitySource, about: string): Promise<void> {
  const records = new ActivityRecords(source);
  const timer = new Timer();
  try {
    await showPanel(ui, (panel) => {
      const views = new ActivityViews(panel, records, new View(true, ui.theme));
      timer.every(LOOK_MS, () => views.look());
      return views.open(targetOf(about, records.team) ?? {});
    });
  } finally {
    timer.stop();
  }
}
