import {
  contentText,
  getCurrentSystemMessage,
  getCurrentSystemPrompt,
  renderSystemMessageUpdate,
} from "@earendil-works/pi-ai";
import { scrubPiSystemPrompt } from "../text/pi-prompt.ts";
import { utf8Bytes } from "../text/utf8.ts";
import { boundaryFingerprint, type Transcript } from "./messages.ts";

/** Pi's note beside an MCP server that is not ready yet. It is gone within seconds, and would change the prompt then. */
const CONNECTING_NOTE = / \(connecting: [^()\n]*\)/g;
/** More changes than this do not go with a message: the conversation gets the new prompt. */
const MAX_CHANGES_BYTES = 50_000;

interface LeadingPrompt {
  readonly text: string;
  /** It is Pi's prompt as of this many messages. */
  readonly end: number;
  /** The last of Pi's system messages in it. */
  readonly through?: string;
}

function sectionsOf(messages: Transcript): Record<string, string | undefined> {
  const sections = Object.entries(getCurrentSystemMessage(messages)?.sections ?? {});
  return Object.fromEntries(sections.map(([name, text]) => [name, text?.replace(CONNECTING_NOTE, "")]));
}

/** What Pi changed in its prompt after the first `from` messages, in Pi's own words. */
export function promptChanges(messages: Transcript, from: number): string {
  const later = messages.slice(from).filter(({ role }) => role === "system");
  if (!later.length) return "";
  const [before, now] = [sectionsOf(messages.slice(0, from)), sectionsOf(messages)];
  const changed = Object.keys({ ...before, ...now }).filter((name) => before[name] !== now[name]);
  return scrubPiSystemPrompt(
    renderSystemMessageUpdate({
      role: "system",
      content: later
        .map(({ content }) => contentText(content))
        .filter(Boolean)
        .join("\n\n"),
      sections: Object.fromEntries(changed.map((name) => [name, now[name] ?? null])),
      timestamp: 0,
    }),
  );
}

/** It stays when Pi's prompt changes, or AGY would read all of the context uncached; changes go with the next message. */
export function leadingPrompt(messages: Transcript, through?: string, told = 0): LeadingPrompt {
  const found = messages.findIndex((message) => message.role === "system" && boundaryFingerprint(message) === through);
  const kept = found < 0 ? messages.length : found + 1;
  const changes = utf8Bytes(promptChanges(messages, Math.max(kept, told)));
  const end = changes > MAX_CHANGES_BYTES ? messages.length : kept;
  const lead = messages.slice(0, end);
  const last = boundaryFingerprint(lead.findLast(({ role }) => role === "system"));
  return { text: getCurrentSystemPrompt(lead).replace(CONNECTING_NOTE, ""), end, ...(last ? { through: last } : {}) };
}
