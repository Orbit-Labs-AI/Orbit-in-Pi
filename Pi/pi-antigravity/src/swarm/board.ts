import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { asNonNegInt, plainObject } from "../values.ts";

/** Only the newest number matters, so of a long board no more than its end is read. */
const MAX_READ_BYTES = 256n * 1024n;

function sequenceOf(line: string): number | undefined {
  try {
    return asNonNegInt(plainObject(JSON.parse(line))?.seq);
  } catch {
    return undefined;
  }
}

/** The newest sequence number of an append-only board.jsonl, read from the bytes added since the last look. */
export class BoardTail {
  #inode = -1n;
  #offset = 0n;
  #head = 0;

  read(file: string): number {
    let added: Buffer;
    try {
      added = this.#readAdded(file);
    } catch {
      return this.#head;
    }
    const end = added.lastIndexOf(0x0a) + 1;
    const lines = added.subarray(0, end).toString("utf8").split("\n");
    this.#head = lines.map(sequenceOf).findLast((sequence) => sequence !== undefined) ?? this.#head;
    this.#offset += BigInt(end);
    // A last line without its end is counted now, and read again once it is whole.
    return sequenceOf(added.subarray(end).toString("utf8")) ?? this.#head;
  }

  #readAdded(file: string): Buffer {
    const descriptor = openSync(file, "r");
    try {
      // The size of what is open: the file can be replaced after a look at its path.
      const { ino, size } = fstatSync(descriptor, { bigint: true });
      if (ino !== this.#inode || size < this.#offset) {
        this.#inode = ino;
        this.#offset = 0n;
        this.#head = 0;
      }
      if (size - this.#offset > MAX_READ_BYTES) this.#offset = size - MAX_READ_BYTES;
      const added = Buffer.alloc(Number(size - this.#offset));
      readSync(descriptor, added, 0, added.length, Number(this.#offset));
      return added;
    } finally {
      closeSync(descriptor);
    }
  }
}
