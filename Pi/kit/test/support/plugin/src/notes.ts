import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { List } from "./kit/layout/list.ts";
import { showPanel } from "./kit/layout/show.ts";

const NOTES = Array.from({ length: 20 }, (_, i) => ({
  id: `note ${i}`,
  text: `${"text ".repeat(99)}end of ${i}.`,
}));

export const pickNote = (ui: ExtensionUIContext): Promise<string | undefined> =>
  showPanel<string>(
    ui,
    (panel) =>
      new List(panel, {
        title: "Notes",
        items: () => NOTES,
        id: ({ id }) => id,
        columns: [{ head: "Note", min: 8, cell: ({ id }) => id }],
        empty: "",
        detail: ({ id, text }) => ({ title: id, body: text }),
        actions: (note) => [{ key: "p", label: "pick", run: () => panel.close(note?.id) }],
      }),
  );
