import { processState } from "../kit/process-state.ts";
import { newInstanceId } from "../records/names.ts";

/** Where liming's pi-background-task, which this package replaces, keeps the id: its running tasks stay ours. */
const LEGACY_INSTANCE = Symbol.for("pi-background-task.instance-id");

const isText = (value: unknown): value is string => typeof value === "string";
const isNames = (value: unknown): value is Set<string> => value instanceof Set;

/** One id for each Pi process. A reloaded extension, also one of another release, still owns its tasks by it. */
export function instanceId(): string {
  const earlier: unknown = Reflect.get(globalThis, LEGACY_INSTANCE);
  const create = (): string => (isText(earlier) ? earlier : newInstanceId());
  return processState("orbit.pi-background-task.instance-id", create, isText);
}

/** The projects this process started tasks in: after a /resume into another one, the tasks of the first run on. */
export function startedProjects(): Set<string> {
  return processState("orbit.pi-background-task.started-projects", () => new Set<string>(), isNames);
}
