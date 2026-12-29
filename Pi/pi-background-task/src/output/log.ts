import { existsSync } from "node:fs";
import { endMark, MAX_LOG_BYTES } from "../protocol.mjs";
import { openOwnFile } from "../records/files.ts";
import { endsInsideSequence, plainOutput } from "./plain.ts";

/** Any character fits. */
export const MIN_BYTES = 4;
const MAX_BYTES = 64 * 1024;
const PAGE_BYTES = 16 * 1024;
/** What is longer goes on from page to page: a progress bar that was drawn a thousand times is one line. */
const LONG_LINE = 4 * 1024;

/** Otherwise the log of a server just seems to stand still. */
const FULL = "\n[pi-background-task: output.log is full; the last 64 KiB of the output follow when the task ends]\n";

/** A page of a task's output; sessions keep it as the details of task_logs. */
export interface LogChunk {
  readonly taskId: string;
  readonly source: "log" | "screen";
  readonly text: string;
  readonly offset: number;
  readonly nextOffset: number;
  readonly endOfLog: boolean;
  readonly truncated: boolean;
}

export interface PageOptions {
  /** The first byte; a negative one counts from the end. */
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
  readonly plain?: boolean | undefined;
  /** Where the page leaves a line that is not whole to its neighbour; the other side is where that one ended. */
  readonly cut?: "start" | "end" | undefined;
}

const isContinuation = (byte: number | undefined): boolean => byte !== undefined && (byte & 0xc0) === 0x80;

/** The bytes at the start that belong to a character begun before them: counting from the end can split one. */
function splitStart(bytes: Buffer): number {
  let count = 0;
  while (count < Math.min(3, bytes.length) && isContinuation(bytes[count])) count += 1;
  return count;
}

function characterLength(lead: number): number {
  if (lead < 0xc2 || lead > 0xf4) return 1;
  if (lead >= 0xf0) return 4;
  return lead >= 0xe0 ? 3 : 2;
}

function wholeCharacters(bytes: Buffer): number {
  let lead = bytes.length - 1;
  while (lead >= 0 && isContinuation(bytes[lead])) lead -= 1;
  if (lead < 0) return bytes.length;
  return bytes.length - lead < characterLength(bytes[lead] ?? 0) ? lead : bytes.length;
}

/** The longest prefix that ends outside a control sequence, whose rest would open the next page as text. */
function wholeSequences(bytes: Buffer, length: number): number {
  const escape = bytes.lastIndexOf(0x1b, length - 1);
  const open = escape > 0 && endsInsideSequence(bytes.subarray(escape, length).toString("latin1"));
  return open ? escape : length;
}

async function readRange(path: string, offset: number, limit: number, atLine: boolean) {
  const handle = await openOwnFile(path);
  try {
    const { size } = await handle.stat();
    const start = offset < 0 ? Math.max(0, size + offset) : Math.min(offset, size);
    const buffer = Buffer.alloc(Math.min(limit, size - start));
    const bytes = buffer.subarray(0, (await handle.read(buffer, 0, buffer.length, start)).bytesRead);
    const line = atLine && start > 0 ? bytes.subarray(0, LONG_LINE).indexOf("\n") + 1 : 0;
    const skipped = line || (start > 0 && (atLine || offset < 0) ? splitStart(bytes) : 0);
    return { size, start: start + skipped, bytes: bytes.subarray(skipped) };
  } finally {
    await handle.close();
  }
}

export async function readLogChunk(taskId: string, path: string, options: PageOptions = {}): Promise<LogChunk> {
  const { offset = 0, limit = PAGE_BYTES, plain = true, cut } = options;
  if (!Number.isSafeInteger(offset)) throw new Error("offset must be an integer");
  if (!Number.isSafeInteger(limit) || limit < MIN_BYTES || limit > MAX_BYTES)
    throw new Error(`limitBytes must be between ${MIN_BYTES} and ${MAX_BYTES}`);
  const { size, start, bytes } = await readRange(path, offset, limit, cut === "start");
  const last = start + bytes.length >= size;
  const lines = cut === "end" ? bytes.lastIndexOf("\n") + 1 : 0;
  const endsLine = lines > 0 && bytes.length - lines < LONG_LINE;
  const length = last ? bytes.length : endsLine ? lines : wholeSequences(bytes, wholeCharacters(bytes));
  const raw = bytes.subarray(0, length).toString("utf8");
  const nextOffset = start + length;
  const notice = last && size === MAX_LOG_BYTES && !existsSync(endMark(path)) ? FULL : "";
  return {
    taskId,
    source: "log",
    text: (plain ? plainOutput(raw) : raw) + notice,
    offset: start,
    nextOffset,
    endOfLog: nextOffset >= size,
    truncated: nextOffset < size,
  };
}
