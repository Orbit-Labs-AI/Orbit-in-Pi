import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { AcpProfile } from "../agy/types.ts";
import { stateWritesBlocked } from "../state/files.ts";
import { acpLogPath, acpLogsDir } from "../state/paths.ts";

const MAX_BYTES = 2 * 1024 * 1024;
const NO_LOG = "/dev/null";
const PROFILES: readonly AcpProfile[] = ["strict", "orchestration"];

function rotateLog(file: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  if (size > MAX_BYTES) renameSync(file, `${file}.prev`);
}

/** Where agy writes the log of an account's process; nowhere when that is not possible. */
export function acpLogFile(profile: AcpProfile, accountId: string): string {
  const file = acpLogPath(profile, accountId);
  if (stateWritesBlocked()) return NO_LOG;
  try {
    rotateLog(file);
    return file;
  } catch {
    return NO_LOG;
  }
}

/** Removes the logs of accounts that are gone. Without any account nothing is taken for left over. */
export function sweepAcpLogs(accountIds: readonly string[], agentDir?: string): void {
  if (!accountIds.length) return;
  const kept = accountIds.flatMap((id) => PROFILES.map((profile) => basename(acpLogPath(profile, id, agentDir))));
  const folder = acpLogsDir(agentDir);
  try {
    for (const name of readdirSync(folder))
      if (/^acp-.+\.log(?:\.prev)?$/.test(name) && !kept.includes(name.replace(/\.prev$/, "")))
        rmSync(join(folder, name), { force: true });
  } catch {
    // There are none, or another Pi still writes one: the next start tries again.
  }
}
