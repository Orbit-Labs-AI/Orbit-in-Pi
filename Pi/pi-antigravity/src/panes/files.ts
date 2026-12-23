import { closeSync, openSync, readSync } from "node:fs";
import { locateExecutable, shellQuote } from "../system/processes.ts";

const LOOKED_AT_BYTES = 8_192;
/** Text that says how something is drawn, which a terminal cannot do. */
const DRAWN = /\.(?:html?|pdf|svg)$/i;

function start(file: string): Buffer {
  const descriptor = openSync(file, "r");
  try {
    const bytes = Buffer.alloc(LOOKED_AT_BYTES);
    return bytes.subarray(0, readSync(descriptor, bytes, 0, bytes.length, 0));
  } finally {
    closeSync(descriptor);
  }
}

/** Whether a terminal can show a file: it can show text, but no picture, recording or archive. */
export function isForTerminal(file: string): boolean {
  try {
    return !DRAWN.test(file) && !start(file).includes(0);
  } catch {
    return false;
  }
}

export function pagerCommand(file: string, env?: NodeJS.ProcessEnv): string[] {
  const [bat, less] = ["bat", "less"].map((name) => locateExecutable(name, env));
  if (bat && less) return [bat, "--paging=always", "--pager", `${less} -R`, "--", file];
  if (less) return [less, "-R", "--", file];
  return ["/bin/sh", "-c", `cat -- ${shellQuote(file)}; printf '\\n[Press Enter to close] '; read _`];
}
