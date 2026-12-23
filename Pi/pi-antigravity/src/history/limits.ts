import { shortenText } from "../state/saved-texts.ts";
import { fromLineStart, sliceUtf8Prefix, sliceUtf8Suffix, utf8Bytes } from "../text/utf8.ts";

/** AGY 1.6.1 cuts a message after about 191,400 bytes, and with its end the question. What it wraps around needs room. */
export const MAX_MESSAGE_BYTES = 185_000;
/** A system prompt of 920 KB arrived whole; AGY 1.6.1 fails the turn at 1.5 MB. */
const MAX_SYSTEM_BYTES = 900_000;
/** For the sentence that joins the two parts of a split request. */
const JOIN_BYTES = 500;

/** The text when AGY takes it whole, else its head and tail with the path of a file that holds all of it. */
export function fitMessage(text: string, maxBytes: number = MAX_MESSAGE_BYTES): string {
  return utf8Bytes(text) <= maxBytes ? text : shortenText(text, maxBytes, { id: "prompt" }).text;
}

/** Of a start too long even for the system prompt, the newer part keeps more. */
function fitSystemPart(start: string): string {
  const missing = utf8Bytes(start) - MAX_SYSTEM_BYTES;
  if (missing <= 0) return start;
  const [head, tail] = [Math.floor(MAX_SYSTEM_BYTES * 0.4), Math.floor(MAX_SYSTEM_BYTES * 0.6)];
  return `${sliceUtf8Prefix(start, head)}\n[${missing} bytes left out here]\n${sliceUtf8Suffix(start, tail)}`;
}

/** The end of a long request, with its instructions, stays in the message; its start goes into the system prompt. */
export function splitLongRequest(text: string): { systemPart: string; message: string } | undefined {
  if (utf8Bytes(text) <= MAX_MESSAGE_BYTES) return undefined;
  const end = fromLineStart(sliceUtf8Suffix(text, MAX_MESSAGE_BYTES - JOIN_BYTES));
  const start = fitSystemPart(text.slice(0, text.length - end.length));
  return {
    systemPart: `The next user message is too long to arrive in one piece. It begins here, between <message_start> and </message_start>, and goes on in the message itself without a gap:\n<message_start>\n${start}\n</message_start>`,
    message: `[This message goes on from the text between <message_start> and </message_start> in your instructions.]\n${end}`,
  };
}
