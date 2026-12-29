import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { McpToolResult, TurnHandle } from "../acp/turn-types.ts";
import { IDENTITY } from "../identity.ts";
import { errorMessage } from "../kit/text.ts";
import { sweepSavedTexts } from "../state/saved-texts.ts";
import { Timer } from "../system/timer.ts";
import { asRecord, asString, trimmedString } from "../values.ts";
import { Exchange, PROTOCOL_VERSION, type RpcRequest } from "./http.ts";
import { ParkedCalls, type ToolRequest } from "./parked-calls.ts";
import { fitToolResult, type Steer } from "./results.ts";
import { SessionRoutes } from "./routes.ts";
import { CODEMODE } from "./tools.ts";
import { PARK_TIMEOUT_MS, SESSION_HEADER, TOKEN_HEADER, type BridgeTools, type McpEndpointInfo } from "./types.ts";

/** How often AGY hears that a tool still runs. */
const PROGRESS_MS = 10_000;

interface BridgeOptions {
  readonly progressMs?: number;
  readonly parkTimeoutMs?: number;
  readonly savedTextsDir?: string;
}

interface Running {
  readonly server: Server;
  readonly endpoint: McpEndpointInfo;
}

type Answered = Required<RpcRequest>;

/** Pi's tools for AGY: an MCP server on this machine alone. A call waits until Pi's next request brings its result. */
export class McpBridge {
  readonly #options: BridgeOptions;
  readonly #token = randomBytes(24).toString("hex");
  readonly #routes = new SessionRoutes();
  readonly #calls: ParkedCalls;
  #running: Promise<Running> | undefined;
  #isClosed = false;
  #endpoint: McpEndpointInfo | undefined;

