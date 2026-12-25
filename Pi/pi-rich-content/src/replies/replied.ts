import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { ID_PREFIX } from "../identity.ts";
import { isRecord } from "../kit/json.ts";
import { quoteFrom, withPassages, type Quote } from "./quote.ts";

/**
 * The kind of entry that stands in front of a message with replies in the session. The model gets the passages as text;
 * the prompt as the user wrote it and where each passage stands are kept here, also when the session is resumed or forked.
 */
export const REPLIED = `${ID_PREFIX}.replies`;

/** A prompt as the user wrote it, and the passages its chips stand for. */
export interface Replied {
  readonly prompt: string;
  readonly quotes: ReadonlyMap<number, Quote>;
}

export const saved = ({ prompt, quotes }: Replied): unknown => ({ prompt, quotes: [...quotes] });

function repliedFrom(data: unknown): Replied | undefined {
  if (!isRecord(data) || typeof data.prompt !== "string" || !Array.isArray(data.quotes)) return undefined;
  const quotes = data.quotes.flatMap((entry: unknown): [number, Quote][] => {
    const [id, said] = Array.isArray(entry) ? (entry as unknown[]) : [];
    const quote = quoteFrom(said);
    return quote && typeof id === "number" ? [[id, quote]] : [];
  });
  return { prompt: data.prompt, quotes: new Map(quotes) };
}

/** What stands in front of a message. Another extension may have put an entry of its own between the two. */
export function repliedIn(
  session: Pick<ExtensionContext["sessionManager"], "getEntry">,
  { parentId }: Pick<SessionEntry, "parentId">,
): Replied | undefined {
  const entry = parentId ? session.getEntry(parentId) : undefined;
  if (entry?.type !== "custom") return undefined;
  return entry.customType === REPLIED ? repliedFrom(entry.data) : repliedIn(session, entry);
}

/** The text of a message with the prompt in place of what was sent for it. One that begins otherwise stays as it is. */
export function withoutPassages(text: string, replied: Replied | undefined): string {
  const sent = replied && withPassages(replied.prompt, replied.quotes);
  return sent && text.startsWith(sent) ? replied.prompt + text.slice(sent.length) : text;
}
