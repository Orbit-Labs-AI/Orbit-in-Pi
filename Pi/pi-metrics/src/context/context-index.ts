import { isDeepStrictEqual } from "node:util";
import { sessionEntryToContextMessages, type ContextUsage, type SessionEntry } from "@earendil-works/pi-coding-agent";
import { clipMiddle, contentLength, contentText, estimatedTokens, lengthOf } from "../content.ts";
import { isRecord, type JsonRecord } from "../kit/json.ts";
import type { PiView } from "../pi-view.ts";
import type { ContextBlockInspection, InspectorSection } from "../protocol/inspection.ts";
import {
  CATEGORIES,
  CATEGORY_KEYS,
  type ContextCategoryItem,
  type ContextCategoryRow,
  type ContextDeferredRow,
  type DashboardContext,
} from "../protocol/snapshot.ts";
import { isPlaceholder } from "../usage/billing.ts";
import type { CacheStatus } from "../usage/cache-health.ts";
import { BlockIndex, messageBlocks, type ContextBlock } from "./blocks.ts";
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

interface PromptCache {
  readonly tokens: number | null;
  /** The messages before this one are in the cache. */
  readonly end: number;
}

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
    tokens: estimatedTokens(name.length + description.length),
  }));
  const tokens = items.reduce((sum, item) => sum + item.tokens, 0);
  return items.length ? [{ key, label, tokens, count: items.length, items }] : [];
}

function statusOf(items: readonly ContextCategoryItem[]): CacheStatus {
  if (!items.some(({ cacheStatus }) => cacheStatus === "fresh")) return "cached";
  return items.some(({ cacheStatus }) => cacheStatus === "cached") ? "mixed" : "fresh";
}

/** The latest request, reusing its indexed blocks while the previous messages are unchanged. */
export class ContextIndex {
  readonly #pi: PiView;
  readonly #usage: () => ContextUsage | null;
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
  #view: DashboardContext | undefined;

  constructor(pi: PiView, options: PromptOptions, usage: () => ContextUsage | null) {
    this.#pi = pi;
    this.#options = options;
    this.#usage = usage;
  }

  get injectionCount(): number {
    return this.#injections.length;
  }

  invalidate(): void {
    this.#view = undefined;
  }

  follow(entry: SessionEntry): void {
    if (entry.type === "compaction" || entry.type === "context_edit" || entry.type === "branch_summary") {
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
  }

  prepare(options: PromptOptions): void {
    const same = JSON.stringify(options) === JSON.stringify(this.#options);
    this.#options = options;
    if (same) return;
    if (this.#source !== "none") this.#describePrompt();
    this.invalidate();
  }

  read(messages: readonly unknown[]): void {
    this.#stored ??= new StoredMessages(this.#pi.sessions?.buildSessionProjection().messages);
    const injected = this.#stored.injected(messages);
    const shared = this.#source === "request" ? this.#sharedPrefix(messages, injected) : undefined;
    this.#fill(messages, injected, shared);
    this.#source = "request";
    this.invalidate();
  }

  get view(): DashboardContext {
    this.#ensureFilled();
    this.#view ??= this.#build();
    return this.#view;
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
    if (!block) return null;
    const { name: title, ...item } = this.#item(block, 1);
    return { ...item, categoryKey: block.category, title, content: block.text(), sourcePath: block.sourcePath ?? null };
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
  }

  #fill(messages: readonly unknown[], injected: Set<number>, shared?: number): void {
    const from = shared === this.#messages.length ? shared : 0;
    if (!from) this.#clear();
    this.#ephemeral = injected;
    this.#shared = shared;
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

  get #cache(): PromptCache {
    const tokens = this.#cacheRead || null;
    return { tokens, end: this.#shared ?? (tokens ? Math.max(0, this.#messages.length - 1) : 0) };
  }

  #item(block: ContextBlock, scale: number, cache = this.#cache): ContextCategoryItem {
    const { id, title, badge, characters, harness = false, ephemeral = false, messageIndex = -1 } = block;
    const cached = cache.tokens !== null && !ephemeral && messageIndex < cache.end;
    return {
      blockId: id,
      name: title,
      badge,
      tokens: Math.round(estimatedTokens(characters) * scale),
      rawChars: characters,
      isHarness: harness,
      isEphemeral: ephemeral,
      cacheStatus: cached ? "cached" : "fresh",
    };
  }

  #build(): DashboardContext {
    const usage = this.#usage();
    const contextWindow = usage?.contextWindow ?? this.#pi.model?.contextWindow ?? null;
    const reserve = this.#pi.reserveTokens ?? DEFAULT_RESERVE;
    const compactionLimit = contextWindow === null ? null : Math.max(0, contextWindow - reserve);
    const estimate = CATEGORY_KEYS.reduce((sum, key) => sum + estimatedTokens(this.#characters(key)), 0);
    const counted = usage?.tokens ?? null;
    const usedTokens = counted ?? (estimate || null);
    const share = usedTokens !== null && contextWindow ? (usedTokens / contextWindow) * 100 : null;
    return {
      usedTokens,
      contextWindow,
      compactionLimit,
      remainingTokens: roomBelow(contextWindow, usedTokens),
      toCompactionTokens: roomBelow(compactionLimit, usedTokens),
      percent: usage?.percent ?? share,
      calibrated: counted !== null && estimate > 0,
      cacheBoundaryTokens: this.#cache.tokens,
      categories: this.#categories(counted, estimate),
      deferred: this.#deferred(),
    };
  }

  #characters(key: ContextBlock["category"]): number {
    return this.#promptBlocks.characters(key) + this.#messageBlocks.characters(key);
  }

  /** The categories that hold anything, scaled so that they add up to what the provider counted. */
  #categories(counted: number | null, estimate: number): ContextCategoryRow[] {
    const scale = counted !== null && estimate > 0 ? counted / estimate : 1;
    const cache = this.#cache;
    return CATEGORY_KEYS.flatMap((key) => {
      const rawChars = this.#characters(key);
      const blocks = [...this.#promptBlocks.blocks(key), ...this.#messageBlocks.blocks(key)];
      if (!rawChars && !blocks.length) return [];
      const items = blocks.map((block) => this.#item(block, scale, cache));
      const raw = estimatedTokens(rawChars);
      const tokens = Math.round(raw * scale);
      const pct = counted ? (tokens / counted) * 100 : estimate ? (raw / estimate) * 100 : 0;
      return { key, label: CATEGORIES[key], tokens, rawChars, pct, cacheStatus: statusOf(items), items };
    }).toSorted((a, b) => b.tokens - a.tokens);
  }

  /** What the model could get but has not: tools that are off, and skills and prompts by name. */
  #deferred(): ContextDeferredRow[] {
    const { tools, activeTools, commands } = this.#pi;
    const inactive = activeTools ? tools.filter(({ name }) => !activeTools.has(name)) : [];
    return [
      ...deferredRow(
        "inactive_tools",
        "Inactive / Hidden Tools",
        inactive.map(({ name, description, exposure }) => ({ name, badge: exposure ?? "inactive", description })),
      ),
      ...deferredRow(
        "deferred_skills",
        "Deferred Skills & Prompts",
        commands.flatMap(({ name, description, source }) =>
          source === "skill" || source === "prompt" ? { name, badge: source, description } : [],
        ),
      ),
    ];
  }
}
