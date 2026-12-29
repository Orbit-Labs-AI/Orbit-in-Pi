import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { TaskRegistry } from "../tasks/registry.ts";
import { killTool, sendTool, startTool } from "./control.ts";
import { logsTool, statusTool, waitTool } from "./inspect.ts";
import { registerTaskTool } from "./tool.ts";

export function registerTools(
  pi: Pick<ExtensionAPI, "registerTool" | "appendEntry" | "getSettings">,
  tasks: () => Promise<TaskRegistry>,
): void {
  registerTaskTool(pi, tasks, startTool(pi));
  registerTaskTool(pi, tasks, statusTool);
  registerTaskTool(pi, tasks, logsTool);
  registerTaskTool(pi, tasks, sendTool);
  registerTaskTool(pi, tasks, waitTool);
  registerTaskTool(pi, tasks, killTool);
}
