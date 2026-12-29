import { callState } from "../acp/tool-calls.ts";
import { PATH_ARGUMENTS, toolSummary } from "../acp/tool-details.ts";
import type { ConversationRef } from "../acp/types.ts";
import type { AgyEvent, CallLine, Speaker, ToolCallEvent } from "../entries.ts";
import { plural } from "../kit/text.ts";
import { basePiSessionId } from "../sessions/ids.ts";
import type { SwarmMember, SwarmStatus } from "../swarm/status.ts";
import { displaySafe } from "../text/display.ts";
import { field, firstField } from "../values.ts";
import type { ActivityWidget } from "./widget.ts";

/** A turn that never ends, such as one of a session the user left, must not keep its events for good. */
const MAX_EVENTS = 200;
const MAX_SESSIONS = 16;

/** Tools that only look, and those AGY keeps its own books with. */
const LOOKS = /^(?:read|view|list|find|grep|glob|search|web_search|fetch)(?:_|$)/;
const KEEPS_BOOKS = new Set(["post_message", "swarm_wait", "swarm", "manage_task", "schedule", "update_steps"]);

interface Agents {
  team(conversation: ConversationRef): SwarmStatus | undefined;
  speaker(conversation: ConversationRef): Speaker;
}

interface Held {
  readonly events: Map<string, AgyEvent>;
  count: number;
  leftOut: number;
  conversation?: ConversationRef | undefined;
}

function isRoutine({ name = "", status, from, diff, artifactMeta, mcpServer }: ToolCallEvent): boolean {
  const isPlain = !from && !diff && !artifactMeta && !mcpServer && callState(status) === "done";
  return isPlain && (LOOKS.test(name) || KEEPS_BOOKS.has(name));
}

function isToldElsewhere({ name, status, from }: ToolCallEvent, members: readonly SwarmMember[]): boolean {
  if (name === "invoke_subagent") return callState(status) === "done" && members.some(({ startedBy }) => startedBy);
  return members.some(({ conversationId }) => conversationId === from?.conversationId);
}

function callLine({ name = "tool", status, args = {} }: ToolCallEvent): CallLine {
  return {
    name,
    state: callState(status),
    ...field("about", toolSummary(name, args)),
    ...field("path", firstField(args, PATH_ARGUMENTS)),
  };
}

/** Pi adds a reply only once it is complete: an entry written earlier would stand above the reply it belongs to. */
export class TurnDisplay {
  readonly #widget: ActivityWidget;
  readonly #append: (event: AgyEvent) => void;
  readonly #agents: Agents;
  readonly #held = new Map<string, Held>();

  constructor(widget: ActivityWidget, append: (event: AgyEvent) => void, agents: Agents) {
    this.#widget = widget;
    this.#append = append;
    this.#agents = agents;
  }

  show(piSessionId: string, raw: AgyEvent, conversation?: ConversationRef): void {
    // AGY's texts hold what its tools printed: neither terminal control nor secrets reach the screen or the session file.
    const event = displaySafe(raw);
    const held = this.#of(basePiSessionId(piSessionId));
    held.conversation = conversation ?? held.conversation;
    if (event.kind === "plan" && event.planEntries) this.#widget.showPlan(event.planEntries);
    if (event.kind !== "tool_call" || this.#noteTool(event)) this.#hold(held, event);
    // Nothing is left of a call that was announced and never made.
    else if (callState(event.status) === "not made") held.events.delete(keyOf(event));
  }

  /** Something for the user that is not part of a reply; without a turn it is written at once. */
  notice(piSessionId: string, text: string, isIdle: boolean): void {
    this.show(piSessionId, { kind: "notice", timestamp: Date.now(), text });
    if (isIdle) this.flush(piSessionId);
  }

  write(event: AgyEvent): void {
    this.#append(displaySafe(event));
  }

  flush(piSessionId: string): readonly AgyEvent[] {
    const held = this.#held.get(piSessionId);
    this.#held.delete(piSessionId);
    if (!held?.events.size) return [];
    const told = this.#told(held);
    for (const event of told) this.#append(event);
    return told;
  }

  /** The events of a turn with who acted. Routine calls that follow each other share one. */
  #told({ events, leftOut, conversation }: Held): AgyEvent[] {
    const from = conversation && this.#agents.speaker(conversation);
    const members = (conversation && this.#agents.team(conversation)?.members) ?? [];
    const told: AgyEvent[] = [];
    let row: ToolCallEvent[] = [];
    const endRow = (): void => {
      if (row.length < 2 || !from) told.push(...row.map((call) => ({ ...field("from", from), ...call })));
      else told.push({ kind: "tool_calls", from, calls: row.map(callLine), ...field("timestamp", row[0]?.timestamp) });
      row = [];
    };
    for (const event of events.values()) {
      if (event.kind === "tool_call" && isRoutine(event)) {
        row.push(event);
        continue;
      }
      endRow();
      // What a member of the team does, and the task a subagent got, is told from AGY's own records.
      if (event.kind === "tool_call" && isToldElsewhere(event, members)) continue;
      told.push(event.kind === "notice" ? event : { ...field("from", from), ...event });
    }
    endRow();
    if (!leftOut) return told;
    const text = `The first ${plural(leftOut, "step")} of this turn can be read in /agy activity.`;
    return [{ kind: "notice", timestamp: Date.now(), text }, ...told];
  }

  /** Whether the transcript wants to know: a call that has only begun says nothing yet. */
  #noteTool({ toolCallId = "", name = "tool", status, diff, output, artifactMeta, from }: ToolCallEvent): boolean {
    if (callState(status) !== "running") {
      this.#widget.toolEnded(toolCallId);
      return callState(status) !== "not made";
    }
    if (!from) this.#widget.toolStarted(toolCallId, name);
    return Boolean(diff || output || artifactMeta);
  }

  #hold(held: Held, event: AgyEvent): void {
    const { events } = held;
    events.set(event.kind === "tool_call" ? keyOf(event) : `event ${held.count++}`, event);
    const [oldest] = events.keys();
    if (oldest === undefined || events.size <= MAX_EVENTS) return;
    events.delete(oldest);
    held.leftOut++;
  }

  /** Taken out and put back, so that the sessions stand in the order they were used. */
  #of(piSessionId: string): Held {
    const held = this.#held.get(piSessionId) ?? { events: new Map<string, AgyEvent>(), count: 0, leftOut: 0 };
    this.#held.delete(piSessionId);
    this.#held.set(piSessionId, held);
    const [oldest] = this.#held.keys();
    if (oldest !== undefined && this.#held.size > MAX_SESSIONS) this.#held.delete(oldest);
    return held;
  }
}

const keyOf = ({ toolCallId = "" }: ToolCallEvent): string => `call ${toolCallId}`;
