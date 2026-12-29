import type { ImageContent, Message, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import type { McpToolResultContent } from "../acp/turn-types.ts";
import { BACKGROUND_TRANSCRIPT_PREFIX, deliveredPrefixOf, steerPrefixOf } from "../entries.ts";
import { asString, plainObject } from "../values.ts";
import { mediaOf, type MediaBlock } from "./media.ts";

export type Transcript = readonly Message[];

/** Pi's summary of what it compacted, as a user message. */
export const COMPACTION =
  /^The conversation history before this point was compacted into the following summary:\s*<summary>[\s\S]*<\/summary>\s*$/;
const BRANCH_SUMMARY =
  /^The following is a summary of a branch that this conversation came back from:\s*<summary>[\s\S]*<\/summary>\s*$/;
const BASH_RUN =
  /^Ran `[\s\S]+?`\r?\n(?:\(no output\)|```\r?\n[\s\S]*\r?\n```)(?:\r?\n\r?\n(?:\(command cancelled\)|Command exited with code -?\d+))?(?:\r?\n\r?\n\[Output truncated[^\n]*\])?$/;

export interface UserInput {
  readonly text: string;
  readonly images: readonly ImageContent[];
  readonly media: readonly MediaBlock[];
}

export interface PlacedInput extends UserInput {
  /** Its place in the transcript. */
  readonly index: number;
}

export interface ToolOutcome {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly content: McpToolResultContent[];
  readonly isError: boolean;
}

export function textOf(content: unknown): string {
  if (!Array.isArray(content)) return asString(content) ?? "";
  return content
    .flatMap((block) => (plainObject(block)?.type === "text" ? (asString(block.text) ?? []) : []))
    .join("\n");
}

function inputOf({ content }: UserMessage): UserInput {
  if (typeof content === "string") return { text: content.trim(), images: [], media: [] };
  const texts = content.flatMap((block) => (block.type === "text" && block.text.trim() ? [block.text] : []));
  return {
    text: texts.join("\n").trim(),
    images: content.filter((block) => block.type === "image"),
    media: content.flatMap((block) => mediaOf(block) ?? []),
  };
}

export const isEmpty = ({ text, images, media }: UserInput): boolean => !text && !images.length && !media.length;

/** Text in a user message that the user did not write: a summary, a shell command's output, or what AGY has already. */
export function isBacklogUserText(text: string): boolean {
  const said = text.trimStart();
  return (
    [COMPACTION, BRANCH_SUMMARY, BASH_RUN].some((form) => form.test(said)) || deliveredPrefixOf(said) !== undefined
  );
}

/** The transcript in which a steer that AGY did not take is what it was: a message of the user. */
export function withLostSteers(messages: Transcript, fromIndex: number, isLost: (text: string) => boolean): Transcript {
  return messages.map((message, index) => {
    if (index < fromIndex || message.role !== "user" || typeof message.content === "string") return message;
    const said = textOf(message.content).trimStart();
    const text = said.slice(steerPrefixOf(said)?.length ?? said.length).trim();
    if (!text || !isLost(text)) return message;
    return { ...message, content: [{ type: "text", text }, ...message.content.filter(({ type }) => type !== "text")] };
  });
}

/** Where the messages end that ask for something: updates of Pi's prompt and what AGY has already do not. */
export function askEnd(messages: Transcript, endIndex: number = messages.length): number {
  const asks = (message: Message): boolean =>
    message.role !== "system" && !(message.role === "user" && deliveredPrefixOf(textOf(message.content)) !== undefined);
  return messages.slice(0, Math.max(0, endIndex)).findLastIndex(asks) + 1;
}

/** Tells a message again after /tree, /fork or /compact changed the transcript around it. */
export function boundaryFingerprint(message: Message | undefined): string | undefined {
  return message && `${message.role}:${message.timestamp}`;
}

function outcomeOf({ toolCallId, toolName, content, isError }: ToolResultMessage): ToolOutcome {
  const blocks = content.flatMap((block): McpToolResultContent[] => {
    if (block.type === "text") return [{ type: "text", text: block.text }];
    return block.type === "image" ? [{ type: "image", data: block.data, mimeType: block.mimeType }] : [];
  });
  return {
    toolCallId,
    toolName,
    content: blocks.length ? blocks : [{ type: "text", text: "(no tool output)" }],
    isError,
  };
}

function afterLastReply(messages: Transcript): number {
  return messages.findLastIndex(({ role }) => role === "assistant") + 1;
}

/** The results Pi has for calls that wait; one from before the last reply belongs to a turn that is over. */
export function extractToolResults(messages: Transcript, pendingCallIds: readonly string[]): ToolOutcome[] {
  return messages
    .slice(afterLastReply(messages))
    .flatMap((message) =>
      message.role === "toolResult" && pendingCallIds.includes(message.toolCallId) ? [outcomeOf(message)] : [],
    );
}

export function trailingToolResults(
  messages: Transcript,
  endIndex: number = messages.length,
): { runStart: number; results: ToolOutcome[] } {
  const end = askEnd(messages, endIndex);
  const start = messages.slice(0, end).findLastIndex(({ role }) => role !== "toolResult") + 1;
  if (start === end) return { runStart: Math.min(endIndex, messages.length), results: [] };
  return {
    runStart: start,
    results: messages
      .slice(start, end)
      .flatMap((message) => (message.role === "toolResult" ? [outcomeOf(message)] : [])),
  };
}

/** What the user said last: the messages after `afterIndex` back to a reply, a tool result or text of Pi's own. */
export function trailingUserInputs(messages: Transcript, afterIndex = 0): { runStart: number; inputs: PlacedInput[] } {
  const end = askEnd(messages);
  // An early release could remember more messages than there are; the prompt must not vanish behind that.
  const floor = Math.max(0, afterIndex >= messages.length ? end - 1 : afterIndex);
  const inputs: PlacedInput[] = [];
  let runStart = messages.length;
  for (let index = end - 1; index >= floor; index--) {
    const message = messages[index];
    if (message?.role === "system") continue;
    if (message?.role !== "user" || isBacklogUserText(textOf(message.content))) break;
    runStart = index;
    const input = inputOf(message);
    if (!isEmpty(input)) inputs.unshift({ ...input, index });
  }
  return { runStart, inputs };
}

/** Everything the user said since a message, for a conversation that has none of it: also what another turn got live. */
export function allUserInputs(messages: Transcript, fromIndex: number): UserInput[] {
  return messages.slice(fromIndex).flatMap((message) => {
    if (message.role !== "user") return [];
    const input = inputOf(message);
    if (input.text.startsWith(BACKGROUND_TRANSCRIPT_PREFIX)) return [];
    return [{ ...input, text: input.text.slice(steerPrefixOf(input.text)?.length ?? 0).trim() }];
  });
}

export function steeredInputs(messages: Transcript): UserInput[] {
  return messages.slice(afterLastReply(messages)).flatMap((message) => {
    if (message.role !== "user" || isBacklogUserText(textOf(message.content))) return [];
    const input = inputOf(message);
    return input.text || input.images.length ? [input] : [];
  });
}
