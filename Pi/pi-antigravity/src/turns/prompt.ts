import { buildDigest, hasUnsyncedHistory, MAX_DIGEST_BYTES, NO_HISTORY, type PiHistory } from "../history/digest.ts";
import { fitMessage, MAX_MESSAGE_BYTES } from "../history/limits.ts";
import { askEnd, type Transcript, type UserInput } from "../history/messages.ts";
import { ANSWER_AGAIN, promptBlocks } from "../history/prompt-blocks.ts";
import { promptChanges } from "../history/system-prompt.ts";
import type { TurnRequest } from "../pool/types.ts";
import { saveText } from "../state/saved-texts.ts";
import { utf8Bytes } from "../text/utf8.ts";

interface PromptTarget {
  readonly messages: Transcript;
  /** Where in them begins what Pi asks; what stands before it is history. */
  readonly runStart: number;
  /** The leading messages the conversation has. */
  readonly synced: number;
  /** The leading messages whose system prompt leads the conversation. */
  readonly promptEnd: number;
  /** Whether it has its own replies, which the history then leaves out. */
  readonly hasReplies: boolean;
  /** It has the request already, and Pi asks for the answer again. */
  readonly isHeld: boolean;
  /** A request beside the session is asked alone: its history would only cost tokens. */
  readonly isOneOff: boolean;
  readonly accountId: string;
  readonly id: string;
}

function wholeHistoryNote(whole: string): string {
  const { path, error } = saveText(whole, "history");
  const where = path
    ? `all of its text is in ${path}; read there what you miss`
    : `the whole could not be saved (${error})`;
  return `[The history below is shortened: ${where}.]`;
}

/** What the conversation has not seen of Pi's: turns of another model, a compaction, or turns on AGY's other profile. */
function missedHistory(target: PromptTarget, maxBytes: number): PiHistory {
  const { messages, runStart, synced, hasReplies, accountId } = target;
  if (hasReplies && synced > 0 && !hasUnsyncedHistory(messages, synced, runStart, accountId)) return NO_HISTORY;
  return buildDigest(messages, {
    start: synced,
    end: runStart,
    maxBytes,
    ...(hasReplies ? { skipProvider: accountId } : {}),
  });
}

/** The prompt for a conversation, and the one with all of the history for a new conversation that has to take its place. */
export function writePrompt(
  asked: UserInput,
  target: PromptTarget,
): Pick<TurnRequest, "promptBlocks" | "resolveFreshPromptBlocks"> {
  const { messages, runStart, synced, promptEnd, id } = target;
  const changesSince = (told: number): string => promptChanges(messages, Math.max(promptEnd, told));
  /** Changes of Pi's prompt, the history and what is asked share one message; a long text leaves the others a third of it. */
  const blocks = (told: number, historyWithin: (maxBytes: number) => PiHistory): TurnRequest["promptBlocks"] => {
    const changes = changesSince(told);
    let history = historyWithin(MAX_DIGEST_BYTES);
    const reserved = Math.min(utf8Bytes(changes) + utf8Bytes(history.text), MAX_MESSAGE_BYTES / 3);
    const text = fitMessage(asked.text, Math.floor(MAX_MESSAGE_BYTES - reserved));
    const room = MAX_MESSAGE_BYTES - utf8Bytes(text) - utf8Bytes(changes);
    if (utf8Bytes(history.text) > room) history = historyWithin(room);
    const note = history.whole ? wholeHistoryNote(history.whole) : "";
    return promptBlocks(
      { text, images: [...history.images, ...asked.images], media: asked.media },
      { id, text: [changes, note, history.text].filter(Boolean).join("\n\n") },
    );
  };
  const resolveFreshPromptBlocks = (): TurnRequest["promptBlocks"] =>
    blocks(0, (maxBytes) => buildDigest(messages, { end: runStart, maxBytes }));
  if (target.isHeld && synced >= askEnd(messages))
    return {
      promptBlocks: promptBlocks({ text: ANSWER_AGAIN }, { id, text: changesSince(synced) }),
      resolveFreshPromptBlocks,
    };
  if (target.isOneOff || runStart <= 0) return { promptBlocks: blocks(synced, () => NO_HISTORY) };
  return { promptBlocks: blocks(synced, (maxBytes) => missedHistory(target, maxBytes)), resolveFreshPromptBlocks };
}
