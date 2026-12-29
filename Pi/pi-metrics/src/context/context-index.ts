import { isDeepStrictEqual } from "node:util";
import { sessionEntryToContextMessages, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { clipMiddle, contentLength, contentText, estimatedTokens, lengthOf } from "../content.ts";
import { isRecord, type JsonRecord } from "../kit/json.ts";
import type { PiView } from "../pi-view.ts";
import type { ContextBlockInspection, InspectorSection } from "../protocol/inspection.ts";
import {
  CATEGORIES,
  CATEGORY_KEYS,
  type ContextCategoryItem,
  type ContextCategoryRow,
  type ContextContents,
  type ContextDeferredRow,
  type DashboardContext,
} from "../protocol/snapshot.ts";
import { isPlaceholder } from "../usage/billing.ts";
import { BlockIndex, messageBlocks, type ContextBlock } from "./blocks.ts";
import type { ContextMeter } from "./context-meter.ts";
import { SystemPrompt, type PromptOptions } from "./system-prompt.ts";

function body({ role, content }: JsonRecord): unknown {
  if (role === "assistant" || !Array.isArray(content) || content.length !== 1) return content;
  const [block] = content;
  return isRecord(block) && block.type === "text" ? block.text : content;
}

function sameMessage(a: JsonRecord, b: JsonRecord): boolean {
  return (
    a.role === b.role &&
    a.toolCallId === b.toolCallId &&
    a.toolName === b.toolName &&
    a.customType === b.customType &&
    a.command === b.command &&
    a.output === b.output &&
    a.excludeFromContext === b.excludeFromContext &&
    a.summary === b.summary &&
    isDeepStrictEqual(body(a), body(b)) &&
    (a.role !== "system" ||
      (isDeepStrictEqual(a.sections, b.sections) &&
        isDeepStrictEqual(a.toolsAdded, b.toolsAdded) &&
        isDeepStrictEqual(a.toolsRemoved, b.toolsRemoved)))
  );
}

/** The timestamp may change on storage. Length narrows the search but does not establish identity. */
function shapeOf({ role, content, toolCallId, customType, summary }: JsonRecord): string {
  if (role === "toolResult") return `toolResult:${String(toolCallId)}`;
  return [role, customType, lengthOf(summary), contentLength(content)].join(":");
}

function addCandidate<K>(index: Map<K, JsonRecord[]>, key: K, message: JsonRecord): void {
  const group = index.get(key);
  if (group) group.push(message);
  else index.set(key, [message]);
}

class StoredMessages {
  readonly #byTime = new Map<unknown, JsonRecord[]>();
  readonly #byShape = new Map<string, JsonRecord[]>();

  constructor(messages: readonly unknown[] = []) {
    for (const message of messages) this.#add(message);
  }

  addEntry(entry: SessionEntry): void {
    for (const message of sessionEntryToContextMessages(entry)) this.#add(message);
  }

  #add(message: unknown): void {
    if (!isRecord(message)) return;
    const occurrence = { ...message };
    addCandidate(this.#byTime, message.timestamp, occurrence);
    addCandidate(this.#byShape, shapeOf(message), occurrence);
  }

  /** Reserve exact matches first: an earlier copy from a hook must not take the stored message's place. */
  injected(messages: readonly unknown[]): Set<number> {
    const unmatched = new Set<number>();
    const used = new Set<JsonRecord>();
    const match = (message: JsonRecord, group: JsonRecord[] | undefined): boolean => {
      const found = group?.find((stored) => !used.has(stored) && sameMessage(stored, message));
      if (found) used.add(found);
      return !!found;
    };
    for (const [at, message] of messages.entries()) {
      if (!isRecord(message) || message.role === "system") continue;
      if (!this.#byTime.size && message.role !== "custom") continue;
      if (!match(message, this.#byTime.get(message.timestamp))) unmatched.add(at);
    }
    for (const at of unmatched) {
      const message = messages[at];
      if (isRecord(message) && match(message, this.#byShape.get(shapeOf(message)))) unmatched.delete(at);
    }
    return unmatched;
  }
}

/** What Pi keeps free when its settings do not say. */
const DEFAULT_RESERVE = 16_384;
const MAX_INJECTIONS = 8;
const INJECTION_CHARACTERS = 4000;

const roomBelow = (limit: number | null, used: number | null): number | null =>
  limit === null || used === null ? null : Math.max(0, limit - used);

function deferredRow(
  key: string,
  label: string,
  entries: readonly { name: string; badge: string; description?: string | undefined }[],
): ContextDeferredRow[] {
  const items = entries.map(({ name, badge, description = "" }) => ({
    name,
    badge,
    rawChars: name.length + description.length,
  }));
  const rawChars = items.reduce((sum, item) => sum + item.rawChars, 0);
  return items.length ? [{ key, label, rawChars, items }] : [];
}

/** The latest request, reusing its indexed blocks while the previous messages are unchanged. */
export class ContextIndex {
  readonly #pi: PiView;
  readonly #meter: Pick<ContextMeter, "usage" | "reading">;
  #stored: StoredMessages | undefined = new StoredMessages();
  #options: PromptOptions;
  #prompt = new SystemPrompt();
  #promptBlocks = new BlockIndex();
  #messageBlocks = new BlockIndex();
  readonly #messages: unknown[] = [];
  #ephemeral = new Set<number>();
  /** Texts an extension added to this request alone. */
  #injections: { title: string; content: unknown }[] = [];
  /** The messages the request before this one had too. */
  #shared: number | undefined;
  #cacheRead: number | null = null;
  /** Where the messages came from: only those of a request tell what the provider has in its cache. */
  #source: "none" | "session" | "request" = "none";
  #counts: DashboardContext | undefined;
  #contents: ContextContents | undefined;

  constructor(pi: PiView, options: PromptOptions, meter: Pick<ContextMeter, "usage" | "reading">) {
    this.#pi = pi;
    this.#options = options;
    this.#meter = meter;
  }

  get injectionCount(): number {
    return this.#injections.length;
  }

  /** The context has another size; what it consists of is the same. */
  invalidate(): void {
    this.#counts = undefined;
  }

  /** Whether the context consists of other texts since this entry. */
  follow(entry: SessionEntry): boolean {
    const rewrites = entry.type === "compaction" || entry.type === "context_edit" || entry.type === "branch_summary";
    if (rewrites) {
      this.#cacheRead = null;
      this.#stored = undefined;
      this.#clear();
      this.#source = "none";
    } else if (entry.type === "message" && entry.message.role === "assistant") {
      const { message } = entry;
      this.#cacheRead = isPlaceholder(message) ? null : (message.usage?.cacheRead ?? null);
    }
    this.#stored?.addEntry(entry);
    this.invalidate();
    return rewrites;
  }

  /** Whether the prompt of the next request is another one. */
  prepare(options: PromptOptions): boolean {
    const same = JSON.stringify(options) === JSON.stringify(this.#options);
    this.#options = options;
    if (same) return false;
    if (this.#source !== "none") this.#describePrompt();
    this.invalidate();
    return true;
  }

  read(messages: readonly unknown[]): void {
    this.#stored ??= new StoredMessages(this.#pi.sessions?.buildSessionProjection().messages);
    const injected = this.#stored.injected(messages);
    const shared = this.#source === "request" ? this.#sharedPrefix(messages, injected) : undefined;
    this.#fill(messages, injected, shared);
    this.#source = "request";
    this.invalidate();
  }

  get counts(): DashboardContext {
    this.#ensureFilled();
    this.#counts ??= this.#count();
    return this.#counts;
  }

  get contents(): ContextContents {
    this.#ensureFilled();
    this.#contents ??= { categories: this.#categories(), deferred: this.#deferred() };
    return this.#contents;
  }

  /** What extensions added to the current request alone, for the Inspector. */
  get injections(): InspectorSection[] {
    return this.#injections.slice(0, MAX_INJECTIONS).map(({ title, content }) => {
      const text = clipMiddle(contentText(content), INJECTION_CHARACTERS);
      return {
        kind: "ephemeral",
        title: `Ephemeral Harness Context (${title})`,
        badge: "ephemeral",
        tokens: estimatedTokens(text.length),
        rawChars: text.length,
        content: text,
        collapsedByDefault: false,
      };
    });
  }

  inspect(blockId: string): ContextBlockInspection | null {
    this.#ensureFilled();
    const block = this.#messageBlocks.get(blockId) ?? this.#promptBlocks.get(blockId);
    return block ? { content: block.text(), sourcePath: block.sourcePath ?? null } : null;
  }

  #sharedPrefix(messages: readonly unknown[], injected: Set<number>): number {
    let at = 0;
    for (; at < this.#messages.length && at < messages.length; at++) {
      const previous = this.#messages[at];
      const current = messages[at];
      if (!isRecord(previous) || !isRecord(current) || injected.has(at) !== this.#ephemeral.has(at)) break;
      if (current.role !== "system" && previous.timestamp !== current.timestamp) break;
      if (!sameMessage(previous, current)) break;
    }
    return at;
  }

  #clear(): void {
    this.#prompt = new SystemPrompt();
    this.#promptBlocks = new BlockIndex();
    this.#messageBlocks = new BlockIndex();
    this.#messages.length = 0;
    this.#ephemeral.clear();
    this.#injections = [];
    this.#shared = undefined;
    this.#contents = undefined;
  }

  #fill(messages: readonly unknown[], injected: Set<number>, shared?: number): void {
    const from = shared === this.#messages.length ? shared : 0;
    if (!from) this.#clear();
    this.#ephemeral = injected;
    this.#shared = shared;
    this.#contents = undefined;
    let promptChanged = !messages.length;
    for (let at = from; at < messages.length; at++) {
      const message = messages[at];
      this.#messages.push(message);
      if (!isRecord(message)) continue;
      if (message.role === "system") {
        this.#prompt.apply(message);
        promptChanged = true;
      } else this.#addMessage(message, at, injected.has(at));
    }
    if (promptChanged) this.#describePrompt();
  }

  #addMessage(message: JsonRecord, index: number, injected: boolean): void {
    const { role, customType, content } = message;
    if (injected) this.#injections.push({ title: String(customType ?? role), content });
    for (const block of messageBlocks(message, index, injected)) this.#messageBlocks.add(block);
  }

  #describePrompt(): void {
    this.#promptBlocks = this.#prompt.blocks(this.#pi, this.#options);
    this.#contents = undefined;
  }

  /** Before the first request of a resumed session, its stored messages tell what the context will be. */
  #ensureFilled(): void {
    const { sessions } = this.#pi;
    if (this.#source !== "none" || !sessions) return;
    this.#source = "session";
    const { messages } = sessions.buildSessionProjection();
    // An edit changes a stored message, and nothing here comes from a hook.
    this.#stored ??= new StoredMessages(messages);
    this.#fill(messages, new Set());
  }

  #count(): DashboardContext {
    const { usage, reading } = this.#meter;
    const contextWindow = usage?.contextWindow ?? this.#pi.model?.contextWindow ?? null;
    const reserve = this.#pi.reserveTokens ?? DEFAULT_RESERVE;
    const estimate = CATEGORY_KEYS.reduce((sum, key) => sum + estimatedTokens(this.#characters(key)), 0);
    const counted = usage?.tokens ?? null;
    const usedTokens = counted ?? (estimate || null);
    const share = usedTokens !== null && contextWindow ? (usedTokens / contextWindow) * 100 : null;
    return {
      usedTokens,
      contextWindow,
      remainingTokens: roomBelow(contextWindow, usedTokens),
      toCompactionTokens: roomBelow(contextWindow === null ? null : Math.max(0, contextWindow - reserve), usedTokens),
      percent: usage?.percent ?? share,
      isEstimated: usedTokens !== null && (counted === null || reading?.basis === "estimated"),
      cacheBoundaryTokens: this.#cacheRead || null,
    };
  }

  #characters(key: ContextBlock["category"]): number {
    return this.#promptBlocks.characters(key) + this.#messageBlocks.characters(key);
  }

  #categories(): ContextCategoryRow[] {
    // What the first request of a resumed session shares with the one before it is not known, but it adds one message.
    const end = this.#shared ?? Math.max(0, this.#messages.length - 1);
    return CATEGORY_KEYS.flatMap((key) => {
      const rawChars = this.#characters(key);
      const blocks = [...this.#promptBlocks.blocks(key), ...this.#messageBlocks.blocks(key)];
      if (!rawChars && !blocks.length) return [];
      const items = blocks.map((block): ContextCategoryItem => {
        const { id, title, badge, characters, harness = false, ephemeral = false, messageIndex = -1 } = block;
        return {
          blockId: id,
          name: title,
          badge,
          rawChars: characters,
          isHarness: harness,
          isEphemeral: ephemeral,
          isShared: !ephemeral && messageIndex < end,
        };
      });
      return { key, label: CATEGORIES[key], rawChars, shared: items.filter(({ isShared }) => isShared).length, items };
    });
  }

  /** Tools that are off, and skills and prompts the model knows by name. */
  #deferred(): ContextDeferredRow[] {
    const { tools, activeTools, commands } = this.#pi;
    const inactive = activeTools ? tools.filter(({ name }) => !activeTools.has(name)) : [];
    return [
      ...deferredRow(
        "inactive_tools",
        "Tools",
        inactive.map(({ name, description, exposure }) => ({ name, badge: exposure ?? "inactive", description })),
      ),
      ...deferredRow(
        "deferred_skills",
        "Skills and prompts",
        commands.flatMap(({ name, description, source }) =>
          source === "skill" || source === "prompt" ? { name, badge: source, description } : [],
        ),
      ),
    ];
  }
}
