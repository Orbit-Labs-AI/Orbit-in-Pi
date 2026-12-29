import { execFile } from "node:child_process";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { readJsonFile, HOST_JSON_BYTES } from "../json.ts";
import { piCli } from "../pi-cli.ts";

export function storedSignIns(agentDir: string, ids: readonly string[] = []): ReadonlyMap<string, unknown> {
  const entries = new Map<string, unknown>();
  if (!ids.length) return entries;
  const read = readJsonFile(join(agentDir, "auth.json"), HOST_JSON_BYTES);
  if (read.state === "unreadable")
    throw new Error(`Cannot check sign-ins: auth.json was not read because ${read.reason}.`);
  if (read.state === "read") for (const id of ids) if (Object.hasOwn(read.value, id)) entries.set(id, read.value[id]);
  return entries;
}

/** Signs accounts out through `pi auth logout`, which takes Pi's own lock on auth.json. Returns those that stay. */
export async function signOut(
  agentDir: string,
  approved: ReadonlyMap<string, unknown>,
): Promise<{ failed: string[]; manual: string[] }> {
  const [command, ...prefix] = piCli() ?? [];
  const failed: string[] = [];
  const manual: string[] = [];
  for (const [id, before] of approved) {
    // Cleanup and each call to Pi can take seconds. Another session may have signed in again under the same ID.
    const current = storedSignIns(agentDir, [id]);
    if (!current.has(id)) continue;
    if (!command || !isDeepStrictEqual(current.get(id), before)) {
      manual.push(id);
      continue;
    }
    const options = { env: { ...process.env, PI_CODING_AGENT_DIR: agentDir }, timeout: 30_000, windowsHide: true };
    const done = await new Promise<boolean>((resolve) => {
      execFile(command, [...prefix, "auth", "logout", id], options, (error) => resolve(!error));
    });
    if (!done) failed.push(id);
  }
  return { failed, manual };
}
