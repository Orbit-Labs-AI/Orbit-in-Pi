// Also used by Node workers, which cannot import TypeScript inside a published package.
export class ByteCache {
  #entries = new Map();
  #maxEntries;
  #maxBytes;
  #unread;
  #bytes = 0;

  constructor(maxEntries, maxBytes, unread) {
    this.#unread = unread;
    this.#maxEntries = maxEntries;
    this.#maxBytes = maxBytes;
  }

  get size() {
    return this.#entries.size;
  }
  get bytes() {
    return this.#bytes;
  }

  // An entry may hold an unsuccessful result (null or undefined).
  entry(key, refresh = true) {
    const entry = this.#entries.get(key);
    if (entry) entry.read = true;
    if (entry && refresh) {
      this.#entries.delete(key);
      this.#entries.set(key, entry);
    }
    return entry;
  }

  /** A look, which does not count as a delivery. */
  peek(key) {
    return this.#entries.get(key);
  }

  *values() {
    for (const entry of this.#entries.values()) yield entry.value;
  }

  set(key, value, cost) {
    this.#remove(key);
    if (cost > this.#maxBytes) return;
    this.#entries.set(key, { value, cost, read: false });
    this.#bytes += cost;
    while (this.size > this.#maxEntries || this.#bytes > this.#maxBytes) {
      this.#remove(this.#entries.keys().next().value);
    }
  }

  #remove(key) {
    const entry = this.#entries.get(key);
    if (entry) {
      this.#bytes -= entry.cost;
      if (!entry.read) this.#unread?.(key, entry.value);
      this.#entries.delete(key);
    }
  }

  clear() {
    this.#entries.clear();
    this.#bytes = 0;
  }
}

// Remember evictions and failures across repaints, but never turn a size limit into a lifetime quota.
export function recordAttempt(history, key, limit, pending) {
  history.add(key);
  if (history.size <= limit) return;
  for (const old of history) {
    if (pending?.has(old)) continue;
    history.delete(old);
    break;
  }
}
