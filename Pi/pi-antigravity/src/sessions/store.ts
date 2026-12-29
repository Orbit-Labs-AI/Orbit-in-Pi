import { existsSync, renameSync } from "node:fs";
import { HOST_JSON_BYTES, readJsonFile, readJsonRecord, type JsonRecord } from "../kit/json.ts";
import { editState, fileStamp, stateWritesBlocked } from "../state/files.ts";
import { sessionsPath } from "../state/paths.ts";
import {
  mergePatch,
  newBinding,
  patchBinding,
  readBinding,
  type BindingPatch,
  type SessionBinding,
} from "./binding.ts";

type Bindings = Map<string, SessionBinding>;

/** What this process did to a binding since its last write. */
interface Change {
  /** It was removed first. */
  readonly isRemoved: boolean;
  readonly patch?: BindingPatch;
}

/** Bindings nobody touched for this long are dropped. */
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;

function bindingsIn(record: JsonRecord): Bindings {
  const bindings = Object.entries(record).flatMap(([key, raw]) => readBinding(key, raw) ?? []);
  return new Map(bindings.map((binding) => [binding.piSessionId, binding]));
}

function recent(bindings: Bindings): Bindings {
  const cutoff = Date.now() - KEPT_MS;
  return new Map([...bindings].filter(([, { updatedAt }]) => updatedAt >= cutoff));
}

const isSame = (a: SessionBinding, b: SessionBinding): boolean =>
  JSON.stringify({ ...a, updatedAt: 0 }) === JSON.stringify({ ...b, updatedAt: 0 });

/** What the core says of a file that is damaged for good, and not only too long or not to be read right now. */
const DAMAGED = ["it is not valid JSON", "it is not a JSON object"];

/** sessions.json, shared by Pi processes: a write changes only its own fields in the file as it is then. */
export class SessionStore {
  readonly #file: string;
  #bindings: Bindings = new Map();
  #stamp: string | undefined;
  readonly #changes = new Map<string, Change>();
  #isQueued = false;

  constructor(file: string = sessionsPath()) {
    this.#file = file;
  }

  get(key: string): SessionBinding | undefined {
    this.#refresh();
    return this.#bindings.get(key);
  }

  list(): SessionBinding[] {
    this.#refresh();
    return [...this.#bindings.values()];
  }

  /** Changes a binding, or makes one with the change; one that stays the same is not written. */
  patch(key: string, patch: BindingPatch): SessionBinding {
    const current = this.get(key);
    const next = patchBinding(current ?? newBinding(key), patch);
    if (current && isSame(current, next)) return current;
    this.#bindings.set(key, next);
    const { isRemoved = false, patch: before = {} } = this.#changes.get(key) ?? {};
    this.#persist(key, { isRemoved, patch: { ...mergePatch(before, patch), updatedAt: next.updatedAt } });
    return next;
  }

  delete(key: string): void {
    this.#bindings.delete(key);
    this.#persist(key, { isRemoved: true });
  }

  flush(): void {
    if (!this.#changes.size || stateWritesBlocked()) return;
    try {
      if (DAMAGED.includes(this.#refresh() ?? "")) this.#startOver();
      else this.#write();
      this.#changes.clear();
    } catch {
      // The changes are kept, and go with the next one.
    }
  }

  #write(others?: Bindings): void {
    let written: Bindings;
    editState(
      this.#file,
      (record = {}) => {
        const sameFile = this.#stamp && this.#stamp === fileStamp(this.#file);
        const current = recent(sameFile ? this.#bindings : bindingsIn(record));
        written = this.#withChanges(others ? new Map([...others, ...current]) : current);
        return Object.fromEntries(written);
      },
      () => {
        // Still under the lock: the stamp belongs to this write, not to another Pi's.
        this.#stamp = fileStamp(this.#file);
        this.#bindings = written;
      },
    );
  }

  /** Sets a damaged file aside, and makes one anew from all this process knows. */
  #startOver(): void {
    const aside = `${this.#file}.damaged`;
    renameSync(this.#file, aside);
    try {
      // Another Pi can have repaired it just before.
      const repaired = bindingsIn(readJsonRecord(aside, HOST_JSON_BYTES));
      this.#write(new Map([...this.#bindings, ...repaired]));
    } catch (error) {
      if (!existsSync(this.#file)) renameSync(aside, this.#file);
      throw error;
    }
  }

  /** A burst of changes is one write. */
  #persist(key: string, change: Change): void {
    this.#changes.set(key, change);
    if (this.#isQueued) return;
    this.#isQueued = true;
    queueMicrotask(() => {
      this.#isQueued = false;
      this.flush();
    });
  }

  /** Takes in the file as it is now, or says why it cannot. One that is missing or not readable takes nothing away. */
  #refresh(): string | undefined {
    const stamp = fileStamp(this.#file);
    if (stamp === this.#stamp) return undefined;
    const read = readJsonFile(this.#file, HOST_JSON_BYTES);
    if (read.state === "read") this.#bindings = this.#withChanges(bindingsIn(read.value));
    const problem = read.state === "unreadable" ? read.reason : undefined;
    this.#stamp = problem ? undefined : stamp;
    return problem;
  }

  #withChanges(stored: Bindings): Bindings {
    for (const [key, { isRemoved, patch }] of this.#changes) {
      const base = isRemoved ? undefined : stored.get(key);
      if (patch) stored.set(key, patchBinding(base ?? newBinding(key), patch));
      else stored.delete(key);
    }
    return stored;
  }
}
