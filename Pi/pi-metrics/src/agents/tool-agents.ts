import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { isToolCallId, MODE_LABELS, modeOf, type AgentMode } from "../contract/observation.ts";
import { isRecord } from "../kit/json.ts";
import { hasUsage, sameTotals, type Totals } from "../usage/totals.ts";
import type { ChildSessions } from "./child-sessions.ts";
import { delegatedChildren, readChildren, type Delegation, type StoredChildren } from "./stored-children.ts";
import { childrenIn, label, mayHoldAgents, type ToolChild } from "./tool-children.ts";

/** Providers use a tool call's id again, even for the next reply, so a call is known by its reply too. */
export const callKey = (reply: string | undefined, toolCallId: string): string =>
  reply ? `${toolCallId}\0${reply}` : toolCallId;

/** Which agents' usage Pi's own totals already hold, because a tool's result or a usage entry carried it. */
export class NativeUsage {
  readonly #calls = new Set<string>();
  /** For each reply, the usage entry that names no tool call; null when there are several. */
  readonly #unlinked = new Map<string, Totals | null>();

  add(call: string): boolean {
    const known = this.#calls.has(call);
    this.#calls.add(call);
    return !known;
  }

  addUnlinked(reply: string, totals: Totals): void {
    this.#unlinked.set(reply, this.#unlinked.has(reply) ? null : totals);
  }

  has(call: string): boolean {
    return this.#calls.has(call);
  }

  /**
   * Whether an entry that names no call could be this agent's usage, or hold it. One cannot hold the other when it has
   * more input but less output. Equal counts prove nothing, so nobody claims to know.
   */
  couldHold(reply: string, agent: Totals): boolean {
    const usage = this.#unlinked.get(reply);
    if (!usage) return usage === null;
    const more = usage.input >= agent.input && usage.output >= agent.output;
    return more || (usage.input <= agent.input && usage.output <= agent.output);
  }
}

const CALL_NOTE = "toolCallId:";

type UsageEntry = Extract<SessionEntry, { type: "usage" }>;

export interface ToolResult {
  /** Null for a call inside a codemode script, whose result the session does not keep. */
  readonly entryId: string | null;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly details: unknown;
  /** What the result added to Pi's totals; undefined when it carried no usage. */
  readonly totals: Totals | undefined;
  readonly isError: boolean;
}

/** Usage an extension reported with pi.appendUsage. */
export interface UsageReport {
  readonly call: string | undefined;
  readonly mode: AgentMode;
  readonly label: string;
  readonly provider: string;
  readonly model: string;
  readonly totals: Totals;
}

export interface ScriptUsage {
  readonly totals: Totals;
  readonly isError: boolean;
}

export class ToolAgents {
  version = 0;
  readonly native = new NativeUsage();
  readonly reports: UsageReport[] = [];
  /** What the models that codemode scripts called used, by script. */
  readonly scripts = new Map<string, ScriptUsage>();
  readonly #sessions: ChildSessions;
  readonly #final = new Map<string, ToolChild>();
  readonly #live = new Map<string, ToolChild>();
  /** The finished calls of the current reply, with the entry of their result once there is one. */
  readonly #finished = new Map<string, string | null>();
  /** Saved delegations identify workers by result entry and array position, not by the tool's names or steps. */
  readonly #results = new Map<string, { reply: string; toolCallId: string; slots: Map<number, ToolChild> }>();
  #reply = "";
  #activeScripts = 0;

  constructor(sessions: ChildSessions) {
    this.#sessions = sessions;
  }

  get activeScripts(): number {
    return this.#activeScripts;
  }

