import { UsageError } from "../kit/command/hub.ts";
import type { PaneConversation } from "../panes/panes.ts";
import { VIEWS } from "../panes/views.ts";
import { swarmReport, swarmSummary } from "../swarm/text.ts";
import type { CommandCall } from "./call.ts";

/** One word that can be a conversation's id, so that "swarm board game engine" is a task and asks for no board. */
const isId = (text: string): boolean => !text || /^(?:[0-9a-f]{8,}|[\w-]*[\d-][\w-]*)$/i.test(text);

const NO_SWARM = "There is no Swarm in this Pi session yet. Start one with /agy swarm <task>.";

function need(conversation: PaneConversation | undefined): PaneConversation {
  if (!conversation) throw new UsageError(NO_SWARM);
  return conversation;
}

async function board(call: CommandCall, conversation: PaneConversation): Promise<void> {
  const { panes, telemetry } = call.runtime;
  if (await panes.view(VIEWS.board, conversation, call.ctx)) return;
  const status = telemetry.for(conversation.accountId).readSwarmStatus(conversation.id);
  if (!status) throw new UsageError(`No Swarm found for conversation ${conversation.id.slice(0, 8)}.`);
  call.say(
    `${swarmSummary(status)}\nIn the Rex terminal its board opens beside Pi; /agy swarm web shows it in the browser.`,
  );
}

function report(call: CommandCall, conversation: PaneConversation): void {
  const status = call.telemetry(conversation).readSwarmStatus(conversation.id);
  if (!status) throw new UsageError(`No Swarm found for conversation ${conversation.id.slice(0, 8)}.`);
  call.say(swarmReport(status));
}

const ACTIONS: Readonly<Record<string, (call: CommandCall, named: string) => Promise<void> | void>> = {
  board: (call, named) => board(call, need(call.swarm(named))),
  status: (call, named) => report(call, need(call.swarm(named))),
  // Without a Swarm it shows the list of all.
  web: async (call, named) => call.say(await call.runtime.panes.page("swarm-web", call.swarm(named), call.ctx)),
};

export async function swarm(call: CommandCall): Promise<void> {
  const [action = "", ...rest] = call.words;
  const named = rest.join(" ");
  const name = action.toLowerCase();
  if (name === "close" && !named) await close(call);
  else if (Object.hasOwn(ACTIONS, name) && isId(named)) await ACTIONS[name]?.(call, named);
  else if (action) await call.runtime.commands.run(`/swarm ${call.text}`, call.ctx);
  else {
    const latest = call.swarm();
    if (!latest || !call.telemetry(latest).readSwarmStatus(latest.id)) throw new UsageError(NO_SWARM);
    await board(call, latest);
  }
}

async function close(call: CommandCall): Promise<void> {
  const isClosed = await call.runtime.swarms.close(call.piSessionId);
  const done = isClosed ? "Closed Swarm board pane" : "Stopped Swarm watch";
  call.say(`${done} and returned session to default profile routing.`);
}
