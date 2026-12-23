import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import type { SessionAgent, SessionAgentSource } from "../agents/session-agent.ts";
import { isIdentifier, isSessionPath } from "../contract/observation.ts";
import { oneOf, orNull, Shape, type Check } from "../contract/shape.ts";
import { IDENTITY } from "../identity.ts";
import { isRecord } from "../kit/json.ts";
import { dataDirectory } from "../kit/package.ts";
import { isCount, isMeasure } from "../numbers.ts";
import type { AgentStatus } from "../protocol/snapshot.ts";
import { hasUsage, type Totals } from "../usage/totals.ts";

const KEPT_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * A Pi that a command of this session started, such as `pi -p`, as it reports itself: identifiers and numbers, never
 * prompts or answers. Pi gives every command the id of its session, and Pi Metrics in the started Pi keeps this record
 * in that session's folder.
 */
export interface LinkedRun {
  schema: 1;
  parentSessionId: string;
  childSessionId: string;
  /** Absent in the first records, which one run overwrote for the next in the same session. */
  runId?: string;
  /** Null for a run that keeps no session. */
  childSessionFile: string | null;
  mode: string;
  provider: string | null;
  model: string | null;
  requests: number;
  status: AgentStatus;
  startedAt: string;
  updatedAt: string;
  /** What the run spent, and the runs it started itself. */
  tokens: Totals;
}

const isDate: Check = (value) => typeof value === "string" && Number.isFinite(Date.parse(value));

const TOTALS = new Shape<Totals>({
  required: {
    input: isCount,
    output: isCount,
    reasoning: isCount,
    imageOutput: isCount,
    cacheRead: isCount,
    cacheWrite: isCount,
    cacheWrite1h: isCount,
    totalTokens: isCount,
    cost: isMeasure,
  },
  optional: { equivalentCost: isMeasure },
});
const RUN = new Shape<LinkedRun>({
  required: {
    schema: oneOf([1]),
    parentSessionId: isIdentifier,
    childSessionId: isIdentifier,
    childSessionFile: orNull(isSessionPath),
    mode: isIdentifier,
    provider: orNull(isIdentifier),
    model: orNull(isIdentifier),
    requests: isCount,
    status: oneOf(["running", "complete", "interrupted", "error"]),
    startedAt: isDate,
    updatedAt: isDate,
    tokens: (value) => isRecord(value) && TOTALS.accepts(value),
  },
  optional: { runId: isIdentifier },
});

export function readLinkedRun(raw: unknown): LinkedRun | undefined {
  if (!isRecord(raw) || !RUN.accepts(raw)) return undefined;
  // SAFETY: the shape checked every field it picks.
  const run = RUN.pick(raw as unknown as LinkedRun);
  return { ...run, tokens: TOTALS.pick(run.tokens) };
}

function runKey({ parentSessionId, childSessionId, runId = "" }: LinkedRun): string {
  return [parentSessionId, childSessionId, runId].join("\0");
}

function runRevision(run: LinkedRun): string {
  return `${runKey(run)}@${run.updatedAt}`;
}

const runsFolder = (agentDir: string): string => join(dataDirectory(agentDir, IDENTITY), "children");

export function runsOf(agentDir: string, sessionId: string): string {
  return join(runsFolder(agentDir), createHash("sha256").update(sessionId).digest("hex").slice(0, 32));
}

export function sweepRuns(agentDir: string, now = Date.now()): void {
  const root = runsFolder(agentDir);
  let names: string[] = [];
  try {
    names = readdirSync(root);
  } catch {
    // No run was ever started from a session.
  }
  for (const name of names) {
    try {
      const folder = join(root, name);
      if (now - statSync(folder).mtimeMs > KEPT_MS) rmSync(folder, { recursive: true, force: true });
    } catch {
      // Another Pi removed it first.
    }
  }
}

const MAX_RUNS = 1024;
const MAX_FILE_BYTES = 64 * 1024;

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** The process that keeps a record, when it is one of this machine's. */
function writerOf({ pid, host }: Readonly<Record<string, unknown>>): number | undefined {
  return host === hostname() && Number.isSafeInteger(pid) && Number(pid) > 1 ? Number(pid) : undefined;
}

function runLabel({ mode, model }: LinkedRun): string {
  const command = mode === "print" || mode === "json" ? "pi -p" : `pi ${mode}`;
  return model ? `${command} · ${model}` : command;
}

