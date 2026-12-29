import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { HOST_JSON_BYTES } from "../kit/json.ts";
import { plainText } from "../kit/text.ts";
import { plainAgyLine } from "../text/plain.ts";
import { redactSecrets } from "../text/redact.ts";
import { asNonNegInt, asString, jsonObject } from "../values.ts";

export interface BoardPost {
  readonly seq: number;
  readonly author: string;
  readonly text: string;
  /** 0 when AGY did not say it. */
  readonly at: number;
  /** The task a new worker starts with. */
  readonly isBrief: boolean;
}

/** `2026-12-24 18:31:16`, in the zone of this machine. */
const timeOf = (time: unknown): number => Date.parse((asString(time) ?? "").replace(" ", "T")) || 0;

function postIn(line: string): BoardPost | undefined {
  const { seq, agent, text, time, kind } = jsonObject(line) ?? {};
  const number = asNonNegInt(seq);
  if (number === undefined) return undefined;
  return {
    seq: number,
    author: plainAgyLine(asString(agent) ?? "", 80),
    text: redactSecrets(plainText(asString(text) ?? "")).trim(),
    at: timeOf(time),
    isBrief: kind === "brief",
  };
}

/** An append-only board.jsonl. Every look reads only what was added since the last one. */
export class Board {
  readonly #file: string;
  #posts: readonly BoardPost[] = [];
  #inode = -1n;
  #offset = 0;

  constructor(file: string) {
    this.#file = file;
  }

  get posts(): readonly BoardPost[] {
    return this.#posts;
  }

  look(): void {
    let added: Buffer;
    try {
      added = this.#readAdded();
    } catch {
      // There is none yet, or AGY replaces it right now.
      return;
    }
    const end = added.lastIndexOf(0x0a) + 1;
    this.#offset += end;
    const head = this.#posts.at(-1)?.seq ?? -1;
    // A last line without its end counts once it is whole, and is read again then.
    const lines = added.toString("utf8").split("\n");
    const posts = lines
      .flatMap((line) => postIn(line) ?? [])
      .sort((a, b) => a.seq - b.seq)
      .filter(({ seq }, i, all) => seq > head && seq !== all[i - 1]?.seq);
    if (posts.length) this.#posts = [...this.#posts, ...posts];
  }

  #readAdded(): Buffer {
    const descriptor = openSync(this.#file, "r");
    try {
      // The size of what is open: the file can be replaced after a look at its path.
      const { ino, size: bytes } = fstatSync(descriptor, { bigint: true });
      const size = Number(bytes);
      if (ino !== this.#inode || size < this.#offset) {
        this.#inode = ino;
        this.#offset = 0;
        this.#posts = [];
      }
      // Of a board beyond every measure, its end.
      this.#offset = Math.max(this.#offset, size - HOST_JSON_BYTES);
      const added = Buffer.alloc(size - this.#offset);
      return added.subarray(0, readSync(descriptor, added, 0, added.length, this.#offset));
    } finally {
      closeSync(descriptor);
    }
  }
}
