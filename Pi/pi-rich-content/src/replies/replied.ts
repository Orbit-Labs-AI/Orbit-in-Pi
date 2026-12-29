import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { ID_PREFIX } from "../identity.ts";
import { isRecord } from "../kit/json.ts";
import { takeApart, type Reply } from "../kit/prompt.ts";
import { replyFrom } from "./reply.ts";

export const REPLIED = `${ID_PREFIX}.replies`;
export interface Replied {
  readonly replies: ReadonlyMap<number, Pick<Reply, "passages">>;
  readonly hints?: number;
}

/** Keep the passages and the length of any image hints Pi appended, never a second copy of the comment. */
export const saved = ({ replies, hints }: Replied): unknown => ({
  replies: Array.from(replies, ([id, { passages }]) => [id, { passages }]),
  ...(hints ? { hints } : {}),
});

export function withoutHints(text: string, replied?: Replied): string {
  const length = replied?.hints;
  if (!length || length > text.length) return text;
  const tail = text.slice(-length);
  return /^\n+\[Image(?: omitted)?: /.test(tail) ? text.slice(0, -length) : text;
}

function repliedFrom(data: unknown): Replied | undefined {
  if (!isRecord(data)) return;
  const pairs = data.replies ?? data.quotes;
  if (!Array.isArray(pairs)) return;
  const replies = new Map<number, Pick<Reply, "passages">>();
  for (const pair of pairs) {
    if (!Array.isArray(pair)) continue;
    const [id, said] = pair as unknown[];
    const reply = replyFrom(said);
    if (reply && typeof id === "number" && Number.isSafeInteger(id) && id > 0)
      replies.set(id, { passages: reply.passages });
  }
  const { hints } = data;
  return replies.size
    ? { replies, ...(typeof hints === "number" && Number.isSafeInteger(hints) && hints > 0 ? { hints } : {}) }
    : undefined;
}

/** Another extension may have put a custom entry between ours and the user message. */
export function repliedIn(
  session: Pick<ExtensionContext["sessionManager"], "getEntry">,
  { parentId }: Pick<SessionEntry, "parentId">,
): Replied | undefined {
  while (parentId) {
    const entry = session.getEntry(parentId);
    if (entry?.type !== "custom") return;
    if (entry.customType === REPLIED) return repliedFrom(entry.data);
    parentId = entry.parentId;
  }
  return;
}

export function withoutPassages(text: string, replied: Replied | undefined): string {
  return (replied && takeApart(withoutHints(text, replied), replied.replies)?.prompt) ?? text;
}
