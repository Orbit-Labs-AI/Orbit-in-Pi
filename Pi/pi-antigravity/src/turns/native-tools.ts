import { artifactOf } from "../acp/tool-details.ts";
import type { AcpToolCall, AcpToolCallUpdate } from "../acp/types.ts";
import type { PlanEvent, ToolCallEvent } from "../entries.ts";
import { field, firstString } from "../values.ts";

export type NativeCall = Omit<AcpToolCallUpdate, "type">;

/** The calls of AGY's own tools in a turn. An update says only what changed, so what is known of a call is kept. */
export class NativeTools {
  readonly #calls = new Map<string, NativeCall>();
  /** Calls of Pi's tools, which Pi shows itself; not every update says whose call it is. */
  readonly #ofPi = new Set<string>();
  readonly #told = new Set<string>();

  /** What is known of a call after this; undefined for a call of Pi's tools. */
  note({ type: _type, ...news }: AcpToolCall | AcpToolCallUpdate): NativeCall | undefined {
    const { toolCallId: id } = news;
    const known = this.#calls.get(id);
    if (this.#ofPi.has(id) || (news.isBridgeCall && !known)) {
      this.#ofPi.add(id);
      return undefined;
    }
    const call = { ...known, ...news };
    this.#calls.set(id, call);
    return call;
  }

  /** Whether this is the first time a call is asked about for a reason. */
  isFirst(reason: string, id: string): boolean {
    const key = `${reason} ${id}`;
    const isFirst = !this.#told.has(key);
    this.#told.add(key);
    return isFirst;
  }
}

export function toolEvent({
  toolCallId,
  status,
  name,
  title,
  mcpServer,
  args = {},
  output,
  diffs = [],
  agentId,
}: NativeCall): ToolCallEvent {
  const [diff] = diffs;
  return {
    kind: "tool_call",
    timestamp: Date.now(),
    toolCallId,
    status,
    ...(agentId ? { from: { name: "unidentified agent", conversationId: agentId } } : {}),
    ...field("name", name),
    ...field("title", title),
    ...field("mcpServer", mcpServer),
    ...(Object.keys(args).length ? { args } : {}),
    ...(output === undefined ? {} : { output }),
    ...(diff ? { diff, allDiffs: diffs } : {}),
    ...field("artifactMeta", artifactOf(args)),
  };
}

/** The plan AGY hands over with `exit_plan_mode`; undefined for every other call. */
export function planOf({ name, args = {} }: NativeCall): PlanEvent | undefined {
  if (name !== "exit_plan_mode") return undefined;
  return { kind: "plan", timestamp: Date.now(), ...field("planText", firstString(args.plan, args.Plan)) };
}
