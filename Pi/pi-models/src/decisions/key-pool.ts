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

/** Slots without a number come last. */
const numberOf = (id: string): number => Number(/\d+$/.exec(id)?.[0] ?? Number.MAX_SAFE_INTEGER);
const byNumber = (a: string, b: string): number => numberOf(a) - numberOf(b) || a.localeCompare(b);

/** The Gemini keys in auth.json, tried in turns. One that failed rests: it is tried only after all others. */
export class KeyPool {
  readonly #auth: AuthFile;
  readonly #slots: PoolSlots;
  readonly #now: () => number;
  readonly #resolved = new Map<string, string>();
  #source: Readonly<JsonRecord> = {};
  #revision = 0;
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
    return found.length ? found : this.#usable(entries, [this.#slots.fallback]);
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
  async resolveCommands(resolve: (slot: string) => Promise<string | undefined>, ownKey?: string): Promise<void> {
    const entries = this.#entries();
    const revision = ++this.#revision;
    const ids = this.#commands(entries);
    if (ownKey && ids.includes(this.#slots.own)) this.#resolved.set(this.#slots.own, ownKey);
    for (const id of ids) {
      if (id === this.#slots.own) continue;
      let key;
      try {
        key = await resolve(id);
      } catch {
        key = undefined;
      }
      if (revision !== this.#revision || entries !== this.#entries()) return;
      if (key) this.#resolved.set(id, key);
      else this.#resolved.delete(id);
    }
  }

  #entries(): Readonly<JsonRecord> {
    const entries = this.#auth.read();
    if (entries !== this.#source) {
      for (const id of this.#resolved.keys())
        if (JSON.stringify(entries[id]) !== JSON.stringify(this.#source[id])) this.#resolved.delete(id);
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
    return this.#resolved.get(id);
  }
}
