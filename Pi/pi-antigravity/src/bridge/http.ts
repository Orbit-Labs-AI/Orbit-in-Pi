import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { McpToolResult } from "../acp/turn-types.ts";
import { errorMessage } from "../kit/text.ts";
import { asRecord, asString, plainObject } from "../values.ts";

export const PROTOCOL_VERSION = "2025-11-25";
const MAX_BODY_BYTES = 2 * 1024 * 1024;

type RpcId = string | number | null;

export interface RpcRequest {
  /** Missing for a notification, which gets no answer. */
  readonly id?: RpcId;
  readonly method: string;
  readonly params: Record<string, unknown>;
}

class TooLarge extends Error {}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new TooLarge("Request body exceeds maximum size");
  return Buffer.concat(chunks).toString("utf8");
}

/** One HTTP request from AGY, and its answer: JSON, or a stream of events while a tool runs. */
export class Exchange {
  readonly protocolVersion: string;
  readonly #request: IncomingMessage;
  readonly #response: ServerResponse;
  #streaming = false;

  constructor(request: IncomingMessage, response: ServerResponse) {
    this.#request = request;
    this.#response = response;
    this.protocolVersion = this.header("mcp-protocol-version") || PROTOCOL_VERSION;
  }

  get method(): string {
    return (this.#request.method ?? "GET").toUpperCase();
  }

  get path(): string {
    return (this.#request.url ?? "/").replace(/[?#].*$/, "");
  }

  get acceptsEvents(): boolean {
    return this.header("accept")?.includes("text/event-stream") === true;
  }

  header(name: string): string | undefined {
    const value = this.#request.headers[name];
    return Array.isArray(value) ? value[0] : value;
  }

  /** Compares a secret without telling through the time it takes how much of it was right. */
  hasSecret(header: string, expected: string): boolean {
    const [given, wanted] = [Buffer.from(this.header(header) ?? ""), Buffer.from(expected)];
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  }

  async readRpc(): Promise<RpcRequest | undefined> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readBody(this.#request));
    } catch (error) {
      const message = error instanceof SyntaxError ? "Parse error: invalid JSON" : errorMessage(error);
      this.fail(error instanceof TooLarge ? 413 : 400, -32700, message);
      return undefined;
    }
    const request = plainObject(parsed);
    if (!request) {
      this.fail(400, -32600, "Invalid JSON-RPC request object");
      return undefined;
    }
    return {
      ...(request.id === undefined ? {} : { id: request.id as RpcId }),
      method: asString(request.method) ?? "",
      params: asRecord(request.params),
    };
  }

  end(status: number, headers: Record<string, string> = {}): void {
    this.#response.writeHead(status, { ...headers, "MCP-Protocol-Version": this.protocolVersion }).end();
  }

  json(status: number, payload: object, protocolVersion = this.protocolVersion): void {
    if (this.#response.writableEnded) return;
    const body = JSON.stringify(payload);
    const headers = {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(body),
      "Cache-Control": "no-store",
      "MCP-Protocol-Version": protocolVersion,
    };
    this.#response.writeHead(status, headers).end(body);
  }

  fail(status: number, code: number, message: string, id: RpcId = null): void {
    if (this.#response.headersSent) this.#response.end();
    else this.json(status, { jsonrpc: "2.0", id, error: { code, message } });
  }

  result(id: RpcId, result: object, protocolVersion?: string): void {
    const payload = { jsonrpc: "2.0", id, result };
    if (!this.#streaming) {
      this.json(200, payload, protocolVersion);
      return;
    }
    this.event(payload);
    this.#response.end();
  }

  /** The result of a tool; one without output says so. */
  toolResult(id: RpcId, { content, isError = false }: McpToolResult): void {
    this.result(id, { content: content.length ? content : [{ type: "text", text: "(empty tool output)" }], isError });
  }

  toolError(id: RpcId, text: string): void {
    this.toolResult(id, { content: [{ type: "text", text }], isError: true });
  }

  /** Starts a stream of events; the headers go at once, so that AGY sees the call is taken. */
  openStream(): void {
    this.#streaming = true;
    this.#response.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "MCP-Protocol-Version": this.protocolVersion,
    });
    this.#response.flushHeaders();
  }

  event(payload: object): void {
    if (!this.#response.writableEnded && !this.#response.destroyed)
      this.#response.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
  }

  /** Runs when AGY hangs up before it got its answer; the returned function ends that. */
  onHangUp(run: () => void): () => void {
    const closed = (): void => {
      if (!this.#response.writableEnded) run();
    };
    this.#response.once("close", closed);
    return () => this.#response.off("close", closed);
  }
}
