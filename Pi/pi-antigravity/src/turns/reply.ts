import type {
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  JsonObject,
  Model,
  TextContent,
  ThinkingContent,
  ToolCall,
} from "@earendil-works/pi-ai";
import type { BridgeToolCall } from "../acp/turn-types.ts";
import { USAGE_MARKER, type UsageMarker } from "../kit/metrics/contract.ts";
import { MESSAGE_REF, type AgyMessageRef } from "../sessions/fork.ts";
import { ASKS, emptyMessage, noUsage } from "./message.ts";
import type { ProviderTiming } from "./usage-summary.ts";

/** Pi stores the extra fields with the message, and other providers ignore them. */
interface AgyMessage extends AssistantMessage {
  orbitUsage: UsageMarker;
  providerTiming?: ProviderTiming;
  providerThinkingLevel?: string;
  [MESSAGE_REF]?: AgyMessageRef;
  [ASKS]?: string;
}

type Bill = Pick<AgyMessage, "usage"> &
  Partial<Pick<AgyMessage, "durationMs" | "responseModel" | "providerTiming" | "orbitUsage">>;

type Written = TextContent | ThinkingContent;

function extend(block: Written, delta: string, signature: string | undefined): void {
  if (block.type === "text") {
    block.text += delta;
    if (signature) block.textSignature = signature;
  } else {
    block.thinking += delta;
    if (signature) block.thinkingSignature = signature;
  }
}

/** A reply of Pi while it is written: the message, and the stream that tells Pi of every piece of it. */
export class Reply {
  readonly model: Model<Api>;
  readonly message: AgyMessage;
  readonly #stream: AssistantMessageEventStream;
  #started = false;
  #over = false;
  #open: { readonly index: number; readonly block: Written } | undefined;

  constructor(stream: AssistantMessageEventStream, model: Model<Api>) {
    this.#stream = stream;
    this.model = model;
    this.message = { ...emptyMessage(model), orbitUsage: { contract: USAGE_MARKER, kind: "exact" } };
  }

  get isOver(): boolean {
    return this.#over;
  }

  get hasText(): boolean {
    return this.message.content.some((block) => block.type === "text" && block.text.trim() !== "");
  }

  start(): void {
    if (this.#started) return;
    this.#started = true;
    this.#stream.push({ type: "start", partial: this.message });
  }

  write(kind: Written["type"], delta: string, signature?: string): void {
    if (!delta && !signature) return;
    const { index, block } = this.#block(kind);
    extend(block, delta, signature);
    if (delta) this.#stream.push({ type: `${kind}_delta`, contentIndex: index, delta, partial: this.message });
  }

  /** What is written next stands apart. */
  closeBlock(): void {
    if (!this.#open) return;
    const { index: contentIndex, block } = this.#open;
    this.#open = undefined;
    const content = block.type === "text" ? block.text : block.thinking;
    this.#stream.push({ type: `${block.type}_end`, contentIndex, content, partial: this.message });
  }

  bill(bill: Bill): void {
    Object.assign(this.message, bill);
  }

  /** Without a bill yet: only how full the context is, so that Pi's meter goes on; never billed. */
  occupy(tokens: number): void {
    const { usage } = this.message;
    if (tokens <= 0 || usage.input + usage.output + usage.cacheRead + usage.cacheWrite) return;
    this.bill({
      usage: { ...noUsage(), input: tokens, totalTokens: tokens },
      orbitUsage: { contract: USAGE_MARKER, kind: "synthetic" },
    });
  }

  /** Names the message of AGY's that this is, where a fork of the session can branch its conversation. */
  comesFrom(ref: AgyMessageRef): void {
    this.message[MESSAGE_REF] = ref;
  }

  /** It leaves a question of this conversation open: what the user says next is the answer. */
  asksIn(conversationId: string): void {
    this.message[ASKS] = conversationId;
  }

  /** The level AGY applied, which can be lower than the one Pi asked for. */
  thinksAt(level: string): void {
    this.message.providerThinkingLevel = level;
  }

  callTools(calls: readonly BridgeToolCall[]): void {
    this.closeBlock();
    this.start();
    for (const { callId, toolName, args } of calls) {
      const toolCall: ToolCall = { type: "toolCall", id: callId, name: toolName, arguments: args as JsonObject };
      const contentIndex = this.message.content.push(toolCall) - 1;
      this.#stream.push({ type: "toolcall_start", contentIndex, partial: this.message });
      this.#stream.push({
        type: "toolcall_delta",
        contentIndex,
        delta: JSON.stringify(args),
        partial: this.message,
      });
      this.#stream.push({ type: "toolcall_end", contentIndex, toolCall, partial: this.message });
    }
    this.#done("toolUse");
  }

  finish(reason: "stop" | "length"): void {
    this.closeBlock();
    this.start();
    this.#done(reason);
  }

  abort(errorMessage = "Operation aborted"): void {
    this.fail("aborted", errorMessage);
  }

  fail(reason: "error" | "aborted", errorMessage: string): void {
    if (this.#over) return;
    this.closeBlock();
    this.message.stopReason = reason;
    this.message.errorMessage = errorMessage;
    this.#stream.push({ type: "error", reason, error: this.message });
    this.#end();
  }

  #done(reason: "stop" | "length" | "toolUse"): void {
    this.message.stopReason = reason;
    this.#stream.push({ type: "done", reason, message: this.message });
    this.#end();
  }

  #end(): void {
    this.#over = true;
    this.#stream.end();
  }

  #block(kind: Written["type"]): { readonly index: number; readonly block: Written } {
    if (this.#open?.block.type === kind) return this.#open;
    this.closeBlock();
    this.start();
    const block: Written = kind === "text" ? { type: "text", text: "" } : { type: "thinking", thinking: "" };
    const index = this.message.content.push(block) - 1;
    this.#stream.push({ type: `${kind}_start`, contentIndex: index, partial: this.message });
    this.#open = { index, block };
    return this.#open;
  }
}
