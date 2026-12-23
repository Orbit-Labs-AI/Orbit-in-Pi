import { isActiveStatus } from "../acp/tool-calls.ts";
import type { AgyEvent, ToolCallEvent } from "../entries.ts";
import { basePiSessionId } from "../sessions/ids.ts";
import { displaySafe } from "../text/display.ts";
import type { ActivityWidget } from "./widget.ts";

/** A turn that never ends, such as one of a session the user left, must not keep its events for good. */
const MAX_EVENTS = 200;
const MAX_SESSIONS = 16;

/** Pi adds a reply only once it is complete: an entry written earlier would stand above the reply it belongs to. */
export class TurnDisplay {
  readonly #widget: ActivityWidget;
  readonly #append: (event: AgyEvent) => void;
  readonly #held = new Map<string, AgyEvent[]>();

  constructor(widget: ActivityWidget, append: (event: AgyEvent) => void) {
    this.#widget = widget;
    this.#append = append;
  }

  show(piSessionId: string, raw: AgyEvent): void {
    // AGY's texts hold what its tools printed: neither terminal control nor secrets reach the screen or the session file.
    const event = displaySafe(raw);
    if (event.kind === "plan" && event.planEntries) this.#widget.showPlan(event.planEntries);
    if (event.kind !== "tool_call" || this.#noteTool(event)) this.#hold(basePiSessionId(piSessionId), event);
  }

  /** Something for the user that is not part of a reply; without a turn it is written at once. */
  notice(piSessionId: string, text: string, isIdle: boolean): void {
    this.show(piSessionId, { kind: "notice", timestamp: Date.now(), text });
    if (isIdle) this.flush(piSessionId);
  }

  flush(piSessionId: string): readonly AgyEvent[] {
    const held = this.#held.get(piSessionId) ?? [];
    this.#held.delete(piSessionId);
    for (const event of held) this.#append(event);
    return held;
  }

  /** Whether the transcript wants to know: a call that has only begun says nothing yet. */
  #noteTool({ toolCallId = "", name = "tool", status, diff, output, artifactMeta }: ToolCallEvent): boolean {
    if (!isActiveStatus(status)) {
      this.#widget.toolEnded(toolCallId);
      return true;
    }
    this.#widget.toolStarted(toolCallId, name);
    return Boolean(diff || output || artifactMeta);
  }

  /** One entry for each call, as it was last. */
  #hold(piSessionId: string, event: AgyEvent): void {
    const held = this.#held.get(piSessionId) ?? [];
    const isSameCall = (other: AgyEvent): boolean =>
      event.kind === "tool_call" && other.kind === "tool_call" && event.toolCallId === other.toolCallId;
    const known = held.findIndex(isSameCall);
    const next = known < 0 ? [...held, event] : held.with(known, event);
    // Taken out first, so that the sessions stand in the order they were used.
    this.#held.delete(piSessionId);
    this.#held.set(piSessionId, next.slice(-MAX_EVENTS));
    const [oldest] = this.#held.keys();
    if (oldest !== undefined && this.#held.size > MAX_SESSIONS) this.#held.delete(oldest);
  }
}
