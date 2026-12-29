import { rmSync } from "node:fs";
import { editJsonFile, readJsonFile } from "../kit/json.ts";
import { errorMessage } from "../kit/text.ts";
import { stateWritesBlocked } from "../state/files.ts";
import { agyUpdatePath } from "../state/paths.ts";
import type { AgyCli } from "./cli.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 180_000;

interface AgyUpdate {
  readonly updated: boolean;
  readonly from?: string;
  readonly to?: string;
  readonly error?: string;
}

/** What `agy update` printed: that there is nothing newer, or the version it moved to. */
export function parseAgyUpdateOutput(output: string, before?: string): { updated: boolean; to?: string } {
  if (/already (?:on|running) the latest/i.test(output)) return { updated: false };
  const versions = [...output.matchAll(/\b\d+\.\d+\.\d+\b/g)].map(([version]) => version);
  const to = versions.filter((version) => version !== before).at(-1);
  return to ? { updated: true, to } : { updated: false };
}

async function update(cli: AgyCli): Promise<AgyUpdate> {
  const from = (await cli.release()).version;
  const known = from ? { from } : {};
  const { code, stdout, stderr } = await cli.run(["update"], { timeoutMs: TIMEOUT_MS });
  const output = `${stdout}\n${stderr}`;
  if (code !== 0)
    return { updated: false, ...known, error: output.trim().split("\n").slice(-3).join(" ") || `exit ${code}` };
  const { updated, to: printed } = parseAgyUpdateOutput(output, from);
  const to = updated ? ((await cli.release()).version ?? printed) : from;
  return { updated: updated && to !== from, ...known, ...(to ? { to } : {}) };
}

/** At most once a day: agy's terminal interface, which updates itself, is never opened on some machines. */
export async function updateAgyDaily(
  cli: AgyCli,
  options: { file?: string; now?: () => number } = {},
): Promise<AgyUpdate | undefined> {
  if (process.env.PI_OFFLINE || stateWritesBlocked()) return undefined;
  const { file = agyUpdatePath(), now = Date.now } = options;
  const time = now();
  const checkedAt = new Date(time).toISOString();
  let isClaimed = false;
  try {
    // It holds nothing but this note, and a damaged one must not end the updates for good.
    if (readJsonFile(file).state === "unreadable") rmSync(file, { force: true });
    // Reserve the check under the cross-process lock, not the minutes agy can spend downloading.
    editJsonFile(file, ({ checkedAt: last } = {}) => {
      isClaimed = typeof last !== "string" || !(time - Date.parse(last) < DAY_MS);
      return isClaimed ? { checkedAt } : undefined;
    });
  } catch (error) {
    return { updated: false, error: errorMessage(error) };
  }
  if (!isClaimed) return undefined;
  const result = await update(cli).catch((error: unknown) => ({ updated: false, error: errorMessage(error) }));
  if (stateWritesBlocked()) return result;
  const { from, to }: AgyUpdate = result;
  try {
    editJsonFile(file, (current) => (current?.checkedAt === checkedAt ? { checkedAt, from, to } : undefined));
  } catch (error) {
    return { ...result, error: errorMessage(error) };
  }
  return result;
}
