import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

export type JsonRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const MAX_BYTES = 256 * 1024;
export const HOST_JSON_BYTES = 16 * 1024 * 1024;
type JsonFile =
  | { readonly state: "missing" }
  | { readonly state: "read"; readonly value: JsonRecord }
  | { readonly state: "unreadable"; readonly reason: string };

export function readJsonFile(file: string, maxBytes = MAX_BYTES): JsonFile {
  let text: string;
  try {
    if (!statSync(file).isFile()) return { state: "unreadable", reason: "it is not a regular file" };
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.size > maxBytes)
        return { state: "unreadable", reason: `it is not a regular file of at most ${maxBytes} bytes` };
      const bytes = Buffer.alloc(info.size + 1);
      if (readSync(fd, bytes) !== info.size) return { state: "unreadable", reason: "it changed while being read" };
      text = bytes.toString("utf8", 0, info.size);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    return missing ? { state: "missing" } : { state: "unreadable", reason: "it cannot be read" };
  }
  try {
    const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
    return isRecord(value) ? { state: "read", value } : { state: "unreadable", reason: "it is not a JSON object" };
  } catch {
    return { state: "unreadable", reason: "it is not valid JSON" };
  }
}

export function readJsonRecord(file: string, maxBytes?: number): JsonRecord {
  const read = readJsonFile(file, maxBytes);
  return read.state === "read" ? read.value : {};
}

function writeTarget(file: string): string {
  try {
    return realpathSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink())
      return writeTarget(resolve(dirname(file), readlinkSync(file)));
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    return join(realpathSync(dirname(file)), basename(file));
  }
}

/** Readers see the old content or the new one, also after a crash. */
export function writeFileAtomic(file: string, content: string, mode = 0o600): void {
  const target = writeTarget(file);
  const temporary = `${target}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temporary, content, { mode, flag: "wx" });
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

export function writeJsonAtomic(file: string, value: unknown): void {
  writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** Pi keeps a session for as long as the user does. What was kept beside one that nobody has opened for so long is not missed. */
const SWEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** Removes the records of old sessions from a folder that has one for each. */
export async function sweepRecords(folder: string): Promise<void> {
  for (const name of await readdir(folder).catch(() => [])) {
    if (!/^[\w-]+\.json$/.test(name)) continue;
    const file = join(folder, name);
    const { mtimeMs = Date.now() } = (await stat(file).catch(() => undefined)) ?? {};
    if (Date.now() - mtimeMs > SWEEP_MS) await rm(file, { force: true });
  }
}

function release(lock: string, owner: string): void {
  // Only the unique ticket we inspected may go. Another owner makes rmdir fail.
  try {
    rmdirSync(join(lock, owner));
    rmdirSync(lock);
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
}

function abandoned(lock: string): void {
  const [owner] = readdirSync(lock);
  if (!owner || !/^\d+-[a-f0-9]{16}$/.test(owner)) return;
  try {
    process.kill(Number(owner.split("-")[0]), 0);
    if (Date.now() - statSync(join(lock, owner)).mtimeMs < 60_000) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") return;
  }
  release(lock, owner);
}

function acquire(lock: string): string {
  const owner = `${process.pid}-${randomBytes(8).toString("hex")}`;
  const pending = lock + "." + owner;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  const deadline = performance.now() + 2000;
  mkdirSync(join(pending, owner), { recursive: true, mode: 0o700 });
  try {
    for (;;) {
      try {
        // A nonempty directory cannot replace another nonempty directory.
        renameSync(pending, lock);
        return owner;
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? ""))
          throw error;
        if (performance.now() >= deadline) throw new Error(`Timed out waiting for ${lock}`);
        try {
          abandoned(lock);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        Atomics.wait(wait, 0, 0, 10);
      }
    }
  } catch (error) {
    release(pending, owner);
    throw error;
  }
}

export function synchronous<T>(value: T): T {
  if (value instanceof Promise) {
    void value.catch(() => undefined);
    throw new Error("File edits must be synchronous.");
  }
  return value;
}

export function editJsonFile(
  file: string,
  edit: (current: JsonRecord | undefined) => JsonRecord | undefined,
  maxBytes = MAX_BYTES,
  afterWrite?: () => void,
): void {
  const target = writeTarget(file);
  const lock = target + ".orbit-lock";
  const owner = acquire(lock);
  try {
    const read = readJsonFile(target, maxBytes);
    if (read.state === "unreadable")
      throw new Error(`${file} was left as it is because ${read.reason}; fix it and try again.`);
    const next = synchronous(edit(read.state === "read" ? read.value : undefined));
    if (next === undefined) return;
    if (!existsSync(join(lock, owner))) throw new Error(`Lost the lock on ${file}`);
    const text = `${JSON.stringify(next, null, 2)}\n`;
    if (Buffer.byteLength(text) > maxBytes) throw new Error(`${file} would exceed ${maxBytes} bytes.`);
    writeFileAtomic(target, text);
    // Observe the new file before another writer can replace it. The edit is already committed.
    synchronous(afterWrite?.());
  } finally {
    release(lock, owner);
  }
}