/** The runs this session's commands started: what they keep in its folder, and what the session itself kept of them. */
export class LinkedRuns implements SessionAgentSource {
  version = 0;
  readonly #sessionId: string;
  readonly #folder: string;
  readonly #runs = new Map<string, LinkedRun>();
  readonly #files = new Map<string, string>();
  /** The processes of the runs that still work, by run. */
  readonly #writers = new Map<string, number>();
  readonly #saved = new Set<string>();

  constructor(agentDir: string, sessionId: string) {
    this.#sessionId = sessionId;
    this.#folder = runsOf(agentDir, sessionId);
  }

  get running(): boolean {
    return [...this.#runs.values()].some(({ status }) => status === "running");
  }

  get agents(): SessionAgent[] {
    return [...this.#runs.values()]
      .filter(({ status, requests, tokens }) => status === "running" || requests > 0 || hasUsage(tokens))
      .map((run) => ({
        key: runKey(run),
        sessionId: run.childSessionId,
        sessionFile: run.childSessionFile,
        parentSession: null,
        parentAgentId: null,
        mode: "subagent",
        label: runLabel(run),
        toolCallId: null,
        nativeIncluded: false,
        provider: run.provider,
        model: run.model,
        turns: run.requests,
        requests: run.requests,
        tokens: run.tokens,
        status: run.status,
      }));
  }

  /**
   * A record the session kept. The newer of it and the run's own file counts. A forked session has the records of the
   * one it was copied from, as it has its replies.
   */
  restore(data: unknown): void {
    const run = readLinkedRun(data);
    if (!run) return;
    this.#accept(run);
    this.#saved.add(runRevision(run));
  }

  /** Hands out the records of runs that ended and are not kept yet; `save` tells whether it kept one. */
  saveFinished(save: (run: LinkedRun) => boolean): void {
    for (const run of this.#runs.values()) {
      const revision = runRevision(run);
      if (run.status !== "running" && !this.#saved.has(revision) && save(run)) this.#saved.add(revision);
    }
  }

  read(): boolean {
    // Most sessions start no other Pi, and an error costs more than the question.
    if (!existsSync(this.#folder)) return false;
    let names: string[];
    try {
      names = readdirSync(this.#folder).filter((name) => name.endsWith(".json"));
    } catch {
      return false;
    }
    let changed = false;
    for (const name of names.slice(0, MAX_RUNS)) if (this.#readFile(name)) changed = true;
    return this.#endDead() || changed;
  }

  #readFile(name: string): boolean {
    const file = join(this.#folder, name);
    try {
      // Two writes can share a time and a size, but not a file: each one replaces it.
      const { ino, size, mtimeNs, ctimeNs } = statSync(file, { bigint: true });
      const revision = [ino, size, mtimeNs, ctimeNs].join(":");
      if (size > MAX_FILE_BYTES || this.#files.get(name) === revision) return false;
      const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
      this.#files.set(name, revision);
      const run = readLinkedRun(raw);
      if (!isRecord(raw) || run?.parentSessionId !== this.#sessionId || !this.#accept(run)) return false;
      const writer = run.status === "running" ? writerOf(raw) : undefined;
      if (writer) this.#writers.set(runKey(run), writer);
      else this.#writers.delete(runKey(run));
      return true;
    } catch {
      // Being replaced or removed; the next look finds it.
      return false;
    }
  }

  /** A run that was killed cannot say so itself. */
  #endDead(): boolean {
    let changed = false;
    for (const [key, pid] of this.#writers) {
      if (isAlive(pid)) continue;
      this.#writers.delete(key);
      const run = this.#runs.get(key);
      if (run?.status === "running" && this.#accept({ ...run, status: "interrupted" })) changed = true;
    }
    return changed;
  }

  /** Keeps a record that is newer than the one known; with the same time, the end of a run is newer than its course. */
  #accept(run: LinkedRun): boolean {
    const known = this.#runs.get(runKey(run));
    if (!known && this.#runs.size >= MAX_RUNS) return false;
    const order = known ? Date.parse(run.updatedAt) - Date.parse(known.updatedAt) : 1;
    if (order < 0 || (order === 0 && (known?.status !== "running" || run.status === "running"))) return false;
    this.#runs.set(runKey(run), run);
    this.version++;
    return true;
  }
}
