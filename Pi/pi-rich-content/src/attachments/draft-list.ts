import type { SessionScope } from "../host/scope.ts";
import { List } from "../kit/layout/list.ts";
import { showPanel } from "../kit/layout/show.ts";
import { chipText } from "../messages/chips.ts";
import { isReply, type Attachment } from "./attachment.ts";
import type { ChipGroup } from "./chip-links.ts";
import { aboutReply, describeDraft } from "./describe.ts";

interface Draft {
  readonly items: readonly Attachment[];
  readonly group: ChipGroup;
}

/** All attachments of the draft with their names in full, for when there are more than the bar has room for. */
export async function openDraftList(scope: SessionScope, draft: () => Draft): Promise<void> {
  const { theme } = scope.ctx.ui;
  const chosen = await showPanel<Attachment>(
    scope.ctx.ui,
    (panel) =>
      new List<Attachment>(panel, {
        title: "Attached to this prompt",
        items: () => draft().items,
        id: chipText,
        columns: [
          { head: "", cell: chipText, paint: (text) => theme.fg("accent", text) },
          { head: "", min: 14, cell: describeDraft },
          { head: "", min: 14, rank: 1, cell: (item) => (isReply(item) && item.comment ? aboutReply(item) : "") },
        ],
        empty: "Nothing is attached any more.",
        choose: { label: "open", run: (item) => panel.close(item) },
      }),
    { signal: scope.signal },
  );
  if (!chosen) return;
  const { group, items } = draft();
  group.open(items.findIndex(({ id }) => id === chosen.id));
}
