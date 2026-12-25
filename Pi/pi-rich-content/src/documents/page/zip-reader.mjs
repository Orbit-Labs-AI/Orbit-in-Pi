import { decode } from "./view.mjs";

export const ZIP_LIMITS = { entryBytes: 16 * 1024 ** 2, totalBytes: 32 * 1024 ** 2 };
const DIRECTORY = 0x02014b50;
const DIRECTORY_END = 0x06054b50;

export async function inflate(data, method, max) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream(method));
  const parts = [];
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.byteLength;
    if (length > max) throw new RangeError("The expanded data is too large.");
    parts.push(chunk);
  }
  const result = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    result.set(part, at);
    at += part.length;
  }
  return result;
}

export function directory(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  const minimum = Math.max(0, end - 65535);
  while (end >= minimum && view.getUint32(end, true) !== DIRECTORY_END) end--;
  if (end < minimum) return;
  return {
    offset: view.getUint32(end + 16, true),
    size: view.getUint32(end + 12, true),
    count: view.getUint16(end + 10, true),
  };
}

export function* entries(bytes, count) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const utf8 = new TextDecoder();
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== DIRECTORY) throw new Error("Invalid ZIP directory.");
    const [name, extra, comment] = [28, 30, 32].map((n) => view.getUint16(at + n, true));
    const flags = view.getUint16(at + 8, true);
    const label = bytes.subarray(at + 46, at + 46 + name);
    if (at + 46 + name + extra + comment > bytes.length) throw new Error("Truncated ZIP entry.");
    yield {
      name: flags & 0x800 ? utf8.decode(label) : decode(label),
      encrypted: !!(flags & 1),
      method: view.getUint16(at + 10, true),
      size: view.getUint32(at + 20, true),
      expanded: view.getUint32(at + 24, true),
      local: view.getUint32(at + 42, true),
    };
    at += 46 + name + extra + comment;
  }
}

/** The directory never leaves memory, and only the requested entries are inflated. */
export class ZipReader {
  #bytes;
  #remaining = ZIP_LIMITS.totalBytes;
  #files = new Map();
  #lower = new Map();

  constructor(bytes) {
    this.#bytes = bytes;
    const dir = directory(bytes);
    if (!dir) return;
    if (dir.count > 20_000) throw new RangeError("The archive exceeds 20,000 entries.");
    for (const file of entries(bytes.subarray(dir.offset, dir.offset + dir.size), dir.count)) {
      this.#files.set(file.name, file);
      this.#lower.set(file.name.toLowerCase(), file.name);
    }
  }

  get entries() {
    return [...this.#files.values()];
  }

  get names() {
    return [...this.#lower.keys()];
  }

  async read(name) {
    const file = this.#files.get(name) ?? this.#files.get(this.#lower.get(name.toLowerCase()));
    if (!file) return;
    const { encrypted, method, size, local, expanded } = file;
    const view = new DataView(this.#bytes.buffer, this.#bytes.byteOffset, this.#bytes.byteLength);
    if (local + 30 > this.#bytes.length || view.getUint32(local, true) !== 0x04034b50)
      throw new Error("Invalid ZIP entry.");
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (encrypted || ![0, 8].includes(method)) throw new Error("Encrypted or unsupported ZIP entry.");
    if (expanded > ZIP_LIMITS.entryBytes || expanded > this.#remaining || start + size > this.#bytes.length)
      throw new RangeError("The ZIP entry is too large or incomplete.");
    this.#remaining -= expanded;
    const data = this.#bytes.subarray(start, start + size);
    const result = method === 0 ? data : await inflate(data, "deflate-raw", expanded);
    if (result.length !== expanded) throw new Error("Incorrect ZIP entry size.");
    return result;
  }

  async text(name) {
    return new TextDecoder().decode(await this.read(name));
  }
}
