import { UsageError } from "../kit/command/hub.ts";
import { VIEWS } from "../panes/views.ts";
import { needConversation, type CommandCall } from "./call.ts";

export async function diff(call: CommandCall): Promise<void> {
  call.say(await call.runtime.panes.diff(call.conversation, call.ctx));
}

const liveView =
  (name: "tasks" | "agents") =>
  async (call: CommandCall): Promise<void> => {
    const isShown = await call.runtime.panes.view(VIEWS[name], needConversation(call.conversation), call.ctx);
    if (!isShown) throw new UsageError(`Run inside the Rex TUI to see AGY's ${VIEWS[name].command} view.`);
  };

export const tasks = liveView("tasks");
export const subagents = liveView("agents");

export async function metrics(call: CommandCall): Promise<void> {
  call.say(await call.runtime.panes.page("metrics", call.conversation, call.ctx));
}

export async function panes(call: CommandCall): Promise<void> {
  const { panes: open } = call.runtime;
  if (call.words[0]?.toLowerCase() === "close") {
    call.runtime.swarms.stop();
    await open.closeAll();
    call.say("Closed all Antigravity Rex panes and stopped sidecars.");
    return;
  }
  const { block, open: shown, pages } = open.status;
  const list = Object.entries(shown).map(([key, pane]) => `${key}=${pane}`);
  call.say(
    [
      `Antigravity Rex Panes (${block ? `in Rex ${block}` : "outside Rex"})`,
      `  open panes: ${list.join(", ") || "none"}`,
      `  sidecars:   ${pages.join(", ") || "none"}`,
    ].join("\n"),
  );
}
