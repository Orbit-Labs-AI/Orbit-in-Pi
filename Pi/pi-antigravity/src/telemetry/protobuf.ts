/** A field of a protobuf message: a number, or bytes that can be a message themselves. */
interface ProtoField {
  readonly field: number;
  readonly value?: number;
  readonly bytes?: Buffer;
}

/** Reads a buffer from its start; every read gives undefined instead of running past the end. */
class Cursor {
  readonly #bytes: Buffer;
  #at = 0;

  constructor(bytes: Buffer) {
    this.#bytes = bytes;
  }

  get done(): boolean {
    return this.#at >= this.#bytes.length;
  }

  varint(): bigint | undefined {
    let value = 0n;
    for (let shift = 0n; shift <= 70n; shift += 7n) {
      const byte = this.#bytes[this.#at++];
      if (byte === undefined) return undefined;
      value |= BigInt(byte & 0x7f) << shift;
      if (!(byte & 0x80)) return value;
    }
    return undefined;
  }

  take(length: number): Buffer | undefined {
    if (length < 0 || this.#at + length > this.#bytes.length) return undefined;
    this.#at += length;
    return this.#bytes.subarray(this.#at - length, this.#at);
  }
}

/** The fields of a message, as far as it can be read. AGY's messages have no published schema, so fields go by number. */
export function decode(bytes: Buffer | undefined): ProtoMessage {
  const cursor = new Cursor(bytes ?? Buffer.alloc(0));
  const fields: ProtoField[] = [];
  while (!cursor.done) {
    const tag = Number(cursor.varint() ?? 0n);
    const [field, wire] = [tag >>> 3, tag & 7];
    if (field === 0) break;
    if (wire === 0) {
      const value = cursor.varint();
      if (value === undefined) break;
      fields.push({ field, value: Number(BigInt.asIntN(64, value)) });
    } else if (wire === 2) {
      const content = cursor.take(Number(cursor.varint() ?? -1n));
      if (!content) break;
      fields.push({ field, bytes: content });
    } else if ((wire !== 1 && wire !== 5) || !cursor.take(wire === 1 ? 8 : 4)) break;
  }
  return new ProtoMessage(fields);
}

export class ProtoMessage {
  readonly #fields: readonly ProtoField[];

  constructor(fields: readonly ProtoField[]) {
    this.#fields = fields;
  }

  number(field: number): number | undefined {
    return this.#fields.find((item) => item.field === field)?.value;
  }

  text(field: number): string {
    return this.#bytes(field)?.toString("utf8") ?? "";
  }

  message(field: number): ProtoMessage {
    return decode(this.#bytes(field));
  }

  messages(field: number): ProtoMessage[] {
    return this.#fields.flatMap((item) => (item.field === field && item.bytes ? [decode(item.bytes)] : []));
  }

  /** A `Timestamp` or `Duration` in milliseconds. */
  milliseconds(field: number): number | null {
    if (!this.#bytes(field)?.length) return null;
    const time = this.message(field);
    const [seconds, nanos] = [time.number(1) ?? 0, time.number(2) ?? 0];
    return seconds >= 0 && nanos >= 0 ? seconds * 1000 + nanos / 1e6 : null;
  }

  #bytes(field: number): Buffer | undefined {
    return this.#fields.find((item) => item.field === field)?.bytes;
  }
}

export function blob(value: unknown): Buffer | undefined {
  return value instanceof Uint8Array ? Buffer.from(value.buffer, value.byteOffset, value.byteLength) : undefined;
}
