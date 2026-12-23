import { StringDecoder } from "node:string_decoder";
import type { DashboardDelta } from "./delta.ts";
import type { AnswerTo, Question } from "./questions.ts";

/** What Pi tells a dashboard in another process: every change, which begins with a whole snapshot, and its answers. */
export type ServerMessage =
  | { type: "delta"; delta: DashboardDelta }
  | { type: "answer"; id: number; answer: AnswerTo<Question> };

/** What such a dashboard asks for: the whole snapshot, or something the snapshot does not hold. */
export type ClientMessage = { type: "refresh" } | { type: "ask"; id: number; question: Question };

export function encodeFrame(message: ServerMessage | ClientMessage): string {
  return `${JSON.stringify(message)}\n`;
}

const MAX_LINE = 16 * 1024 * 1024;

/**
 * Reads messages, one JSON object to a line, from the pieces a socket hands out. A line that is not JSON, or longer than
 * the limit, is skipped: it costs neither the dashboard nor Pi.
 */
export function createNdjsonParser<T>(
  onMessage: (message: T) => void,
  maxLine = MAX_LINE,
): (piece: string | Buffer) => void {
  // A piece can end inside a character of several bytes.
  const decoder = new StringDecoder("utf8");
  let held = "";
  let skipping = false;
  const finish = (line: string): void => {
    try {
      const message: unknown = JSON.parse(line);
      if (message && typeof message === "object") onMessage(message as T);
    } catch {
      // The next line may be whole again.
    }
  };
  return (piece) => {
    const lines = (typeof piece === "string" ? piece : decoder.write(piece)).split("\n");
    const rest = lines.pop() ?? "";
    for (const line of lines) {
      if (!skipping && (held || line.trim())) finish(held + line);
      held = "";
      skipping = false;
    }
    skipping ||= held.length + rest.length > maxLine;
    held = skipping ? "" : held + rest;
  };
}
