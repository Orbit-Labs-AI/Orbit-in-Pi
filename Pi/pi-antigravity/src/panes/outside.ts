import type { Exec, RexClient } from "../kit/rex/client.ts";

const TIMEOUT_MS = 10_000;
const OPENERS: Partial<Record<NodeJS.Platform, string>> = { darwin: "open", linux: "xdg-open" };

/** Opens a file or an address in Rex, else in the program the system has for it. False when neither did. */
export async function openOutside(exec: Exec, target: string, rex?: Pick<RexClient, "run">): Promise<boolean> {
  const inRex = rex?.run(["open", target]).then(
    () => true,
    () => false,
  );
  if (await inRex) return true;
  const opener = OPENERS[process.platform];
  if (!opener) return false;
  const result = await exec(opener, [target], { timeout: TIMEOUT_MS }).catch(() => undefined);
  return result?.code === 0;
}
