import { randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import { chmod, lstat, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { orUndefined } from "../async.ts";

const GROUP_WRITES = 0o020;
const EVERYONE_WRITES = 0o002;
const STICKY = 0o1000;

interface Ids {
  readonly uid?: number | undefined;
  readonly gid?: number | undefined;
}

const ownIds = (): Ids => ({ uid: process.getuid?.(), gid: process.getgid?.() });

/**
 * Whether other users can rename what a folder holds. The sticky bit keeps them to their own entries, and a group with
 * the id of its user (Linux's default, with umask 002) holds nobody else; macOS's staff and a team's group do.
 */
export function othersMayWrite({ mode, gid }: Pick<Stats, "mode" | "gid">, ids: Ids = ownIds()): boolean {
  if (ids.uid === undefined || mode & STICKY) return false;
  if (mode & EVERYONE_WRITES) return true;
  return Boolean(mode & GROUP_WRITES) && !(gid === ids.gid && ids.gid === ids.uid);
}

/** File systems without Unix permissions (WSL /mnt/c, exFAT, SMB) show every folder as writable by all. */
async function ignoresPermissions(folder: string): Promise<boolean> {
  const probe = join(folder, `.mode-probe-${process.pid}-${randomUUID()}`);
  try {
    await writeFile(probe, "", { mode: 0o600, flag: "wx" });
    await orUndefined(chmod(probe, 0o600));
    return Boolean((await lstat(probe)).mode & EVERYONE_WRITES);
  } catch {
    return false;
  } finally {
    await orUndefined(rm(probe, { force: true }));
  }
}

function assertOwn(folder: string, info: Stats): void {
  if (info.isDirectory() && [undefined, info.uid].includes(process.getuid?.())) return;
  throw new Error(`${folder} is a link or belongs to another user; background tasks are not stored there.`);
}

/**
 * A folder of the store: this user's own, never a link (a repository could point it at ~/.ssh), closed to others. One
 * that is open only because of the umask is closed instead of refused.
 */
export async function closeToOthers(folder: string): Promise<void> {
  const info = await lstat(folder);
  assertOwn(folder, info);
  if (!(info.mode & (GROUP_WRITES | EVERYONE_WRITES))) return;
  await orUndefined(chmod(folder, 0o700));
  if (!((await lstat(folder)).mode & EVERYONE_WRITES) || (await ignoresPermissions(folder))) return;
  throw new Error(`${folder} is writable by others; background tasks are not stored there.`);
}

/**
 * The project and its .pi: whoever may write to one of them could put a store of their own in place of the checked one,
 * and the runner would run its commands.
 */
export async function assertSafeProject(piFolder: string): Promise<void> {
  const info = await orUndefined(lstat(piFolder));
  if (info) assertOwn(piFolder, info);
  const project = dirname(piFolder);
  const folders = [
    { folder: piFolder, info },
    { folder: project, info: await orUndefined(stat(project)) },
  ];
  for (const { folder, info: found } of folders) {
    if (!found || !othersMayWrite(found) || (await ignoresPermissions(folder))) continue;
    throw new Error(
      `${folder} can be changed by other users (it is writable by its group or by everyone); background tasks are not stored there. chmod go-w ${folder} keeps them out.`,
    );
  }
}
