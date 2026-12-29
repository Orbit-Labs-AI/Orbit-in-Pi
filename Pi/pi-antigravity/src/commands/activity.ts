import { boardItems } from "../activity/records.ts";
import { targetOf } from "../activity/target.ts";
import { UsageError } from "../kit/command/hub.ts";
import type { PaneConversation } from "../panes/panes.ts";
import { currentConversation } from "../sessions/binding.ts";
import { swarmReport } from "../swarm/text.ts";
import { needConversation, type CommandCall } from "./call.ts";

/** The conversation of the session whose agents work or worked last, else the one it is on. */
function conversationWithAgents(call: CommandCall): PaneConversation | undefined {
  const { binding } = call;
  if (!binding) return undefined;
  const { activeSwarmConvId, orchSessionId, lastSwarmConvId, accountId } = binding;
  const known = [activeSwarmConvId, orchSessionId, lastSwarmConvId].flatMap((id) => (id ? [{ id, accountId }] : []));
  return known.find((one) => call.telemetry(one).readTeam(one.id)) ?? currentConversation(binding);
}

/** Everything the agents of the session said and did. */
export async function activity(call: CommandCall): Promise<void> {
  const conversation = needConversation(conversationWithAgents(call));
  const { swarms } = call.runtime;
  const team = swarms.crew(conversation);
  const about = call.text;
  const target = targetOf(about, team);
  if (!target) {
    const names = team.members.map(({ name }) => `@${name}`).join(", ");
    const last = team.posts.at(-1)?.seq;
    throw new UsageError(`There is no ${about} here, only ${names}${last ? ` and the messages up to #${last}` : ""}.`);
  }
  if (call.ctx.mode === "tui") return swarms.open(about, conversation);
  const { agent, message } = target;
  const messages = boardItems(team, agent, message).map(
    ({ id, by, to, post }) => `${id} ${by.name} → ${to.join(", ") || "the board"}\n${post.text}`,
  );
  if (!message) messages.unshift(swarmReport(team, agent));
  call.say(messages.join("\n\n"));
}
