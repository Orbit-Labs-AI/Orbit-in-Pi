import { lstatSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEMP_PREFIX } from "../identity.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** The purposes are spelled out in the visual worker too, which cannot import this. */
const NAME = new RegExp(`^${TEMP_PREFIX}-(?:preview|visual|page|viewer)-[A-Za-z0-9]+$`);
const OWNER_MARKER = ".owner-pid";
// macOS Unix socket addresses have room for 103 bytes, including the temporary name and /v.
const socketBase = (temp: string): string => (Buffer.byteLength(temp) < 78 ? temp : "/tmp");

/** A private folder that another Pi's start and uninstall leave alone while this process lives. */
export async function ownedFolder(purpose: "preview" | "page" | "viewer"): Promise<string> {
  const parent = purpose === "viewer" ? socketBase(tmpdir()) : tmpdir();
  const folder = await mkdtemp(join(parent, `${TEMP_PREFIX}-${purpose}-`));
  await writeFile(join(folder, OWNER_MARKER), `${process.pid}\n`, { mode: 0o600 });
  return folder;
}

function ownerOf(folder: string): "alive" | "dead" | "unknown" {
  let pid: number;
  try {
    pid = Number.parseInt(readFileSync(join(folder, OWNER_MARKER), "utf8"), 10);
  } catch {
    return "unknown";
  }
  if (!Number.isSafeInteger(pid) || pid <= 0) return "unknown";
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM" ? "alive" : "dead";
  }
}

function isAbandoned(folder: string, olderThanMs: number, now: number): boolean {
  try {
    const info = lstatSync(folder);
    // In a shared /tmp the folders of other users stay.
    if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid())) return false;
    const owner = ownerOf(folder);
    return owner === "unknown" ? now - info.mtimeMs >= olderThanMs : owner === "dead";
  } catch {
    return false;
  }
}

/** Folders of this user that no running Pi uses. The age guards those without a marker, whose owner nobody knows. */
export function abandonedFolders(temp = tmpdir(), olderThanMs = 0, now = Date.now()): string[] {
  let names: string[];
  try {
    names = readdirSync(temp);
  } catch {
    return [];
  }
  const local = names
    .filter((name) => NAME.test(name))
    .map((name) => join(temp, name))
    .filter((folder) => isAbandoned(folder, olderThanMs, now));
  const base = socketBase(temp);
  if (base === temp || temp !== tmpdir()) return local;
  return local.concat(
    abandonedFolders(base, olderThanMs, now).filter((path) => path.startsWith(join(base, TEMP_PREFIX + "-viewer-"))),
  );
}

/** Removes what crashed sessions left behind; a running one deletes its own folders. */
export function sweepAbandoned(temp?: string): void {
  for (const folder of abandonedFolders(temp, 7 * DAY_MS)) {
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 2 });
    } catch {
      // The next start tries again.
    }
  }
}

/** Files handed to other applications, in one private folder that goes with the session. */
export class TemporaryFiles {
  #folder: Promise<string> | undefined;
  #count = 0;
  #closed = false;

  /** Fails once the session is over: nothing would remove the file any more. */
  async write(name: string, data: string | Buffer): Promise<string> {
    if (this.#closed) throw new Error("The session has ended.");
    this.#folder ??= ownedFolder("preview");
    const plain = name.replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(-80);
    const path = join(await this.#folder, `${++this.#count}-${plain}`);
    await writeFile(path, data, { mode: 0o600 });
    return path;
  }

  async dispose(): Promise<void> {
    this.#closed = true;
    const folder = await this.#folder?.catch(() => undefined);
    if (folder) await rm(folder, { recursive: true, force: true }).catch(() => undefined);
  }
}
