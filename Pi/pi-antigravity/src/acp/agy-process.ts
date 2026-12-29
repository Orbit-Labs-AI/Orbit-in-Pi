import { spawn, type ChildProcess } from "node:child_process";
import { errorMessage } from "../kit/text.ts";
import { endChild } from "../system/processes.ts";
import { redactSecrets } from "../text/redact.ts";
import { ErrorTail, JsonRpcSession, type RequestOptions } from "./jsonrpc.ts";

export interface ProcessCommand {
  readonly binary: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
}

interface ProcessHandlers {
  onRequest(method: string, params: unknown, signal: AbortSignal): Promise<unknown>;
  onNotification(method: string, params: unknown): void;
  onEnd(reason: string): void;
}

/** One `agy acp` process with the JSON-RPC session over its pipes. Whatever ends one of them ends both. */
export class AgyProcess {
  /** Resolves when the program is gone, with all it started. */
  readonly exited: Promise<void>;
  readonly #child: ChildProcess;
  readonly #rpc: JsonRpcSession;
  readonly #handlers: ProcessHandlers;
  readonly #errors = new ErrorTail();
  #ended = false;
  #ending: Promise<void> = Promise.resolve();

  constructor({ binary, args, cwd, env }: ProcessCommand, handlers: ProcessHandlers) {
    this.#handlers = handlers;
    // A group of its own, so that what agy starts ends with it.
    this.#child = spawn(binary, [...args], {
      cwd,
      env,
      stdio: "pipe",
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    this.#rpc = new JsonRpcSession({
      send: (frame) => this.#write(frame),
      onRequest: (method, params, signal) => handlers.onRequest(method, params, signal),
      onNotification: (method, params) => handlers.onNotification(method, params),
      onOverflow: (detail) => this.end(`stdout frame overflow: ${detail}`, true),
    });
    this.#child.stdout?.setEncoding("utf8").on("data", (chunk: string) => this.#rpc.feed(chunk));
    this.#child.stderr?.setEncoding("utf8").on("data", (chunk: string) => this.#errors.push(chunk));
    this.#child.stdin?.on("error", (error) => this.end(`stdin error: ${redactSecrets(error.message)}`));
    this.exited = new Promise((resolve) => {
      const isOver = (reason: string): void => {
        this.end(reason);
        void this.#ending.then(resolve);
      };
      this.#child.on("error", (error) => isOver(redactSecrets(error.message)));
      this.#child.on("exit", (code, signal) => {
        const how = signal ? `signal ${signal}` : code === null ? "" : `code ${code}`;
        isOver([how, this.#errors.last(2_048) || "process exited"].filter(Boolean).join(": "));
      });
    });
  }

  get alive(): boolean {
    return !this.#ended;
  }

  get pid(): number | undefined {
    return this.#child.pid;
  }

  request(method: string, params: unknown, options?: RequestOptions): Promise<unknown> {
    return this.#rpc.request(method, params, options);
  }

  notify(method: string, params: unknown): void {
    this.#rpc.notify(method, params);
  }

  /** Ends the program, and fails every request that waits; `now` when it does not listen any more. */
  end(reason: string, now = false): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#handlers.onEnd(reason);
    this.#rpc.end(`ACP connection exited: ${reason}`);
    this.#ending = endChild(this.#child, { group: true, now });
  }

  #write(frame: string): void {
    const { stdin } = this.#child;
    if (!stdin?.writable) {
      this.end("ACP connection closed");
      return;
    }
    try {
      stdin.write(`${frame}\n`);
    } catch (error) {
      this.end(`ACP write failed: ${redactSecrets(errorMessage(error))}`);
    }
  }
}
