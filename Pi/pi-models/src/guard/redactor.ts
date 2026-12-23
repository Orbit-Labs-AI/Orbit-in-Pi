import { isUtf8 } from "node:buffer";
import type { SecretIndex } from "./secret-index.ts";

const MAX_DEPTH = 64;

/** What holds no secret stays the same object. */
export class Redactor {
  readonly #index: SecretIndex;
  readonly #seen = new Map<object, unknown>();

  constructor(index: SecretIndex) {
    this.#index = index;
  }

  clean(value: unknown, depth = 0): unknown {
    if (typeof value === "string") return this.#index.redact(value);
    if (typeof value !== "object" || value === null || value instanceof Date) return value;
    if (depth > MAX_DEPTH) return "[nested data omitted]";
    if (this.#seen.has(value)) return this.#seen.get(value);
    this.#seen.set(value, "[circular reference]");
    const cleaned = this.#cleanObject(value, (item) => this.clean(item, depth + 1));
    this.#seen.set(value, cleaned);
    return cleaned;
  }

  #cleanObject(value: object, clean: (item: unknown) => unknown): unknown {
    if (ArrayBuffer.isView(value))
      return this.#cleanBytes(value, Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    if (value instanceof ArrayBuffer) return this.#cleanBytes(value, Buffer.from(value));
    // A changed key can collide with a marker already present in the same collection.
    if (value instanceof Set) {
      const items = new Set();
      let same = true;
      for (const item of value) {
        const next = clean(item);
        items.add(next);
        same &&= Object.is(item, next);
      }
      return same ? value : items;
    }
    if (value instanceof Map) {
      const entries = new Map();
      let same = true;
      for (const [key, item] of value) {
        const name = clean(key),
          next = clean(item);
        entries.set(name, next);
        same &&= Object.is(key, name) && Object.is(item, next);
      }
      return same ? value : entries;
    }
    if ("toJSON" in value && typeof value.toJSON === "function") return clean(value.toJSON());
    if (Array.isArray(value)) {
      const items = value.map(clean);
      return items.every((item, index) => item === Object.getOwnPropertyDescriptor(value, index)?.value)
        ? value
        : items;
    }
    let same = true;
    const entries = Object.entries(value).map(([name, item]) => {
      const entry = [this.#index.redact(name), clean(item)] as const;
      same &&= entry[0] === name && entry[1] === item && !Object.getOwnPropertyDescriptor(value, name)?.get;
      return entry;
    });
    return same ? value : Object.fromEntries(entries);
  }

  #cleanBytes(value: object, bytes: Buffer): unknown {
    const found =
      this.#index.holdsAny(bytes.toString("utf8")) ||
      (!isUtf8(bytes) && this.#index.holdsAny(bytes.toString("latin1")));
    return found ? "[redacted binary data]" : value;
  }
}
