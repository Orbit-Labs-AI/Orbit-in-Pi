import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { stateWritesBlocked } from "../state/files.ts";
import { pendingUsageDir } from "../state/paths.ts";
import { isRunning } from "../system/processes.ts";
import { asNonEmptyString, plainObject } from "../values.ts";
import type { AgentObservationV2 } from "./contract.ts";

/** Usage for a Pi session nobody opened for this long is dropped. */
const KEPT_MS = 14 * 24 * 3_600_000;
const TAKING = ".taking";

/** The last observation of each request, at most `max` of them, in the order the requests came. */
export function newestByRequest(observations: readonly AgentObservationV2[], max: number): AgentObservationV2[] {
  return [...new Map(observations.map((observation) => [observation.requestId, observation])).values()].slice(-max);
}

const toLines = (observations: readonly AgentObservationV2[]): string =>
  observations.map((observation) => `${JSON.stringify(observation)}\n`).join("");

function parseLine(line: string): AgentObservationV2[] {
  try {
    const record = plainObject(JSON.parse(line));
    // SAFETY: append() wrote it from an observation; the request id is all that is looked at here.
    return asNonEmptyString(record?.requestId) ? [record as unknown as AgentObservationV2] : [];
  } catch {
    return [];
  }
}

/** Usage that waits for a Pi session to be opened again, one file per session, so that a restart does not lose it. */
export class PendingUsageStore {
  readonly #folder: string;
  readonly #max: number;
  readonly #lines = new Map<string, number>();
  #swept = false;

  constructor(max: number, folder: string = pendingUsageDir()) {
    this.#max = max;
    this.#folder = folder;
  }

  append(sessionId: string, observations: readonly AgentObservationV2[]): void {
    if (!observations.length || stateWritesBlocked()) return;
    this.#sweep();
    const file = this.#file(sessionId);
    try {
      mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
      appendFileSync(file, toLines(observations), { mode: 0o600 });
      const known = this.#lines.get(sessionId);
      const lines =
        known === undefined ? readFileSync(file, "utf8").split("\n").length - 1 : known + observations.length;
      this.#lines.set(sessionId, lines);
      // Taken and put back: what another Pi appends meanwhile stays.
      if (lines > 2 * this.#max) this.append(sessionId, this.take(sessionId));
    } catch {
      // On a full or read-only disk the usage waits in memory only.
    }
  }

  /** What waits for a session, which from then on does not wait any more. What cannot be read now is taken the next time. */
  take(sessionId: string): AgentObservationV2[] {
    this.#sweep();
    this.#lines.delete(sessionId);
    const file = this.#file(sessionId);
    try {
      // Moved first: what another Pi appends between a read and a delete would be deleted unread.
      renameSync(file, `${file}.${process.pid}.${randomBytes(4).toString("hex")}${TAKING}`);
    } catch {
      // Nothing has come since the last time.
    }
    const lines = this.#taken(file).flatMap((taken) => {
      try {
        const text = readFileSync(taken, "utf8");
        rmSync(taken, { force: true });
        return text.split("\n");
      } catch {
        return [];
      }
    });
    return newestByRequest(lines.flatMap(parseLine), this.#max);
  }

  /** The files taken for a session and not read yet, except those another Pi is reading. */
  #taken(file: string): string[] {
    const prefix = `${basename(file)}.`;
    try {
      return readdirSync(this.#folder)
        .filter((name) => name.startsWith(prefix) && name.endsWith(TAKING))
        .filter((name) => {
          const pid = Number.parseInt(name.slice(prefix.length), 10);
          return pid === process.pid || !isRunning(pid);
        })
        .map((name) => join(this.#folder, name));
    } catch {
      return [];
    }
  }

  #file(sessionId: string): string {
    return join(this.#folder, `${createHash("sha256").update(sessionId).digest("hex").slice(0, 32)}.jsonl`);
  }

  #sweep(): void {
    if (this.#swept) return;
    this.#swept = true;
    const cutoff = Date.now() - KEPT_MS;
    try {
      for (const name of readdirSync(this.#folder)) {
        const file = join(this.#folder, name);
        const stat = statSync(file, { throwIfNoEntry: false });
        if (stat && stat.mtimeMs < cutoff) rmSync(file, { force: true });
      }
    } catch {
      // Nothing waits.
    }
  }
}