  set activeScripts(count: number) {
    if (count !== this.#activeScripts) this.version++;
    this.#activeScripts = count;
  }

  get children(): ToolChild[] {
    return [...this.#final.values(), ...this.#live.values()];
  }

  /** The tool calls that follow belong to this reply. */
  beginReply(entryId: string): void {
    this.#reply = entryId;
    this.#finished.clear();
  }

  finish(result: ToolResult): boolean {
    const { entryId, toolCallId, toolName, details, isError } = result;
    const native = this.#noteResult(result);
    if (!this.#isNews(toolCallId, entryId)) return false;
    const cleared = this.#dropLive(toolCallId);
    const status = isError ? "error" : "complete";
    const children = childrenIn(details, { toolName, toolCallId, entryId, native, status });
    const slots = entryId && toolName === "subagent" ? new Map<number, ToolChild>() : undefined;
    if (entryId && slots) this.#results.set(entryId, { reply: this.#reply, toolCallId, slots });
    for (const child of children) {
      const own = this.#keep(this.#final, child);
      slots?.set(child.resultSlot ?? child.slot, own);
    }
    if (cleared || children.length) this.version++;
    return cleared || children.length > 0;
  }

  /** A codemode script ended; `models` is what the models it called itself used, when that is known. */
  finishScript(result: ToolResult, models: Totals | undefined): boolean {
    const { entryId, toolCallId, isError } = result;
    if (!this.#noteResult(result) || !models) return false;
    const key = entryId ?? callKey(this.#reply, toolCallId);
    const known = this.scripts.get(key);
    if (known?.isError === isError && sameTotals(known.totals, models)) return false;
    this.scripts.set(key, { totals: models, isError });
    this.version++;
    return true;
  }

  progress(toolCallId: string, toolName: string, details: unknown): boolean {
    if (!isRecord(details) || !mayHoldAgents(details)) return false;
    const native = this.native.has(callKey(this.#reply, toolCallId));
    const children = childrenIn(details, { toolName, toolCallId, entryId: null, native, status: "running" });
    for (const child of children) this.#keep(this.#live, child);
    if (children.length) this.version++;
    return children.length > 0;
  }

  /** Stored numbers of a `subagent` result, for agents its details no longer have; false when it is on no branch of ours. */
  restoreDelegation(delegation: Delegation): boolean {
    const { toolCallId, toolResultEntryId } = delegation;
    const result = this.#results.get(toolResultEntryId);
    if (!result || result.toolCallId !== toolCallId) return false;
    const { reply, slots } = result;
    const native = this.native.has(callKey(reply, toolCallId));
    for (const saved of delegatedChildren(delegation, native)) {
      const child = slots.get(saved.slot);
      if (!child) this.#restore([saved], reply);
      else if (!hasUsage(child.tokens) && hasUsage(saved.tokens)) {
        child.tokens = saved.tokens;
        child.turns = saved.turns;
        if (saved.costFromProvider) child.costFromProvider = true;
        this.version++;
      }
    }
    return true;
  }

  /** The agents a codemode script's tool calls started, from the entry that keeps them. */
  restoreChildren(data: unknown): void {
    const stored = readChildren(data);
    if (!stored) return;
    if (this.#dropLive(stored.toolCallId)) this.version++;
    if (stored.children.some(({ nativeIncluded }) => nativeIncluded)) this.#noteNative(stored.toolCallId);
    this.#restore(stored.children, this.#reply);
  }

  toStore(toolCallId: string, toolName: string): StoredChildren | undefined {
    const children = [...this.#final.values()].filter(
      (child) => child.toolCallId === toolCallId && child.assistantId === this.#reply,
    );
    return children.length ? { version: 1, toolCallId, toolName, children } : undefined;
  }

  /** A usage entry can hold an agent of the same reply twice counted; it proves so only when it names the tool call. */
  report({ kind, note, provider, model }: UsageEntry, totals: Totals, onBranch: boolean): void {
    const named = note?.startsWith(CALL_NOTE) ? note.slice(CALL_NOTE.length) : undefined;
    const call = onBranch && isToolCallId(named) ? callKey(this.#reply, named) : undefined;
    if (onBranch && hasUsage(totals)) {
      if (call) this.native.add(call);
      else if (this.#reply) this.native.addUnlinked(this.#reply, totals);
    }
    const mode = modeOf(kind);
    this.reports.push({ call, mode, label: label(note || kind) ?? MODE_LABELS[mode], provider, model, totals });
    this.version++;
  }

  #noteResult({ toolCallId, totals }: ToolResult): boolean {
    const native = totals !== undefined && hasUsage(totals);
    if (native) this.#noteNative(toolCallId);
    return native;
  }

  #noteNative(toolCallId: string): void {
    if (this.native.add(callKey(this.#reply, toolCallId))) this.version++;
  }

  /** The same result can arrive twice: with the tool's end, and with the entry that stores it. */
  #isNews(toolCallId: string, entryId: string | null): boolean {
    const known = this.#finished.get(toolCallId);
    if (known !== undefined && (known !== null || entryId === null)) return false;
    this.#finished.set(toolCallId, entryId);
    return true;
  }

  #keep(children: Map<string, ToolChild>, child: ToolChild): ToolChild {
    const own = this.#ofReply(child, this.#reply);
    children.set(own.key, own);
    this.#sessions.link(own);
    return own;
  }

  #ofReply(child: ToolChild, reply: string): ToolChild {
    return { ...child, assistantId: reply, key: callKey(reply, child.key) };
  }

  #restore(children: readonly ToolChild[], reply: string): void {
    for (const child of children) {
      const own = this.#ofReply(child, reply);
      if (this.#final.has(own.key)) continue;
      this.#final.set(own.key, own);
      this.version++;
    }
  }

  #dropLive(toolCallId: string): boolean {
    const over = [...this.#live].filter(([, child]) => child.toolCallId === toolCallId);
    for (const [key] of over) this.#live.delete(key);
    return over.length > 0;
  }
}
