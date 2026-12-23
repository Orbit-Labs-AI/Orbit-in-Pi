import { randomUUID } from "node:crypto";
import type { McpToolResult, TurnHandle } from "../acp/turn-types.ts";
import { Timer } from "../system/timer.ts";

export interface ToolRequest {
  readonly piSessionId: string;
  readonly turn: TurnHandle;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
}

interface ParkedCall extends ToolRequest {
  readonly timer: Timer;
  resolve(result: McpToolResult): void;
  reject(error: Error): void;
}

/** Tool calls AGY waits for while Pi runs them. Each is answered exactly once: by Pi, by a limit, or by the end of its turn. */
export class ParkedCalls {
  readonly #calls = new Map<string, ParkedCall>();
  readonly #timeoutMs: number;
  /** Called when a call ended without Pi's answer although its turn goes on. */
  readonly #onAbandoned: (request: ToolRequest, reason: string) => void;

  constructor(timeoutMs: number, onAbandoned: (request: ToolRequest, reason: string) => void) {
    this.#timeoutMs = timeoutMs;
    this.#onAbandoned = onAbandoned;
  }

  /** Hands a call to its turn. The result is what Pi answers; `hangUp` tells that AGY does not wait any more. */
  park(request: ToolRequest): { result: Promise<McpToolResult>; hangUp: () => void } {
    const callId = `bridge_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const { toolName, args, turn } = request;
    const timer = new Timer();
    const result = new Promise<McpToolResult>((resolve, reject) => {
      this.#calls.set(callId, { ...request, timer, resolve, reject });
    });
    if (this.#timeoutMs > 0)
      timer.after(this.#timeoutMs, () =>
        this.#abandon(callId, `Pi tool "${toolName}" timed out after ${Math.round(this.#timeoutMs / 1000)}s`),
      );
    turn.pushBridgeCall({
      callId,
      toolName,
      args,
      reject: (error) => this.#take(callId)?.reject(error),
    });
    return { result, hangUp: () => this.#abandon(callId, "MCP client disconnected") };
  }

  resolve(callId: string, result: McpToolResult): boolean {
    const call = this.#take(callId);
    call?.resolve(result);
    return call !== undefined;
  }

  ids(piSessionId?: string): string[] {
    return [...this.#calls].flatMap(([id, call]) =>
      piSessionId === undefined || call.piSessionId === piSessionId ? [id] : [],
    );
  }

  fail(reason: string, piSessionId?: string, turn?: TurnHandle): void {
    for (const id of this.ids(piSessionId))
      if (!turn || this.#calls.get(id)?.turn === turn) this.#take(id)?.reject(new Error(reason));
  }

  #abandon(callId: string, reason: string): void {
    const call = this.#take(callId);
    if (!call) return;
    call.reject(new Error(reason));
    // After the answer is written: ending the turn closes the connection it goes over.
    queueMicrotask(() => this.#onAbandoned(call, reason));
  }

  #take(callId: string): ParkedCall | undefined {
    const call = this.#calls.get(callId);
    if (!call) return undefined;
    this.#calls.delete(callId);
    call.timer.stop();
    call.turn.noteUnparked();
    return call;
  }
}
