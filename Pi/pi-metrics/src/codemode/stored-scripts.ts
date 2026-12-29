import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { ENTRY } from "../contract/entries.ts";
import { isRecord } from "../kit/json.ts";
import { readSummary, type ScriptSummary } from "./script-run.ts";

/** A call id belongs to one reply. Older traces may stand on either side of the result. */
export class StoredScripts {
  readonly #byReply = new Map<string, Map<string, ScriptSummary>>();
  readonly #results = new Map<string, string>();
  #reply = "";

  /** Off the branch only what names its reply counts. */
  read(entry: SessionEntry, isOnBranch = true): void {
    if (!isOnBranch && !(entry.type === "custom" && entry.customType === ENTRY.request)) return;
    if (entry.type === "message") {
      const { message, id } = entry;
      if (message.role === "assistant" || message.role === "user") this.#reply = id;
      if (message.role === "toolResult" && message.toolName === "codemode") {
        this.#results.set(id, this.#reply);
        // Some old results have no parent reply. A trace before such a result was consumed by it.
        if (!this.#reply) {
          const summary = this.#byReply.get("")?.get(message.toolCallId);
          if (summary) {
            this.#add(id, summary);
            this.#byReply.get("")?.delete(message.toolCallId);
          }
          this.#results.set(id, id);
        }
      }
      return;
    }
    if (entry.type !== "custom" || !isRecord(entry.data)) return;
    const { customType, data } = entry;
    if (customType === ENTRY.request && typeof data.reply === "string" && Array.isArray(data.scripts)) {
      for (const script of data.scripts) this.#add(data.reply, readSummary(script));
    } else if (customType === ENTRY.trace && data.kind === "codemode_summary") {
      this.#add(this.#reply, readSummary(data, true));
    }
  }

  get(entryId: string, callId: string): ScriptSummary | undefined {
    const reply = this.#results.get(entryId);
    return reply ? this.#byReply.get(reply)?.get(callId) : undefined;
  }

  #add(reply: string, summary: ScriptSummary | undefined): void {
    if (!summary) return;
    const calls = this.#byReply.get(reply) ?? new Map<string, ScriptSummary>();
    calls.set(summary.callId, summary);
    this.#byReply.set(reply, calls);
  }
}
