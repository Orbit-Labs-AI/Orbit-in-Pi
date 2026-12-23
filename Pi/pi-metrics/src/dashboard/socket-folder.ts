import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const PREFIX = "pm-";
const SOCKET = "s.sock";
/** macOS allows 104 bytes for the path of a socket, which a long temporary folder alone can use up. */
const MAX_BASE = 75;

const remove = (path: string): void => rmSync(path, { recursive: true, force: true });

/** A folder nobody else can enter, with the socket of a dashboard and what its program needs. It ends with Pi at the latest. */
export class SocketFolder {
  readonly path: string;
  readonly socket: string;
  readonly #atExit = (): void => remove(this.path);

  constructor(base = tmpdir()) {
    this.path = mkdtempSync(join(Buffer.byteLength(base) <= MAX_BASE ? base : "/tmp", PREFIX));
    this.socket = join(this.path, SOCKET);
    process.once("exit", this.#atExit);
  }

  remove(): void {
    process.off("exit", this.#atExit);
    remove(this.path);
  }

  /** Removes the folder of a Pi that was killed and could not do it. */
  static removeOf(socket: string): void {
    const path = dirname(socket);
    if (basename(socket) === SOCKET && basename(path).startsWith(PREFIX)) remove(path);
  }
}
