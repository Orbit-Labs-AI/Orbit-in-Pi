import { spawn, type ChildProcess } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import type { ExecResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { errorMessage } from "../kit/text.ts";
import { delay, Timer } from "./timer.ts";

const TIMEOUT_MS = 15_000;
const MAX_OUTPUT = 512 * 1024;
/** How long a program may take to end after SIGTERM. */
const GRACE_MS = 750;
const LOOK_EVERY_MS = 25;

/** Whether there is a process, or with a negative number any of a group. */
function answers(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // It runs, but belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function isRunning(pid: number): boolean {
  return Number.isSafeInteger(pid) && pid > 0 && answers(pid);
}

/** Whether a child still runs, or with `group` anything it started. */
function isLeft(child: ChildProcess, group: boolean): boolean {
  if (!child.pid) return false;
  if (group && process.platform !== "win32") return answers(-child.pid);
  return child.exitCode === null && child.signalCode === null;
}

/** Signals a child, and with `group` everything it started; a program that is gone is not an error. */
function signal(child: ChildProcess, name: NodeJS.Signals, group: boolean): void {
  try {
    if (group && child.pid && process.platform !== "win32") process.kill(-child.pid, name);
    else child.kill(name);
  } catch {
    // It has ended.
  }
}

async function isGoneInTime(child: ChildProcess, group: boolean): Promise<boolean> {
  for (let waited = 0; isLeft(child, group); waited += LOOK_EVERY_MS) {
    if (waited >= GRACE_MS) return false;
    await delay(LOOK_EVERY_MS);
  }
  return true;
}

/** With `group`, for a child started `detached`, all it started ends too. Resolves when nothing of it is left. */
export async function endChild(child: ChildProcess, options: { group?: boolean; now?: boolean } = {}): Promise<void> {
  const { group = false, now = false } = options;
  for (const name of now ? (["SIGKILL"] as const) : (["SIGTERM", "SIGKILL"] as const)) {
    if (!isLeft(child, group)) return;
    signal(child, name, group);
    if (await isGoneInTime(child, group)) return;
  }
}

/** Where spawn finds a program: a path as given, a bare name on PATH. */
export function locateExecutable(binary: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (/[\\/]/.test(binary)) return resolve(binary);
  return (env.PATH ?? "")
    .split(delimiter)
    .filter(Boolean)
    .map((folder) => join(folder, binary))
    .find((candidate) => {
      try {
        accessSync(candidate, constants.X_OK);
        return statSync(candidate).isFile();
      } catch {
        return false;
      }
    });
}

export function shellQuote(argument: string): string {
  return `'${argument.replaceAll("'", "'\\''")}'`;
}

export interface RunOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly maxOutput?: number;
}

const failed = (stderr: string, killed = false): ExecResult => ({
  stdout: "",
  stderr,
  code: 1,
  killed,
  truncated: false,
});

/** Runs a program without a shell. Its output is kept up to a limit, and it ends at the timeout or the abort signal. */
export function runProgram(binary: string, args: readonly string[], options: RunOptions = {}): Promise<ExecResult> {
  const { env = process.env, cwd, timeoutMs = TIMEOUT_MS, signal: abort, maxOutput = MAX_OUTPUT } = options;
  if (abort?.aborted) return Promise.resolve(failed("aborted", true));
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(binary, [...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
      resolve(failed(errorMessage(error)));
      return;
    }
    const output = { stdout: "", stderr: "" };
    let truncated = false;
    let killed = false;
    const timer = new Timer();
    const finish = (code: number): void => {
      timer.stop();
      abort?.removeEventListener("abort", end);
      resolve({ ...output, code, killed, truncated });
    };
    const end = (): void => {
      killed = true;
      endChild(child);
      // A program of its own that still holds the pipes would keep "close" from coming.
      timer.after(2 * GRACE_MS, () => finish(1));
    };
    for (const name of ["stdout", "stderr"] as const) {
      child[name]?.setEncoding("utf8").on("data", (chunk: string) => {
        const room = maxOutput - output[name].length;
        truncated ||= chunk.length > room;
        output[name] += chunk.slice(0, Math.max(0, room));
      });
    }
    child.on("error", (error) => {
      output.stderr ||= error.message;
      finish(1);
    });
    child.on("close", (code) => finish(code ?? 1));
    abort?.addEventListener("abort", end, { once: true });
    timer.after(timeoutMs, end);
  });
}

/** The same as Pi's own `exec`, which throws once Pi has replaced the session it came with: panes are closed after that too. */
export const exec: ExtensionAPI["exec"] = (command, args, { cwd, timeout, signal } = {}) =>
  runProgram(command, args, {
    ...(cwd ? { cwd } : {}),
    ...(timeout ? { timeoutMs: timeout } : {}),
    ...(signal ? { signal } : {}),
  });