  constructor(options: BridgeOptions = {}) {
    this.#options = options;
    this.#calls = new ParkedCalls(options.parkTimeoutMs ?? PARK_TIMEOUT_MS, (call, reason) =>
      this.#endAbandoned(call, reason),
    );
  }

  get endpoint(): McpEndpointInfo | undefined {
    return this.#endpoint;
  }

  async start(): Promise<McpEndpointInfo> {
    if (this.#isClosed) throw new Error("MCP bridge is closed");
    this.#running ??= this.#listen();
    const running = this.#running;
    try {
      const { endpoint } = await running;
      if (this.#running !== running) throw new Error("MCP bridge closed during startup");
      this.#endpoint = endpoint;
      return endpoint;
    } catch (error) {
      if (this.#running === running) this.#running = undefined;
      throw error;
    }
  }

  /** Starts it when needed; null when it cannot, and AGY then runs without Pi's tools. */
  ready(): Promise<McpEndpointInfo | null> {
    return this.start().catch(() => null);
  }

  setSessionTools(piSessionId: string, tools: BridgeTools): void {
    this.#routes.setTools(piSessionId, tools);
  }

  forgetSession(piSessionId: string): void {
    this.#routes.forget(piSessionId);
  }

  bindTurn(piSessionId: string, turn: TurnHandle | undefined): void {
    this.#routes.setTurn(piSessionId, turn);
  }

  setAsideFork(agySessionId: string, running: boolean): void {
    this.#routes.setFork(agySessionId, running);
  }

  /** Answers a call with Pi's result, and with what the user said while the tool ran. False when it waits no more. */
  resolveToolResult(callId: string, result: McpToolResult, steer?: Steer): boolean {
    if (!this.#calls.ids().includes(callId)) return false;
    const folder = this.#options.savedTextsDir;
    return this.#calls.resolve(
      callId,
      fitToolResult(result, { callId, ...(steer ? { steer } : {}), ...(folder ? { folder } : {}) }),
    );
  }

  pendingCallIds(piSessionId?: string): string[] {
    return this.#calls.ids(piSessionId);
  }

  failPendingCalls(reason: string, piSessionId?: string): void {
    this.#calls.fail(reason, piSessionId);
  }

  /** For good: a warm-up that comes later must not open a server nobody closes. */
  async close(): Promise<void> {
    this.#isClosed = true;
    const running = this.#running;
    this.#running = undefined;
    this.#endpoint = undefined;
    this.#calls.fail("MCP bridge closed");
    this.#routes.clearTurns();
    sweepSavedTexts(this.#options.savedTextsDir);
    const server = await running?.then(
      (open) => open.server,
      () => undefined,
    );
    await new Promise<void>((resolve) => {
      if (server) server.close(() => resolve());
      else resolve();
    });
  }

  async #listen(): Promise<Running> {
    sweepSavedTexts(this.#options.savedTextsDir);
    const server = createServer((request, response) => {
      const exchange = new Exchange(request, response);
      void this.#serve(exchange).catch(() => exchange.fail(500, -32603, "Internal bridge error"));
    });
    // A build or a test run takes longer than the five minutes Node gives a request.
    server.requestTimeout = 0;
    server.timeout = 0;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    // SAFETY: a server that listens on a port has an address with one.
    const { port } = server.address() as AddressInfo;
    return { server, endpoint: { port, url: `http://127.0.0.1:${port}/mcp`, token: this.#token } };
  }

  async #serve(exchange: Exchange): Promise<void> {
    if (exchange.path !== "/mcp") return exchange.json(404, { error: "Not found" });
    if (!exchange.hasSecret(TOKEN_HEADER, this.#token))
      return exchange.json(403, { error: "Forbidden: invalid bridge token" });
    if (exchange.method === "DELETE") return exchange.end(200);
    if (exchange.method !== "POST") return exchange.end(405, { Allow: "POST, DELETE" });
    const request = await exchange.readRpc();
    if (!request) return undefined;
    const { id, method, params } = request;
    if (id === undefined) return exchange.end(202);
    return this.#answer(exchange, { id, method, params });
  }

  #answer(exchange: Exchange, request: Answered): void | Promise<void> {
    const { id, method, params } = request;
    if (method === "initialize") {
      const protocolVersion = trimmedString(params.protocolVersion) ?? PROTOCOL_VERSION;
      const serverInfo = { name: IDENTITY.dataDir, version: IDENTITY.version };
      const capabilities = { tools: { listChanged: false } };
      return exchange.result(id, { protocolVersion, capabilities, serverInfo }, protocolVersion);
    }
    if (method === "ping") return exchange.result(id, {});
    if (method === "tools/list") {
      const session = this.#routes.forListing(this.#sessionNamed(exchange));
      return exchange.result(id, { tools: this.#routes.tools(session)?.definitions ?? [] });
    }
    if (method === "tools/call") return this.#call(exchange, request);
    return exchange.fail(200, -32601, `Method not found: ${method}`, id);
  }

  #sessionNamed(exchange: Exchange): string | undefined {
    return trimmedString(exchange.header(SESSION_HEADER));
  }

  /** What to run where, or why the call is refused. */
  #admit(exchange: Exchange, params: Record<string, unknown>): ToolRequest | string {
    const toolName = trimmedString(params.name);
    if (!toolName) return "Error: missing tool name";
    const piSessionId = this.#routes.forCall(this.#sessionNamed(exchange), asRecord(params._meta));
    const tools = this.#routes.tools(piSessionId);
    if (piSessionId === undefined || !tools) return "Error: no Pi tools are exposed to this Antigravity conversation";
    if (!tools.definitions.some(({ name }) => name === toolName))
      return tools.throughCodemode
        ? `Direct tool "${toolName}" is disabled in strict codemode-only mode. Call "${CODEMODE}" and invoke tools.${toolName}(...) inside your JavaScript script instead.`
        : `Tool "${toolName}" is not active or not exposed in this Pi session.`;
    const turn = this.#routes.turn(piSessionId);
    if (!turn) return "Error: no active Antigravity turn bound to execute Pi tool";
    return { piSessionId, turn, toolName, args: asRecord(params.arguments) };
  }

  async #call(exchange: Exchange, { id, params }: Answered): Promise<void> {
    const request = this.#admit(exchange, params);
    if (typeof request === "string") return exchange.toolError(id, request);
    const progress = this.#reportProgress(exchange, request.toolName, asRecord(params._meta).progressToken);
    const { result, hangUp } = this.#calls.park(request);
    const answered = exchange.onHangUp(hangUp);
    try {
      exchange.toolResult(id, await result);
    } catch (error) {
      exchange.toolError(id, `Error: ${errorMessage(error)}`);
    } finally {
      answered();
      progress.stop();
    }
  }

  /** While the tool runs AGY hears of it, when it asked for that; without a sign of life it would give the call up. */
  #reportProgress(exchange: Exchange, toolName: string, progressToken: unknown): Timer {
    const timer = new Timer();
    if (!exchange.acceptsEvents || (typeof progressToken !== "number" && asString(progressToken) === undefined))
      return timer;
    exchange.openStream();
    let progress = 0;
    timer.every(this.#options.progressMs ?? PROGRESS_MS, () => {
      const params = { progressToken, progress: ++progress, message: `Pi executing ${toolName}...` };
      exchange.event({ jsonrpc: "2.0", method: "notifications/progress", params });
    });
    return timer;
  }

  /** AGY gave a call up that Pi still runs. Its turn ends with it, or AGY would go on calling tools nobody answers. */
  #endAbandoned({ piSessionId, turn }: ToolRequest, reason: string): void {
    if (this.#routes.turn(piSessionId) === turn) this.#routes.setTurn(piSessionId, undefined);
    this.#calls.fail(reason, piSessionId, turn);
    void turn.cancel().catch(() => undefined);
  }
}
