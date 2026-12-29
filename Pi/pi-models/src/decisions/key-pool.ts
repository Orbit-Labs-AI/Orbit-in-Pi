import { isDeepStrictEqual } from "node:util";
import { storedKey, type AuthFile } from "../host/auth-file.ts";
import { fillTemplate, isCommand } from "../host/key-template.ts";
import { matchesSlot } from "../host/slot-patterns.ts";
import type { JsonRecord } from "../kit/json.ts";

/** A key and the auth.json slot it came from. Only the slot is ever shown. */
export interface KeySlot {
  readonly id: string;
  readonly key: string;
}

interface PoolSlots {
  /** The decisions provider's own slot, which /login fills. */
  readonly own: string;
  /** Serves when no other slot does. */
  readonly fallback: string;
  patterns(): readonly string[];
}

type Lookup = (slot: string) => Promise<string | undefined>;
interface Command {
  key?: string;
  pending?: Promise<string | undefined>;
}

async function lookup(resolve: Lookup, id: string): Promise<string | undefined> {
  try {
    return (await resolve(id))?.trim();
  } catch {
    // A failed command withdraws the old key without disabling the other slots.
    return undefined;
  }
}

/** Slots without a number come last. */
const numberOf = (id: string): number => Number(/\d+$/.exec(id)?.[0] ?? Number.MAX_SAFE_INTEGER);
const byNumber = (a: string, b: string): number => numberOf(a) - numberOf(b) || a.localeCompare(b);

/** The Gemini keys in auth.json, tried in turns. One that failed rests: it is tried only after all others. */
export class KeyPool {
  readonly #auth: AuthFile;
  readonly #slots: PoolSlots;
  readonly #now: () => number;
  readonly #resolved = new Map<string, Command>();
  #source: Readonly<JsonRecord> = {};
  readonly #restingUntil = new Map<string, number>();
  #turn = 0;

  constructor(auth: AuthFile, slots: PoolSlots, now = Date.now) {
    this.#auth = auth;
    this.#slots = slots;
    this.#now = now;
  }

  /** Each key once, however many slots hold it. */
  get keys(): readonly KeySlot[] {
    const entries = this.#entries();
    const found = this.#usable(entries, this.#members(entries));
    const keys = found.length ? found : this.#usable(entries, [this.#slots.fallback]);
    if (this.#restingUntil.size) {
      const present = new Set(keys.map(({ key }) => key));
      const now = this.#now();
      for (const [key, until] of this.#restingUntil)
        if (!present.has(key) || until <= now) this.#restingUntil.delete(key);
    }
    return keys;
  }

  get hasCommands(): boolean {
    return this.#commands(this.#entries()).length > 0;
  }

  /** The order in which one request tries the keys. */
  inTurn(): KeySlot[] {
    const { keys } = this;
    const start = keys.length ? this.#turn++ % keys.length : 0;
    const now = this.#now();
    const ready = ({ key }: KeySlot): number => Math.max(now, this.#restingUntil.get(key) ?? 0);
    return [...keys.slice(start), ...keys.slice(0, start)].sort((a, b) => ready(a) - ready(b));
  }

  rest({ key }: KeySlot, ms: number): void {
    this.#restingUntil.set(key, this.#now() + ms);
  }

  recover({ key }: KeySlot): void {
    this.#restingUntil.delete(key);
  }

  /** Pi runs the commands. It hands over the provider's own key with a request, so only then is that one replaced. */
  async resolveCommands(resolve: Lookup, ownKey?: string): Promise<void> {
    const entries = this.#entries();
    for (const id of this.#commands(entries)) {
      if (id === this.#slots.own) {
        if (ownKey) this.#resolved.set(id, { key: ownKey });
        continue;
      }
      if (this.#source !== entries && !isDeepStrictEqual(entries[id], this.#source[id])) continue;
      const command: Command = this.#resolved.get(id) ?? {};
      this.#resolved.set(id, command);
      const pending = (command.pending ??= lookup(resolve, id));
      const key = await pending;
      this.#entries();
      if (command.pending === pending) {
        command.key = key;
        delete command.pending;
      }
    }
  }

  #entries(): Readonly<JsonRecord> {
    const entries = this.#auth.read();
    if (entries !== this.#source) {
      for (const id of this.#resolved.keys())
        if (!isDeepStrictEqual(entries[id], this.#source[id])) this.#resolved.delete(id);
      this.#source = entries;
    }
    return entries;
  }

  #members(entries: Readonly<JsonRecord>): string[] {
    const { own, patterns } = this.#slots;
    const names = patterns();
    return Object.keys(entries)
      .filter((id) => id === own || names.some((pattern) => matchesSlot(pattern, id)))
      .sort(byNumber);
  }

  #commands(entries: Readonly<JsonRecord>): string[] {
    const ids = new Set([...this.#members(entries), this.#slots.fallback]);
    return [...ids].filter((id) => isCommand(storedKey(entries[id])?.key ?? ""));
  }

  #usable(entries: Readonly<JsonRecord>, ids: string[]): KeySlot[] {
    const found = new Map<string, KeySlot>();
    for (const id of ids) {
      const key = this.#keyOf(id, entries[id]);
      if (key && !found.has(key)) found.set(key, { id, key });
    }
    return [...found.values()];
  }

  #keyOf(id: string, entry: unknown): string | undefined {
    const stored = storedKey(entry);
    if (!stored) return undefined;
    const { key, env } = stored;
    if (!isCommand(key)) return fillTemplate(key, (name) => env.get(name) || process.env[name])?.trim();
    return this.#resolved.get(id)?.key;
  }
}
