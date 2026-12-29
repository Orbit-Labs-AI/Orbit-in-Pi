import { realpathSync } from "node:fs";
import { open, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { SessionEntry, SessionHeader } from "@earendil-works/pi-coding-agent";
import { isRecord } from "../kit/json.ts";
import { isIdentifier, isSessionPath } from "../kit/metrics/observation.ts";
import type { AgentStatus } from "../protocol/snapshot.ts";
import { BillingTrail } from "../usage/billing.ts";
import type { PriceCatalog } from "../usage/catalog.ts";
import { chargeFor } from "../usage/cost.ts";
import { addTotals, emptyTotals } from "../usage/totals.ts";
import type { SessionAgent, SessionAgentSource } from "./session-agent.ts";
import type { ToolChild } from "./tool-children.ts";

/** What one look reads at most; the rest follows with the next. */
const MAX_READ = 4 * 1024 * 1024;
const MAX_CHUNKS = 64;
type ReadScope = "chunk" | "snapshot";
const MAX_LINE = 16 * 1024 * 1024;
const NEWLINE = 10;
const NOTHING = Buffer.alloc(0);

/** A file another process appends lines to, read on from where the last look ended. */
class LineTail {
  readonly #file: string;
  #offset = 0;
  #held: Buffer = NOTHING;
  #skipping = false;

  constructor(file: string) {
    this.#file = file;
  }

  /** A snapshot stops at the original file size, even when another process is still writing. */
  async *read(scope: ReadScope): AsyncGenerator<{ lines: string[]; restarted: boolean }> {
    const info = await stat(this.#file).catch(() => undefined);
    if (!info?.isFile()) return;
    const restarted = info.size < this.#offset;
    if (restarted) {
      this.#offset = 0;
      this.#held = NOTHING;
      this.#skipping = false;
    }
    if (restarted) yield { lines: [], restarted: true };
    for (let n = 0; n < MAX_CHUNKS && this.#offset < info.size; n++) {
      const chunk = await this.#next(Math.min(info.size - this.#offset, MAX_READ));
      if (!chunk.length) break;
      yield { lines: this.#split(chunk), restarted: false };
      if (scope === "chunk") return;
    }
    // Bytes beyond the read budget belong to this history, not to the next run.
    if (scope === "snapshot" && this.#offset < info.size) {
      this.#offset = info.size;
      this.#held = NOTHING;
      this.#skipping = false;
    }
  }

  async #next(length: number): Promise<Buffer> {
    const handle = await open(this.#file).catch(() => undefined);
    try {
      const read = await handle?.read(Buffer.allocUnsafe(length), 0, length, this.#offset);
      this.#offset += read?.bytesRead ?? 0;
      return read ? read.buffer.subarray(0, read.bytesRead) : NOTHING;
    } catch {
      return NOTHING;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  #split(chunk: Buffer): string[] {
    const data = this.#held.length ? Buffer.concat([this.#held, chunk]) : chunk;
    const lines: string[] = [];
    let start = 0;
    for (let end = data.indexOf(NEWLINE); end >= 0; end = data.indexOf(NEWLINE, start)) {
      if (!this.#skipping) lines.push(data.toString("utf8", start, end));
      this.#skipping = false;
      start = end + 1;
    }
    this.#skipping ||= data.length - start > MAX_LINE;
    this.#held = this.#skipping ? NOTHING : Buffer.from(data.subarray(start));
    return lines;
  }
}

const MAX_SESSIONS = 1024;

const STATUS_AFTER: Readonly<Record<string, AgentStatus>> = {
  stop: "complete",
  length: "complete",
  toolUse: "running",
  aborted: "interrupted",
  error: "error",
};

/** A path without links; for a file that is not there yet, that of its folder. */
function realPath(file: string): string {
  for (const [path, rest] of [
    [file, ""],
    [dirname(file), basename(file)],
  ] as const) {
    try {
      return join(realpathSync(path), rest);
    } catch {
      // Try the folder, then take the path as it is.
    }
  }
  return resolve(file);
}

/** One line of a session file. Any program could have written it, so what the accounting takes for granted is checked. */
function entryIn(line: string): SessionEntry | SessionHeader | undefined {
  const raw: unknown = JSON.parse(line);
  if (!isRecord(raw) || typeof raw.type !== "string") return undefined;
  if (raw.type === "message" && !isRecord(raw.message)) return undefined;
  return raw as unknown as SessionEntry | SessionHeader;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** The session of an agent a tool started, counted as this session counts itself. */
class ChildSession {
  readonly agent: Mutable<SessionAgent>;
  /** No session of Pi's, or that of another session's child: nothing of it is shown, and it is not read again. */
  foreign = false;
  readonly #tail: LineTail;
  #trail = new BillingTrail();
  #opened = false;

  constructor(file: string, child: ToolChild) {
    this.#tail = new LineTail(file);
    this.agent = {
      key: file,
      sessionId: null,
      sessionFile: file,
      parentSession: null,
      parentAgentId: child.parentAgentId,
      mode: child.mode,
      label: child.label,
      toolCallId: child.toolCallId,
      assistantId: child.assistantId,
      nativeIncluded: child.nativeIncluded,
      provider: null,
      model: null,
      turns: 0,
      requests: 0,
      tokens: emptyTotals(),
      status: "running",
    };
  }

  /** A later report of the same agent can know more than the first one did. */
  learn({ mode, parentAgentId, nativeIncluded }: ToolChild): boolean {
    const { agent } = this;
    const before = [agent.mode, agent.parentAgentId, agent.nativeIncluded].join();
    if (agent.mode === "subagent") agent.mode = mode;
    agent.parentAgentId ??= parentAgentId;
    agent.nativeIncluded ||= nativeIncluded;
    return before !== [agent.mode, agent.parentAgentId, agent.nativeIncluded].join();
  }

  async read(catalog: PriceCatalog, parentFile: string | undefined, scope: ReadScope): Promise<boolean> {
    if (this.foreign) return false;
    let changed = false;
    for await (const { lines, restarted } of this.#tail.read(scope)) {
      if (restarted) {
        this.#restart();
        changed = true;
      }
      for (const line of lines) {
        if (this.foreign) return changed;
        try {
          const entry = entryIn(line);
          if (entry && this.#take(entry, catalog, parentFile)) changed = true;
        } catch {
          // A line nobody can use costs only itself.
        }
      }
    }
    return changed;
  }

  #restart(): void {
    this.#trail = new BillingTrail();
    Object.assign(this.agent, { tokens: emptyTotals(), turns: 0, requests: 0 });
  }

  #take(entry: SessionEntry | SessionHeader, catalog: PriceCatalog, parentFile: string | undefined): boolean {
    if (entry.type === "session") return this.#open(entry, parentFile);
    if (!this.#opened) {
      this.foreign = true;
      return false;
    }
    const billed = this.#trail.follow(entry);
    if (billed) addTotals(this.agent.tokens, chargeFor(billed.usage, billed.billing, catalog).totals);
    return this.#follow(entry) || billed !== undefined;
  }

  #open({ id, parentSession }: SessionHeader, parentFile: string | undefined): boolean {
    this.#opened = true;
    const parent = isSessionPath(parentSession) ? parentSession : null;
    this.foreign = parent !== null && parentFile !== undefined && realPath(parent) !== parentFile;
    if (isIdentifier(id)) this.agent.key = this.agent.sessionId = id;
    this.agent.parentSession = parent;
    return !this.foreign;
  }

  #follow(entry: SessionEntry): boolean {
    const { agent } = this;
    if (entry.type === "model_change") {
      agent.provider = entry.provider;
      agent.model = entry.modelId;
      return true;
    }
    if (entry.type !== "message" || entry.message.role !== "assistant") return false;
    const { provider, model, responseModel, stopReason } = entry.message;
    agent.provider = provider;
    agent.model = responseModel ?? model;
    agent.status = STATUS_AFTER[stopReason] ?? agent.status;
    agent.turns++;
    agent.requests++;
    return true;
  }
}

/**
 * The session files of agents that tools of this session started. Any tool can name any file, so only sessions beside
 * this one's file are followed, and among them only those that name no other parent.
 */
export class ChildSessions implements SessionAgentSource {
  version = 0;
  readonly #catalog: PriceCatalog;
  readonly #parentFile: string | undefined;
  readonly #sessions = new Map<string, ChildSession>();
  #reading: Promise<boolean> | undefined;

  /** Without a file of its own, a session has nothing to compare the others with. */
  constructor(catalog: PriceCatalog, sessionFile: string | undefined) {
    this.#catalog = catalog;
    this.#parentFile = sessionFile && realPath(sessionFile);
  }

  get size(): number {
    return this.#sessions.size;
  }

  get agents(): SessionAgent[] {
    return [...this.#sessions.values()].filter(({ foreign }) => !foreign).map(({ agent }) => agent);
  }

  link(child: ToolChild): void {
    const { sessionFile } = child;
    const known = sessionFile ? this.#sessions.get(sessionFile) : undefined;
    if (known) {
      if (known.learn(child)) this.version++;
    } else if (sessionFile && this.#sessions.size < MAX_SESSIONS && this.#follows(sessionFile)) {
      this.#sessions.set(sessionFile, new ChildSession(sessionFile, child));
      this.version++;
    }
  }

  read(scope: ReadScope = "chunk"): Promise<boolean> {
    if (scope === "snapshot" && this.#reading) return this.#reading.then(() => this.read(scope));
    this.#reading ??= this.#readAll(scope).finally(() => {
      this.#reading = undefined;
    });
    return this.#reading;
  }

  async #readAll(scope: ReadScope): Promise<boolean> {
    let changed = false;
    for (const session of this.#sessions.values())
      if (await session.read(this.#catalog, this.#parentFile, scope)) changed = true;
    if (changed) this.version++;
    return changed;
  }

  #follows(file: string): boolean {
    if (!isAbsolute(file) || !file.endsWith(".jsonl")) return false;
    return this.#parentFile === undefined || realPath(file).startsWith(`${dirname(this.#parentFile)}${sep}`);
  }
}
