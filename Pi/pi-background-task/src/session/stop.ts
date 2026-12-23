import { orUndefined } from "../async.ts";
import { errorMessage } from "../kit/text.ts";
import { socketName } from "../records/names.ts";
import { TaskRegistry } from "../tasks/registry.ts";
import { TmuxServer } from "../terminal/tmux.ts";
import type { OpenTasks } from "./open.ts";
import { instanceId, startedProjects } from "./process.ts";

/**
 * Stops the tasks this process started, whatever project it was in then, and ends its tmux server. A task that still
 * runs is an error and keeps its terminal, unless Pi quits: then what does not stop goes with the server.
 */
export async function stopStartedTasks(open: OpenTasks | undefined, quit: boolean): Promise<void> {
  const failures: string[] = [];
  for (const project of startedProjects()) {
    const known = open?.project === project ? open.registry : undefined;
    const tasks = known ?? new TaskRegistry({ project, instanceId: instanceId() });
    await tasks.stopAll().catch((error: unknown) => void failures.push(errorMessage(error)));
    if (!known) tasks.dispose();
  }
  if (failures.length && !quit) throw new Error(failures.join("; "));
  const close = new TmuxServer(socketName(instanceId())).close();
  await (quit ? orUndefined(close) : close);
}
