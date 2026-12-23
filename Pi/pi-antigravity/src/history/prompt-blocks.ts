import type { ImageContent } from "@earendil-works/pi-ai";
import type { AcpContentBlock } from "../acp/types.ts";
import { fitMessage } from "./limits.ts";
import type { ToolOutcome, UserInput } from "./messages.ts";

/** Tool results sent as a message: all of them together, and the most of one. */
const MAX_RESULTS_BYTES = 100_000;
const MAX_RESULT_BYTES = 48_000;

export const ORPHANED_RESULTS =
  "[Pi tool execution finished after the Antigravity MCP bridge call closed. Use these tool result(s) to continue your response without re-running completed actions.]";
/** For a conversation that takes a run over while a tool call of another model runs; the history stands before it. */
export const TAKEN_OVER =
  "[You take over this task from another model in the middle of its work. The tool call it made last has finished with the result(s) below. Go on from there without re-running completed actions.]";
/** In place of a request the conversation holds already, when Pi asks again because the answer failed. */
export const ANSWER_AGAIN =
  "[Your last answer ended with an error, so Pi asks again. The request itself is not repeated: answer what was sent last, from this conversation, without re-running completed actions.]";

export function resultsPrompt(
  results: readonly ToolOutcome[],
  preamble: string,
): { text: string; images: ImageContent[] } {
  const share = Math.min(MAX_RESULT_BYTES, Math.floor(MAX_RESULTS_BYTES / Math.max(1, results.length)));
  const images = results.flatMap(({ content }) => content.filter((block) => block.type === "image"));
  const entries = results.map(({ toolName, isError, content }) => {
    const text = content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("\n")
      .trim();
    const attached = content.some((block) => block.type === "image");
    const body = text ? fitMessage(text, share) : attached ? "[image attached]" : "(no tool output)";
    return `[tool result: ${toolName}${isError ? " (error)" : ""}]\n${body}`;
  });
  return { text: entries.length ? [preamble, ...entries].join("\n\n") : "", images };
}

const urn = (kind: string, id: string | number): string => `urn:orbit-pi-agy:${kind}/${id}`;

/** Nothing stands before the text itself: AGY expands a command such as /swarm only at the very start of it. */
export function promptBlocks(
  { text, images = [], media = [] }: Pick<UserInput, "text"> & Partial<UserInput>,
  history: { text: string; id: string } = { text: "", id: "" },
): AcpContentBlock[] {
  const context = history.text.trim();
  const blocks: AcpContentBlock[] = [
    ...(context
      ? [{ type: "resource", resource: { uri: urn("context", history.id), mimeType: "text/plain", text: context } }]
      : []),
    ...images.map(({ data, mimeType }) => ({ type: "image", data, mimeType })),
    ...media.map(({ kind, uri, mimeType, data }, index) =>
      kind === "audio"
        ? { type: "audio", data, mimeType }
        : { type: "resource", resource: { uri: uri ?? urn("media", index), mimeType, blob: data } },
    ),
  ];
  return text || !blocks.length ? [...blocks, { type: "text", text }] : blocks;
}
