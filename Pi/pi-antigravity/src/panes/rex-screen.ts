import type { RexClient } from "../kit/rex/client.ts";
import type { AgyScreen } from "./views.ts";

export function rexScreen(rex: Pick<RexClient, "run">, block: string): AgyScreen {
  const run = (...args: string[]): Promise<string> => rex.run(args).catch(() => "");
  return {
    read: () => run("capture", "-b", block, "--trim"),
    type: (text) => run("send", "-b", block, text),
    enter: () => run("send-key", "-b", block, "enter"),
  };
}
