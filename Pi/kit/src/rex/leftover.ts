import { stat } from "node:fs/promises";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isRecord } from "../json.ts";
import type { RexClient } from "./client.ts";
import { presentBlocks } from "./layout.ts";
import { processInfo } from "./processes.ts";

/** A shell also reads while it starts and at each new size of its pane. What it read later than this, somebody typed. */
const START_MS = 60_000;
const LOOK_MS = 200;
/**
 * At `first` a shell may still set itself up. `again` its neighbours may have gone, so when it read last says nothing.
 * `squeezed` to one cell by the split of its pane it draws its prompt anew, and only what is typed there still shows.
 */
const LOOKS = { first: 5000, again: 0, squeezed: 600 };

/** A prompt ends in a sign and a blank, or in the folder. What somebody types ends in neither, or goes on at the cursor. */
const PROMPT_END = /(?:[%$#>\])}~:λ]|[^\p{ASCII}\p{L}\p{N}\s])[^\S\n]+$/u;
/** Where a command goes on that was begun a line above, such as `for> `. */
const CONTINUED = /^(?:[a-z]+ )*[a-z]*> +$/;
const MAX_PROMPT_LINES = 3;

/** The shell of a pane while nothing runs in it. Rex starts most shells through `login`. */
function idleShell({ ancestors, child, foreground }: Record<string, unknown>) {
  if (!isRecord(foreground) || !/^-?(?:sh|bash|dash|zsh|fish|ksh|csh|tcsh|nu|elvish)$/.test(String(foreground.name)))
    return undefined;
  const { pid, cwd } = foreground;
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0 || foreground.script) return undefined;
  const isDirect = ancestors === undefined && isRecord(child) && child.pid === pid;
  const isLogin = Array.isArray(ancestors) && ancestors.every((above) => isRecord(above) && above.name === "login");
  return isDirect || isLogin ? { pid, folder: typeof cwd === "string" ? basename(cwd) : "" } : undefined;
}

async function wasUsed(shell: number): Promise<boolean> {
  const info = await processInfo(shell);
  if (!info || !/^(?:tty[\w-]+|pts\/\d+)$/.test(info.tty)) return true;
  return (await stat(`/dev/${info.tty}`)).atimeMs - info.started >= START_MS;
}

async function textOf(rex: RexClient, block: string, area: object): Promise<string> {
  const args = ["block", "call", "-b", block, "format", JSON.stringify({ area, unwrap: true })];
  const screen: unknown = JSON.parse(await rex.run(args));
  if (!isRecord(screen) || typeof screen.content !== "string") throw new Error("Rex sent no text.");
  return screen.content;
}

/** Whether nothing ran above a prompt. A command leaves its own line there, its output or an empty line. */
function isFirst(line: string, above: readonly string[]): boolean {
  const top = above.findIndex((text) => text.trim());
  if (top < 0) return true;
  const start = (text: string) => text.trim().split(/\s/, 1)[0];
  const lines = above.slice(top);
  if (lines.length >= MAX_PROMPT_LINES || CONTINUED.test(line)) return false;
  return lines.every((text) => text.trim() && start(text) !== start(line));
}

/** What the cursor of a shell stands at: no prompt yet, something typed, its first prompt or a later one. */
async function cursorAt(
  rex: RexClient,
  block: string,
  folder: string,
): Promise<"nothing" | "input" | "first prompt" | "later prompt"> {
  const [before, behind] = await Promise.all([
    textOf(rex, block, { to: "cursor" }),
    textOf(rex, block, { from: "cursor" }),
  ]);
  const above = before.split("\n");
  const line = above.pop() ?? "";
  if (!line.trim()) return "nothing";
  const isEnd = PROMPT_END.test(line) || (folder !== "" && line.endsWith(`${folder} `));
  // On the right of its line a prompt can show a clock.
  if (!isEnd || !/^(?:[^\S\n].*)?$/.test(behind.trimEnd())) return "input";
  return isFirst(line, above) ? "first prompt" : "later prompt";
}

/** Only a shell nobody used, or a particular program that waits for this Pi, may give up its pane. */
export async function isLeftOver(
  rex: RexClient,
  block: string,
  waiting?: string,
  look: keyof typeof LOOKS = "first",
): Promise<boolean> {
  try {
    if (!rex.other(block) || !presentBlocks(await rex.view()).has(block)) return false;
    for (const end = performance.now() + LOOKS[look]; ; await delay(LOOK_MS)) {
      const found: unknown = JSON.parse(await rex.run(["block", "call", "-b", block, "process"]));
      if (!isRecord(found)) return false;
      const { foreground } = found;
      if (waiting && isRecord(foreground) && foreground.script === waiting) return true;
      const shell = idleShell(found);
      if (shell) {
        if (look === "first" && (await wasUsed(shell.pid))) return false;
        const at = await cursorAt(rex, block, shell.folder);
        if (at === "first prompt" || (at === "later prompt" && look === "squeezed")) return true;
        if (at !== "nothing" && look !== "squeezed") return false;
      }
      if (performance.now() >= end) return false;
    }
  } catch {
    // Rex does not answer, or the pane has just gone.
  }
  return false;
}
