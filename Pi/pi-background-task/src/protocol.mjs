/**
 * What Pi and the runner in a task's terminal agree on. The runner is a plain Node program, and Node strips no types
 * from files under node_modules, so this is JavaScript. The Pi that reads a task's files may run another release than
 * the one that started it: names and formats do not change.
 */

import { randomUUID } from "node:crypto";
import { existsSync, linkSync, renameSync, rmSync, writeFileSync } from "node:fs";

export const SCHEMA_VERSION = 1;
export const MAX_RECORD_BYTES = 1024 * 1024;
export const MAX_LOG_BYTES = 50 * 1024 * 1024;

export const FILES = Object.freeze({
  meta: "meta.json",
  log: "output.log",
  result: "result.json",
  gate: "start.signal",
  stop: "cancel.json",
});

/** Is there as soon as the last of the output is in the log. */
export const endMark = (/** @type {string} */ log) => `${log}.done`;

/** How long the runner waits: for Pi at its gate, between looks at its owner, for Pi at a timeout, for a stopped group. */
export const RUNNER_LIMITS = Object.freeze({
  gate: 10_000,
  owner: 3_000,
  timeout: 3_000,
  group: 2_000,
});

/** What Pi's bash tool tells a command about its session. */
export const SESSION_VARIABLES = /** @type {const} */ ([
  "PI_SESSION_ID",
  "PI_SESSION_FILE",
  "PI_PROVIDER",
  "PI_MODEL",
  "PI_REASONING_LEVEL",
]);

/** The pid in the id of a Pi process, `run_<time>_p<pid>_<suffix>`. */
export function pidOf(/** @type {unknown} */ instanceId) {
  const pid = Number(/_p(\d+)_/.exec(String(instanceId))?.[1]);
  return Number.isSafeInteger(pid) && pid > 1 ? pid : undefined;
}

/** EPERM is a no: another user's process got the id, which a Pi or a runner of this user cannot be. */
export function isAlive(/** @type {number} */ pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Pi and the runner can both record how a task ended, and why: the first one counts, and readers see it whole. */
export function writeOnce(/** @type {string} */ path, /** @type {unknown} */ record) {
  const draft = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(draft, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    publish(draft, path);
  } finally {
    rmSync(draft, { force: true });
  }
}

/** exFAT and some network drives have no hard links: there a look before the rename has to do. */
function publish(/** @type {string} */ draft, /** @type {string} */ path) {
  try {
    linkSync(draft, path);
  } catch {
    if (!existsSync(path)) renameSync(draft, path);
  }
}

export const stoppedStatus = (/** @type {unknown} */ reason) => (reason === "timed_out" ? "timed_out" : "cancelled");
