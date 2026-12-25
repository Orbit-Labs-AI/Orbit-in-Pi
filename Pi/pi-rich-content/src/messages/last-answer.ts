import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Content } from "./content.ts";

/** What an answer says, without its thoughts and what it did. */
export const answerText = (content: Exclude<Content, string>): string =>
  content.flatMap(({ text, type }) => (type === "text" && text ? [text] : [])).join("\n\n");

/** The text of the latest completed answer, given after this moment if one is named; empty when there is none. */
export function lastAnswer({ sessionManager }: Pick<ExtensionContext, "sessionManager">, after = ""): string {
  for (const entry of sessionManager.getBranch().toReversed()) {
    if (entry.timestamp <= after) return "";
    if (entry.type !== "message") continue;
    if (after && entry.message.role === "user") return "";
    if (entry.message.role !== "assistant") continue;
    if (!["stop", "length"].includes(entry.message.stopReason)) continue;
    const text = answerText(entry.message.content);
    if (text) return text;
  }
  return "";
}
