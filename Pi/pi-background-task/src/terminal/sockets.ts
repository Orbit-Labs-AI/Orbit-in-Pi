import { existsSync } from "node:fs";
import { lstat, readdir, unlink } from "node:fs/promises";
import { createConnection } from "node:net";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { orUndefined } from "../async.ts";
import { processState } from "../kit/process-state.ts";
import { isAlive, pidOf } from "../protocol.mjs";

const SOCKET = /^pi-bg-run_\d{8}T\d{9}_p\d+_[0-9a-f]{6}$/;

/** Where the servers of this process listen: only a running one tells, and it is gone with its last task. */
export const socketPaths = (): Map<string, string> =>
  processState(
    "orbit.pi-background-task.socket-paths",
    () => new Map<string, string>(),
    (value): value is Map<string, string> => value instanceof Map,
  );

/** A refused connection proves that nobody listens; a timeout or a failed tmux command does not. */
function refusesConnections(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const client = createConnection(path);
    const answer = (dead: boolean): void => {
      client.destroy();
      resolve(dead);
    };
    client.once("error", (error: NodeJS.ErrnoException) => answer(error.code === "ECONNREFUSED"));
    client.once("connect", () => answer(false));
    client.setTimeout(250, () => answer(false));
  });
}

async function removeIfDead(path: string, uid: number): Promise<void> {
  const socket = await lstat(path);
  if (!socket.isSocket() || socket.uid !== uid || !(await refusesConnections(path))) return;
  const now = await lstat(path);
  if (now.dev === socket.dev && now.ino === socket.ino && now.ctimeMs === socket.ctimeMs) await unlink(path);
}

/**
 * Removes the socket of a server that ended, and those that servers of exited Pi processes left beside it. Only in the
 * private folder tmux keeps for this user, and only sockets that carry the names this package gives them.
 */
export async function removeDeadSockets(path: string, name: string): Promise<void> {
  const uid = process.getuid?.();
  const folder = dirname(path);
  if (uid === undefined || basename(path) !== name || basename(folder) !== `tmux-${uid}`) return;
  const info = await lstat(folder);
  if (!info.isDirectory() || info.uid !== uid || info.mode & 0o022) return;
  // kill-server can return while the server still closes its socket.
  for (let attempt = 0; attempt < 5 && existsSync(path); attempt += 1) {
    if (attempt) await delay(25);
    await orUndefined(removeIfDead(path, uid));
  }
  for (const entry of await readdir(folder)) {
    const pid = SOCKET.test(entry) ? pidOf(entry) : undefined;
    if (pid !== undefined && !isAlive(pid)) await orUndefined(removeIfDead(join(folder, entry), uid));
  }
}
