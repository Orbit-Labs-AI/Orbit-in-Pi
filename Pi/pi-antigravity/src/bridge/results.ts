import type { ImageContent } from "@earendil-works/pi-ai";
import type { McpToolResult, McpToolResultContent } from "../acp/turn-types.ts";
import { shortenText } from "../state/saved-texts.ts";
import { utf8Bytes } from "../text/utf8.ts";

/** AGY 1.6.1 cuts a success text above 10,240 bytes, an error text above 49,115, and takes images only in a success. */
const MAX_SUCCESS_BYTES = 10_000;
const MAX_ERROR_BYTES = 48_000;

export interface Steer {
  readonly changes?: string;
  readonly text?: string;
  readonly images?: readonly ImageContent[];
}

type TextBlock = Extract<McpToolResultContent, { type: "text" }>;

const isText = (block: McpToolResultContent): block is TextBlock => block.type === "text";

const textOf = (content: readonly McpToolResultContent[]): string =>
  content
    .filter(isText)
    .map(({ text }) => text)
    .join("\n");

function userSteer({ text = "", images = [] }: Steer): string {
  const said = text.trim();
  if (!said && !images.length) return "";
  const attached = images.length
    ? `\n\n[${images.length} user-attached image(s) from this steering message are included in this tool response's image blocks.]`
    : "";
  return [
    "---",
    "[USER STEERING MESSAGE — SENT MID-TURN]",
    "The user sent a steering message while your tool call was running. Follow this instruction immediately from your next step and integrate everything into ONE complete final response:",
    "",
    `${said || "(see attached image(s))"}${attached}`,
    "[END USER STEERING MESSAGE]",
  ].join("\n");
}

function steerBlock(steer: Steer): string {
  const { changes } = steer;
  const update = changes ? `---\n[PI SYSTEM PROMPT UPDATE]\n${changes}\n[END PI SYSTEM PROMPT UPDATE]` : "";
  return [update, userSteer(steer)].filter(Boolean).join("\n\n");
}

/** A larger update needs its own prompt. Leave room for the link to the full result. */
export function fitsUpdate(content: readonly McpToolResultContent[], steer: Steer): boolean {
  if (!steer.changes) return true;
  const limit = !steer.images?.length && content.every(isText) ? MAX_ERROR_BYTES : MAX_SUCCESS_BYTES;
  return utf8Bytes(steerBlock(steer)) + 1024 <= limit;
}

/** The content with a steer after its last text, and the steer's images ahead of it. */
function withSteer(content: readonly McpToolResultContent[], steer: Steer): McpToolResultContent[] {
  const block = steerBlock(steer);
  if (!block) return [...content];
  const last = content.findLast(isText);
  const said = last?.text.trimEnd();
  const text: TextBlock = { type: "text", text: said ? `${said}\n\n${block}` : block };
  const images = (steer.images ?? []).map(({ data, mimeType }) => ({ type: "image" as const, data, mimeType }));
  return [...images, ...(last ? content.map((item) => (item === last ? text : item)) : [...content, text])];
}

/** A long text goes into the error field, a failure with images into the success field; the first line then says so. */
function inFieldThatFits(content: readonly McpToolResultContent[], failed: boolean): McpToolResult {
  const asError = content.every(isText) && (failed || utf8Bytes(textOf(content)) > MAX_SUCCESS_BYTES);
  const first = content.find(isText);
  const saysHow = /^Script (?:completed|failed)\n/.test(first?.text ?? "");
  if (asError === failed || saysHow) return { content: [...content], isError: asError };
  const status: TextBlock = { type: "text", text: `Tool ${failed ? "failed" : "completed"}\n${first?.text ?? ""}` };
  return {
    content: first ? content.map((item) => (item === first ? status : item)) : [status, ...content],
    isError: asError,
  };
}

/** A text too long for AGY is shown as its head and tail with the path of a file; what the user said is never cut. */
export function fitToolResult(
  { content, isError = false }: McpToolResult,
  { callId, steer = {}, folder }: { callId: string; steer?: Steer; folder?: string },
): McpToolResult {
  const whole = withSteer(content, steer);
  const limit = whole.every(isText) ? MAX_ERROR_BYTES : MAX_SUCCESS_BYTES;
  const text = textOf(content);
  if (!text || utf8Bytes(textOf(whole)) <= limit) return inFieldThatFits(whole, isError);
  const block = steerBlock(steer);
  const room = limit - (block ? utf8Bytes(block) + 2 : 0);
  const shortened = shortenText(text, room, { id: callId, ...(folder ? { folder } : {}) });
  const media = content.filter((item) => !isText(item));
  return inFieldThatFits(withSteer([...media, { type: "text", text: shortened.text }], steer), isError);
}
