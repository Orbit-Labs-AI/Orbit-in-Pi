import type { RexClient } from "../kit/rex/client.ts";
import type { AgyScreen } from "./views.ts";

export function rexScreen(rex: Pick<RexClient, "run">, block: string): AgyScreen {
  const run = (...args: string[]): Promise<string | undefined> => rex.run(args).catch(() => undefined);
  return {
    read: () => run("capture", "-b", block, "--trim"),
    type: async (text) => (await run("send", "-b", block, text)) !== undefined,
    enter: () => run("send-key", "-b", block, "enter"),
  };
}
