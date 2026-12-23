import { hostname } from "node:os";
import { isAlive, pidOf } from "../protocol.mjs";
import type { TaskMeta } from "../records/task.ts";

export function hasExited(instanceId: string): boolean {
  const pid = pidOf(instanceId);
  return pid !== undefined && !isAlive(pid);
}

/**
 * Whether the Pi that started a task is gone. The folder of a project can be used from another host, a VM or a container
 * as well, where a process id says nothing about ours.
 */
export function ownerIsGone({ ownerHost = hostname(), ownerInstanceId }: TaskMeta): boolean {
  return ownerHost === hostname() && hasExited(ownerInstanceId);
}
