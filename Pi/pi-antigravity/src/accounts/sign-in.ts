import { spawn, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { AgyCli } from "../agy/cli.ts";
import { errorMessage } from "../kit/text.ts";
import { endChild } from "../system/processes.ts";
import { within } from "../system/timer.ts";
import type { Account } from "./account.ts";

const URL_TIMEOUT_MS = 20_000;
const FINISH_TIMEOUT_MS = 180_000;
const STATUS_TIMEOUT_MS = 8_000;

interface SignInStatus {
  readonly signedIn: boolean;
  readonly email?: string;
}

/** What `agy login` and `agy login --status` say about who is signed in. */
function parseLoginStatus(output: string, code: number): SignInStatus {
  if (code !== 0) return { signedIn: false };
  const email = /Signed in as\s+([^\s()]+)/i.exec(output)?.[1];
  return { signedIn: true, ...(email ? { email } : {}) };
}

function findOAuthUrl(text: string): string | undefined {
  return /https:\/\/accounts\.google\.com\/[^\s"'<>]+/i.exec(text)?.[0];
}

export async function signInStatus(account: Account, cli: AgyCli): Promise<SignInStatus> {
  const options = { env: account.environment(), timeoutMs: STATUS_TIMEOUT_MS };
  const { stdout, stderr, code } = await cli.run(["login", "--status"], options);
  return parseLoginStatus(`${stdout}\n${stderr}`, code);
}

/** `agy login --no-browser`: it prints a URL, reads the code Google shows there, and ends. */
class LoginProgram {
  readonly url: Promise<string | undefined>;
  readonly ended: Promise<number>;
  readonly #child: ChildProcess;
  #output = "";

  constructor(binary: string, env: NodeJS.ProcessEnv) {
    this.#child = spawn(binary, ["login", "--no-browser"], { env, stdio: "pipe", windowsHide: true });
    this.ended = new Promise((resolve) => {
      this.#child.on("error", (error) => {
        this.#output += error.message;
        resolve(1);
      });
      this.#child.on("close", (code) => resolve(code ?? 1));
    });
    this.url = new Promise((resolve) => {
      for (const stream of [this.#child.stdout, this.#child.stderr])
        stream?.setEncoding("utf8").on("data", (chunk: string) => {
          this.#output += chunk;
          const url = findOAuthUrl(this.#output);
          if (url) resolve(url);
        });
      void this.ended.then(() => resolve(undefined));
    });
    // It may end before it reads the code; an error on its input must not become one of Pi.
    this.#child.stdin?.on("error", () => undefined);
  }

  get output(): string {
    return this.#output;
  }

  get lastWords(): string {
    return this.#output.trim().split(/\r?\n/).slice(-4).join(" ");
  }

  submit(code: string): void {
    this.#child.stdin?.end(`${code}\n`);
  }

  end(): void {
    endChild(this.#child);
  }
}

/** The part of Pi's login dialog a sign-in uses. */
interface SignInDialog {
  readonly signal?: AbortSignal;
  showUrl(url: string): void;
  askCode(): Promise<string | undefined>;
}

const CANCELLED = "Login cancelled";

export function checkLogin(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error(CANCELLED);
}

/** Signs an account in to Google in its own home. Throws what went wrong, or that the user cancelled. */
export async function signIn(account: Account, cli: AgyCli, dialog: SignInDialog): Promise<SignInStatus> {
  checkLogin(dialog.signal);
  account.prepare();
  let program: LoginProgram;
  try {
    program = new LoginProgram(cli.binary, account.environment());
  } catch (error) {
    throw new Error(`Failed to launch agy login: ${errorMessage(error)}`);
  }
  const cancelled = Promise.withResolvers<undefined>();
  const cancel = (): void => cancelled.resolve(undefined);
  dialog.signal?.addEventListener("abort", cancel, { once: true });
  try {
    const url = await within(URL_TIMEOUT_MS, Promise.race([program.url, cancelled.promise]));
    checkLogin(dialog.signal);
    if (!url) throw new Error(program.output.trim() || "agy login --no-browser did not print a sign-in URL");
    dialog.showUrl(url);
    checkLogin(dialog.signal);
    const input = await Promise.race([cancelled.promise, program.ended, dialog.askCode()]);
    checkLogin(dialog.signal);
    if (typeof input === "number") throw new Error(`agy login exited with code ${input} before receiving the code`);
    const code = input?.trim();
    if (!code) throw new Error(CANCELLED);
    program.submit(code);
    const exit = await within(FINISH_TIMEOUT_MS, Promise.race([program.ended, cancelled.promise]));
    checkLogin(dialog.signal);
    if (exit !== 0) throw new Error(program.lastWords || `agy login exited with code ${exit ?? "?"}`);
    const status = parseLoginStatus(program.output, 0);
    return status.email ? status : await signInStatus(account, cli);
  } finally {
    dialog.signal?.removeEventListener("abort", cancel);
    program.end();
  }
}

/** Ends an account's Google sign-in on this computer, also where `agy logout` finds nothing to clear or trips over a keyring. */
export async function signOut(account: Account, cli: AgyCli): Promise<void> {
  await cli.run(["logout"], { env: account.environment() });
  for (const file of [join(account.geminiDir, "antigravity-unified-session"), account.tokenFile])
    rmSync(file, { force: true });
}
