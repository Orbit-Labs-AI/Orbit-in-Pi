import { constants } from "node:fs";
import { open, readdir, type FileHandle } from "node:fs/promises";
import { MAX_RECORD_BYTES } from "../protocol.mjs";

export function hasCode(error: unknown, ...codes: string[]): boolean {
  return error instanceof Error && "code" in error && codes.includes(String(error.code));
}

/** Opens a file itself, never through a link: one committed to a repository could point at any file of the user. */
export async function openOwnFile(path: string): Promise<FileHandle> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) throw new Error(`${path} is not a regular file`);
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function readRecord<T>(path: string, accepts: (value: unknown) => value is T): Promise<T | undefined> {
  let handle: FileHandle;
  try {
    handle = await openOwnFile(path);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
  try {
    if ((await handle.stat()).size > MAX_RECORD_BYTES) throw new Error(`${path} is larger than a task record can be`);
    const value: unknown = JSON.parse(await handle.readFile("utf8"));
    if (!accepts(value)) throw new Error(`${path} is not a task record`);
    return value;
  } finally {
    await handle.close();
  }
}

export async function foldersIn(path: string): Promise<string[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.flatMap((entry) => (entry.isDirectory() ? entry.name : [])).sort();
  } catch (error) {
    if (hasCode(error, "ENOENT")) return [];
    throw error;
  }
}
