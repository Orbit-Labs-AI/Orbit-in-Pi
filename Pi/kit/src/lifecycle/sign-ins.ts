import { execFile } from "node:child_process";
import { join } from "node:path";
import { readJsonFile, HOST_JSON_BYTES } from "../json.ts";

export function storedSignIns(agentDir: string, ids: readonly string[] = []): string[] {
  if (!ids.length) return [];
  const read = readJsonFile(join(agentDir, "auth.json"), HOST_JSON_BYTES);
  if (read.state === "unreadable")
    throw new Error(`Cannot check sign-ins: auth.json was not read because ${read.reason}.`);
  if (read.state === "missing") return [];
  return [...new Set(ids)].filter((id) => Object.hasOwn(read.value, id));
}

/** The pi CLI of this process; undefined when an SDK program embeds Pi. */
function piCli(): string[] | undefined {
  if (/(?:^|[\\/])pi(?:\.exe)?$/i.test(process.execPath)) return [process.execPath];
  const entry = process.argv[1] ?? "";
  const launcher = /(?:^|[\\/])pi(?:\.m?js)?$|[\\/]pi-coding-agent[\\/]dist[\\/](?:bundle[\\/])?cli\.m?js$/;
  return launcher.test(entry) ? [process.execPath, entry] : undefined;
}

/** Signs accounts out through `pi auth logout`, which takes Pi's own lock on auth.json. Returns those that stay. */
export async function signOut(
  agentDir: string,
  ids: readonly string[],
): Promise<{ failed: string[]; manual: string[] }> {
  const [command, ...prefix] = piCli() ?? [];
  if (!command) return { failed: [], manual: [...ids] };
  const failed: string[] = [];
  for (const id of ids) {
    const options = { env: { ...process.env, PI_CODING_AGENT_DIR: agentDir }, timeout: 30_000, windowsHide: true };
    const done = await new Promise<boolean>((resolve) => {
      execFile(command, [...prefix, "auth", "logout", id], options, (error) => resolve(!error));
    });
    if (!done) failed.push(id);
  }
  return { failed, manual: [] };
}
