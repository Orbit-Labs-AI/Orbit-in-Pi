import { errorMessage } from "../kit/text.ts";
import { Timer } from "../system/timer.ts";
import { redactSecrets } from "../text/redact.ts";
import { asString, finiteNumber, plainObject } from "../values.ts";

const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const MAX_KEPT_ERRORS = 16 * 1024;

interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface RequestOptions {
  readonly timeoutMs?: number;
  readonly onLateAnswer?: () => void;
}

interface SessionOptions {
  send(frame: string): void;
  onRequest(method: string, params: unknown, signal: AbortSignal): Promise<unknown>;
  onNotification(method: string, params: unknown): void;
  /** One frame grew beyond the limit; the session is over. */
  onOverflow(detail: string): void;
  readonly maxFrameBytes?: number;
}

interface PendingRequest {
  readonly method: string;
  readonly timer: Timer;
  resolve(value: unknown): void;
  reject(error: Error): void;
}

export class JsonRpcTimeoutError extends Error {
  constructor(method: string, timeoutMs: number) {
    super(`ACP request timed out after ${timeoutMs}ms: ${method}`);
  }
}

export class JsonRpcResponseError extends Error {
  readonly code: number;
  /** AGY's own words, which it may put into `data.message`. */
  readonly detail: string;

  constructor({ code, message, data }: RpcError) {
    super(message);
    this.code = code;
    this.detail = asString(plainObject(data)?.message) || message;
  }
}

/** A line as a message. What programs AGY starts print on its output can stand before one without a line break. */
function parseMessage(line: string): Record<string, unknown> | undefined {
  for (const start of [0, line.indexOf('{"jsonrpc"')]) {
    if (start < 0) continue;
    try {
      return plainObject(JSON.parse(line.slice(start)));
    } catch {
      // Something else, with or without a message behind it.
    }
  }
  return undefined;
}

export class ErrorTail {
  #text = "";

  push(chunk: string): void {
    this.#text = (this.#text + chunk).slice(-MAX_KEPT_ERRORS);
  }

  last(length: number): string {
    return redactSecrets(this.#text.slice(-length)).trim();
  }
}

/** JSON-RPC 2.0 over lines of text: requests with their answers, and what the other side asks and tells. */
export class JsonRpcSession {
  readonly #options: SessionOptions;
  readonly #pending = new Map<number, PendingRequest>();
  readonly #incoming = new Map<unknown, AbortController>();
  readonly #late = new Map<number, () => void>();
  #nextId = 1;
  #ended = false;
  #line = "";
  #lineBytes = 0;

  constructor(options: SessionOptions) {
    this.#options = options;
  }

  /** Takes a piece of the output, which can end anywhere in a line. */
  feed(chunk: string): void {
    const parts = chunk.split("\n");
    for (const [index, part] of parts.entries()) {
      if (this.#ended) return;
      this.#lineBytes += Buffer.byteLength(part);
      const limit = this.#options.maxFrameBytes ?? MAX_FRAME_BYTES;
      if (this.#lineBytes > limit) {
        const detail = `${this.#lineBytes} bytes in one frame (cap ${limit})`;
        this.end(`stdout frame overflow: ${detail}`);
        this.#options.onOverflow(detail);
        return;
      }
      this.#line += part;
      if (index === parts.length - 1) return;
      const line = this.#line.trim();
      this.#line = "";
      this.#lineBytes = 0;
      const message = line ? parseMessage(line) : undefined;
      if (message) this.#handle(message);
    }
  }

  request(method: string, params: unknown = {}, options: RequestOptions = {}): Promise<unknown> {
    if (this.#ended) return Promise.reject(new Error(`connection aborted (request: ${method})`));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = new Timer();
      this.#pending.set(id, { method, timer, resolve, reject });
      const { timeoutMs = 0, onLateAnswer } = options;
      if (timeoutMs > 0)
        timer.after(timeoutMs, () => {
          this.#pending.delete(id);
          if (onLateAnswer) this.#late.set(id, onLateAnswer);
          reject(new JsonRpcTimeoutError(method, timeoutMs));
        });
      try {
        this.#send({ id, method, params });
      } catch (error) {
        this.#take(id)?.reject(new Error(errorMessage(error)));
      }
    });
  }

  notify(method: string, params: unknown = {}): void {
    if (!this.#ended) this.#send({ method, params });
  }

  end(reason: string): void {
    this.#ended = true;
    for (const request of this.#incoming.values()) request.abort();
    this.#incoming.clear();
    for (const [id, { method }] of this.#pending) this.#take(id)?.reject(new Error(`${reason} (request: ${method})`));
  }

  #send(message: object): void {
    this.#options.send(JSON.stringify({ jsonrpc: "2.0", ...message }));
  }

  #take(id: number): PendingRequest | undefined {
    const pending = this.#pending.get(id);
    this.#pending.delete(id);
    pending?.timer.stop();
    return pending;
  }

  #handle(message: Record<string, unknown>): void {
    const { id } = message;
    const method = asString(message.method);
    if (method === undefined) {
      this.#answered(Number(id), message);
      return;
    }
    if (id !== undefined && id !== null) {
      if ((typeof id === "string" || Number.isSafeInteger(id)) && !this.#incoming.has(id))
        void this.#answer(id, method, message.params);
      return;
    }
    if (method === "$/cancel_request") {
      this.#incoming.get(plainObject(message.params)?.requestId)?.abort();
      return;
    }
    try {
      this.#options.onNotification(method, message.params);
    } catch {
      // An error over one notification must not cost the ones after it.
    }
  }

  #answered(id: number, { error, result }: Record<string, unknown>): void {
    const pending = this.#take(id);
    if (!pending) {
      this.#late.get(id)?.();
      this.#late.delete(id);
      return;
    }
    const failure = plainObject(error);
    if (!failure) {
      pending.resolve(result);
      return;
    }
    const [code, message] = [finiteNumber(failure.code) ?? 0, asString(failure.message) ?? "unknown error"];
    pending.reject(new JsonRpcResponseError({ code, message, data: failure.data }));
  }

  async #answer(id: unknown, method: string, params: unknown): Promise<void> {
    const active = new AbortController();
    this.#incoming.set(id, active);
    let reply: object;
    try {
      const result = await this.#options.onRequest(method, params, active.signal);
      reply = { result: result ?? {} };
    } catch (error) {
      const code = error instanceof JsonRpcResponseError ? error.code : -32000;
      reply = { error: { code, message: redactSecrets(errorMessage(error)) } };
    } finally {
      this.#incoming.delete(id);
    }
    if (!this.#ended) this.#send({ id, ...reply });
  }
}
