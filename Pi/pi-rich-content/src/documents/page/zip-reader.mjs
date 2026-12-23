export const ZIP_LIMITS = { entryBytes: 16 * 1024 ** 2, totalBytes: 32 * 1024 ** 2 };
const DIRECTORY = 0x02014b50;
const DIRECTORY_END = 0x06054b50;

/** The texts in a ZIP archive, read one at a time: looking for a formula must not cost what reading a workbook does. */
export class ZipReader {
  #bytes;
  #remaining = ZIP_LIMITS.totalBytes;
  /** Where each file is, by its name in small letters: the names inside an Office file do not differ by case. */
  #files = new Map();

  constructor(bytes) {
    this.#bytes = bytes;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = bytes.length - 22;
    while (end >= 0 && view.getUint32(end, true) !== DIRECTORY_END) end -= 1;
    if (end < 0) return;
    let at = view.getUint32(end + 16, true);
    while (at + 46 <= bytes.length && view.getUint32(at, true) === DIRECTORY) {
      const [name, extra, comment] = [28, 30, 32].map((offset) => view.getUint16(at + offset, true));
      const start = view.getUint32(at + 42, true);
      this.#files.set(new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + name)).toLowerCase(), {
        packed: view.getUint16(at + 10, true) !== 0,
        size: view.getUint32(at + 20, true),
        expanded: view.getUint32(at + 24, true),
        // The name and the extra field in front of the data have lengths of their own.
        start: start + 30 + view.getUint16(start + 26, true) + view.getUint16(start + 28, true),
      });
      at += 46 + name + extra + comment;
    }
  }

  get names() {
    return [...this.#files.keys()];
  }

  /** Empty for a file that is not there. */
  async text(name) {
    const file = this.#files.get(name.toLowerCase());
    if (!file) return "";
    const { packed, size, start, expanded } = file;
    const length = packed ? expanded : size;
    if (length > ZIP_LIMITS.entryBytes || length > this.#remaining)
      throw new RangeError("the workbook is too large to calculate");
    this.#remaining -= length;
    const data = this.#bytes.subarray(start, start + size);
    const decoder = new TextDecoder();
    if (!packed) return decoder.decode(data);
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    let text = "";
    let received = 0;
    for await (const chunk of stream) {
      received += chunk.byteLength;
      if (received > length) throw new RangeError("the worksheet exceeds its declared size");
      text += decoder.decode(chunk, { stream: true });
    }
    return text + decoder.decode();
  }
}
