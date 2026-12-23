import { randomUUID } from "node:crypto";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const pathStat = (path) => {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
};

export function isMainModule(url, entry = process.argv[1]) {
  if (!entry || entry === "-") return false;
  try {
    return url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  } // stdin, eval, deleted entry points, or an inaccessible argv[1]
}

// Resolve aliases even when the final file (or a symlink's target) is not yet present.
export function canonicalPath(path, links = 0) {
  path = resolve(path);
  if (links > 40) throw new Error(`Too many symbolic links: ${path}`);
  try {
    return realpathSync(path);
  } catch (error) {
    if (error.code !== "ENOENT" || dirname(path) === path) throw error;
  }
  const parent = canonicalPath(dirname(path), links);
  const candidate = join(parent, basename(path));
  return pathStat(candidate)?.isSymbolicLink()
    ? canonicalPath(resolve(parent, readlinkSync(candidate)), links + 1)
    : candidate;
}

const pause = new Int32Array(new SharedArrayBuffer(4));
function acquireLock(path, deadline) {
  for (;;) {
    try {
      mkdirSync(path, { mode: 0o700 });
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (Date.now() >= deadline) {
        throw Object.assign(
          new Error(
            `Timed out waiting for file lock: ${path}. Verify that no writer is running before removing a leftover lock.`,
          ),
          { code: "ELOCKED" },
        );
      }
      Atomics.wait(pause, 0, 0, Math.min(20, Math.max(1, deadline - Date.now())));
    }
  }
  const identity = lstatSync(path),
    ownerPath = join(path, "owner");
  const owner = `${process.pid}\n${randomUUID()}\n`;
  try {
    writeFileSync(ownerPath, owner, { flag: "wx", mode: 0o600 });
  } catch (error) {
    try {
      rmdirSync(path);
    } catch {
      /* Never recursively remove an unowned lock. */
    }
    throw error;
  }
  const assertOwned = () => {
    const current = pathStat(path);
    if (
      !current?.isDirectory() ||
      current.dev !== identity.dev ||
      current.ino !== identity.ino ||
      !pathStat(ownerPath)?.isFile() ||
      readFileSync(ownerPath, "utf8") !== owner
    ) {
      throw new Error(`File lock ownership changed: ${path}`);
    }
  };
  return {
    assertOwned,
    release: () => {
      assertOwned();
      unlinkSync(ownerPath);
      rmdirSync(path);
    },
  };
}

// Lock canonical targets and any aliases used by cooperating writers.
export function withFileLock(path, fn, { lockAliases = [], timeoutMs = 5000 } = {}) {
  const target = canonicalPath(path);
  const lockPaths = [
    ...new Set(
      [target, ...lockAliases.map((alias) => join(canonicalPath(dirname(alias)), basename(alias)))].map(
        (file) => `${file}.lock`,
      ),
    ),
  ].sort();
  const held = [],
    deadline = Date.now() + timeoutMs;
  let result, failure;
  try {
    for (const lockPath of lockPaths) held.push(acquireLock(lockPath, deadline));
    const assertLocked = () => {
      for (const lock of held) lock.assertOwned();
      if (canonicalPath(path) !== target) throw new Error(`File target changed while locked: ${path}`);
    };
    assertLocked();
    result = fn(target, assertLocked);
  } catch (error) {
    failure = error;
  }
  const cleanupErrors = [];
  for (const lock of held.reverse()) {
    try {
      lock.release();
    } catch (error) {
      cleanupErrors.push(error.message);
    }
  }
  if (cleanupErrors.length)
    throw new Error([failure?.message, ...cleanupErrors].filter(Boolean).join("\n"), { cause: failure });
  if (failure) throw failure;
  return result;
}

const fingerprint = (stat) => [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
export function readFileSnapshot(path) {
  const stat = pathStat(path);
  if (!stat) return null;
  if (!stat.isFile()) throw new Error(`Not a regular file: ${path}`);
  const bytes = readFileSync(path, "utf8");
  const after = pathStat(path);
  if (!after || fingerprint(stat) !== fingerprint(after)) throw new Error(`Path changed while reading: ${path}`);
  return { bytes, mode: stat.mode & 0o777, fingerprint: fingerprint(stat) };
}

export function assertFileSnapshot(path, expected, message = "Path changed during update") {
  let current;
  try {
    current = readFileSnapshot(path);
  } catch (error) {
    throw new Error(`${message}: ${path}`, { cause: error });
  }
  if (current?.bytes !== expected?.bytes || current?.fingerprint !== expected?.fingerprint)
    throw new Error(`${message}: ${path}`);
}

export function atomicWrite(path, content, { mode = 0o600, createOnly = false, beforeCommit } = {}) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, content, { flag: "wx", mode, flush: true });
    chmodSync(temp, mode); // Preserve permissions even with a restrictive umask.
    // A final comparison cannot prevent races with writers that ignore the lock.
    beforeCommit?.();
    if (createOnly) linkSync(temp, path);
    else renameSync(temp, path);
  } finally {
    if (pathStat(temp)) unlinkSync(temp);
  }
}
