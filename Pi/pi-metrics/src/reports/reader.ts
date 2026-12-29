import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { group } from "../dashboard-view/figures.ts";
import type { Look } from "../kit/layout/look.ts";
import { Reader } from "../kit/layout/reader.ts";
import { showPanel } from "../kit/layout/show.ts";

export type Figure = { readonly name: string; readonly value: string };
export type Report = readonly (string | { readonly title: string; readonly facts: readonly Figure[] })[];

/** The same right edges as Overview. A number wider than the grid gets a line of its own. */
export async function readReport(ui: ExtensionUIContext, report: Report): Promise<void> {
  const body = report.map((section) => {
    if (typeof section === "string") return section;
    return (width: number, look: Look) => group(section.title, section.facts, width, look);
  });
  await showPanel(ui, () => new Reader(() => ({ title: "Pi Metrics · details", body })));
}
