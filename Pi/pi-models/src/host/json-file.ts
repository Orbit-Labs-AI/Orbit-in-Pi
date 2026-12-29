import { statSync } from "node:fs";
import { HOST_JSON_BYTES, readJsonFile, type JsonRecord } from "../kit/json.ts";

const EMPTY: Readonly<JsonRecord> = Object.freeze({});

/** Pi rewrites the file in place. A partial JSON document must not evict the last complete snapshot. */
export class JsonFile {
  readonly path: string;
  #stamp: string | undefined;
  #content = EMPTY;
  #blocked = false;
  #onSnapshot?: (snapshot: Readonly<JsonRecord>) => void;

  constructor(path: string) {
    this.path = path;
  }

  observeSnapshots(accept: (snapshot: Readonly<JsonRecord>) => void): void {
    accept(this.read());
    this.#onSnapshot = accept;
  }

  get blocked(): boolean {
    return this.#blocked;
  }

  read(): Readonly<JsonRecord> {
    let info;
    try {
      info = statSync(this.path, { bigint: true, throwIfNoEntry: false });
    } catch {
      this.#blocked = true;
      return EMPTY;
    }
    if (!info) {
      this.#blocked = false;
      this.#stamp = undefined;
      this.#content = EMPTY;
      return this.#content;
    }
    const { ino, size, mtimeNs, ctimeNs } = info;
    const stamp = `${ino}:${size}:${mtimeNs}:${ctimeNs}`;
    if (stamp === this.#stamp && !this.#blocked) return this.#content;
    const read = readJsonFile(this.path, HOST_JSON_BYTES);
    this.#blocked = read.state === "unreadable" && (!this.#stamp || !info.isFile() || size > HOST_JSON_BYTES);
    if (read.state === "read") {
      this.#onSnapshot?.(read.value);
      this.#stamp = stamp;
      this.#content = read.value;
    }
    return this.#blocked ? EMPTY : this.#content;
  }
}
