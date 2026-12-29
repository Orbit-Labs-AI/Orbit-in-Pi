import { accounts } from "./accounts.ts";
import { activity } from "./activity.ts";
import {
  agents,
  changelog,
  credits,
  hooks,
  mcpServers,
  permissions,
  plugins,
  remoteControl,
  savedConversations,
} from "./agy-cli.ts";
import { artifact } from "./artifacts.ts";
import type { CommandCall } from "./call.ts";
import { btw, compact, unbind } from "./conversation.ts";
import { commandList, context, models, run } from "./info.ts";
import { orchestrator } from "./orchestrator.ts";
import { status } from "./status.ts";
import { swarm } from "./swarm.ts";
import { usage } from "./usage.ts";
import { diff, metrics, panes, subagents, tasks } from "./views.ts";

export { CommandCall } from "./call.ts";

export const BODIES = {
  accounts,
  activity,
  agents,
  artifact,
  btw,
  changelog,
  commands: commandList,
  compact,
  context,
  conversations: savedConversations,
  credits,
  diff,
  hooks,
  mcp: mcpServers,
  metrics,
  models,
  orchestrator,
  panes,
  permissions,
  plugins,
  "remote-control": remoteControl,
  run,
  status,
  subagents,
  swarm,
  tasks,
  unbind,
  usage,
} satisfies Record<string, (call: CommandCall) => void | Promise<void>>;
