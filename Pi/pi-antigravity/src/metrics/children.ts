import type { AgentObservationV2 } from "../kit/metrics/contract.ts";
import type { ChildConversation } from "../telemetry/types.ts";
import { stepObservation, type ObservationTarget, type StepOrigin } from "./observations.ts";
import { StepCursors, type StepReading } from "./step-cursors.ts";

type ChildMode = Extract<AgentObservationV2["mode"], "boost" | "teamwork" | "subagent" | "workflow">;

export interface ChildReading extends StepReading {
  readChildren(conversationId: string): readonly ChildConversation[];
}

const MODES: Readonly<Record<string, ChildMode>> = {
  "/boost": "boost",
  "/teamwork": "teamwork",
  "/goal": "workflow",
  "/schedule": "workflow",
};

/** What the agents are that a turn starts, from the AGY command the turn began with. */
export const childModeFor = (command = ""): ChildMode => MODES[command] ?? "subagent";

interface Root {
  readonly piSessionId: string;
  readonly accountId: string;
  readonly mode: ChildMode;
}

interface Child extends StepOrigin {
  readonly root: string;
  readonly mode: ChildMode;
}

/** What AGY's agents use no reply of Pi carries, so each step of theirs is reported once. */
export class ChildConversations {
  readonly #readerFor: (accountId: string) => ChildReading;
  readonly #roots = new Map<string, Root>();
  readonly #children = new Map<string, Child>();
  readonly #cursors = new StepCursors();

  constructor(readerFor: (accountId: string) => ChildReading) {
    this.#readerFor = readerFor;
  }

  /** The children it starts from now on are of this mode; earlier ones keep theirs. */
  setRoot(conversationId: string, root: Root): void {
    this.#roots.set(conversationId, root);
  }

  has(rootId: string): boolean {
    return this.#of(rootId).length > 0;
  }

  ownerOf(rootId: string): string | undefined {
    return this.#roots.get(rootId)?.piSessionId;
  }

  collect(rootId: string, target: ObservationTarget): AgentObservationV2[] {
    const root = this.#roots.get(rootId);
    if (!root) return [];
    const reader = this.#readerFor(root.accountId);
    this.#discover(rootId, root, reader);
    return this.#of(rootId).flatMap((child) =>
      this.#cursors.take(reader, child.conversationId).map((step) => stepObservation(step, child, target)),
    );
  }

  #of(rootId: string): Child[] {
    return [...this.#children.values()].filter(({ root }) => root === rootId);
  }

  /** A conversation belongs to the first root that names it. */
  #discover(rootId: string, root: Root, reader: ChildReading): void {
    const open = [rootId];
    const seen = new Set(open);
    for (let id = open.shift(); id !== undefined; id = open.shift()) {
      const parent = this.#children.get(id);
      for (const started of reader.readChildren(id)) {
        const { conversationId } = started;
        if (seen.has(conversationId)) continue;
        seen.add(conversationId);
        const child = this.#children.get(conversationId) ?? this.#child(started, rootId, root, parent);
        this.#children.set(conversationId, child);
        if (child.root === rootId) open.push(conversationId);
      }
    }
  }

  #child({ conversationId, tool, role }: ChildConversation, root: string, from: Root, parent?: Child): Child {
    const mode = tool === "run_workflow" ? "workflow" : (parent?.mode ?? from.mode);
    return {
      root,
      conversationId,
      source: `antigravity-${mode}`,
      mode,
      // Two runs each have a "Team Member One".
      agentId: `${role ?? `${mode}-agent`}@${conversationId.slice(0, 8)}`,
      parentAgentId: parent?.agentId ?? null,
      provider: from.accountId,
    };
  }
}
