import type { BoardPost } from "./board.ts";
import { addressees, briefRecipient } from "./mentions.ts";

export interface MemberRun {
  readonly state: "working" | "waiting" | "asking" | "failed";
  readonly doing: { readonly name: string; readonly about: string };
  /** It sleeps, but something it started will wake it. */
  readonly wakesItself: boolean;
  /** How long silence is expected: a tool may run for hours, an answer may not. */
  readonly aliveUntil: number;
}

/** `stopped` was cut off in the middle of its work; of one that `ended` nobody knows whether it was done. */
export type MemberState = MemberRun["state"] | "done" | "stopped" | "ended";

/** An agent that works for a conversation: a member of its Swarm, or a subagent. */
export interface SwarmMember {
  readonly name: string;
  readonly conversationId: string;
  /** For a subagent: the agent that started it, and the step of that one with its task. */
  readonly startedBy?: { readonly agent: SwarmMember; readonly step: number };
  readonly role: string;
  readonly state: MemberState;
  readonly model?: string;
  readonly task?: string;
  readonly doing?: string;
  readonly wakesItself?: true;
  readonly aliveUntil?: number;
}

export function activityOf({
  state,
  doing,
  wakesItself,
  aliveUntil,
}: MemberRun): Pick<SwarmMember, "doing" | "wakesItself" | "aliveUntil"> {
  const words = [doing.name, doing.about].filter(Boolean).join(" ");
  return {
    ...(state === "waiting" ? {} : { doing: words || "thinking" }),
    ...(wakesItself ? { wakesItself } : {}),
    ...(aliveUntil ? { aliveUntil } : {}),
  };
}

/** Between two messages everybody can wait for a moment. */
const QUIET_MS = 120_000;

/** What becomes of each when AGY ends: nobody wakes one that waits any more, and one at work was cut off. */
const AT_END: Partial<Record<MemberState, MemberState>> = { waiting: "done", working: "stopped", asking: "stopped" };

const GONE: readonly MemberState[] = ["done", "stopped", "ended"];
const isLive = ({ state }: Pick<SwarmMember, "state">): boolean => !GONE.includes(state);
export const isBusy = ({ state }: SwarmMember): boolean => state === "working" || state === "asking";
const isActive = (member: SwarmMember): boolean => isBusy(member) || member.wakesItself === true;

/** These only watch the others, and go on sleeping when all work is done. */
const isObserver = ({ role }: SwarmMember): boolean => role === "narrator" || role === "monitor";

/** A Swarm at one moment: its coordinator, which is an AGY conversation, and the workers it started. */
export class SwarmStatus {
  readonly coordinatorId: string;
  readonly title: string;
  readonly members: readonly SwarmMember[];
  readonly posts: readonly BoardPost[];
  /** When anything of it was written last: its roster, its board or a step of a member. */
  readonly changedAt: () => number;

  constructor(
    coordinatorId: string,
    title: string,
    members: readonly SwarmMember[],
    posts: readonly BoardPost[],
    changedAt: () => number,
  ) {
    this.coordinatorId = coordinatorId;
    this.title = title;
    this.members = members;
    this.posts = posts;
    this.changedAt = changedAt;
  }

  get name(): string {
    return this.title || this.coordinatorId.slice(0, 8);
  }

  atEnd(): SwarmStatus {
    const { coordinatorId, title, members, posts, changedAt } = this;
    const ended = members.map((member) => ({ ...member, state: AT_END[member.state] ?? member.state }));
    return new SwarmStatus(coordinatorId, title, ended, posts, changedAt);
  }

  /** Whether there is a board with a roster, and not only agents that were started as subagents. */
  get isSwarm(): boolean {
    return this.workers.some(({ startedBy }) => !startedBy);
  }

  get workers(): SwarmMember[] {
    return this.members.filter(({ conversationId }) => conversationId !== this.coordinatorId);
  }

  get coordinator(): SwarmMember {
    const { coordinatorId, members } = this;
    const known = members.find(({ conversationId }) => conversationId === coordinatorId);
    return known ?? { name: "coordinator", role: "coordinator", conversationId: coordinatorId, state: "waiting" };
  }

  get tally(): ReadonlyMap<MemberState, number> {
    const tally = new Map<MemberState, number>();
    for (const { state } of this.members) tally.set(state, (tally.get(state) ?? 0) + 1);
    return tally;
  }

  memberNamed(name: string): SwarmMember | undefined {
    return this.members.find((member) => member.name === name);
  }

  /** Whom a message is for: a brief is for the new worker it names first, any other for all it calls on. */
  recipientsOf({ author, text, isBrief }: BoardPost): string[] {
    const names = this.members.map(({ name }) => name);
    if (isBrief) {
      const agent = briefRecipient(text);
      return agent ? [names.find((name) => name.toLowerCase() === agent.toLowerCase()) ?? agent] : [];
    }
    return addressees(text, names).filter((name) => name !== author);
  }

  /** One who waits is woken only by another member or by itself: when all of them wait, nobody is left to do it. */
  isWorking(now = Date.now()): boolean {
    const hands = this.hands;
    if (!hands.some(isLive)) {
      // The coordinator may dismiss its workers before summing up. Only its steps, not a RUNNING roster, say so.
      const lead = this.coordinator;
      return hands.some((worker) => !worker.startedBy) && isBusy(lead) && !!lead.doing;
    }
    const crew = this.members.filter((member) => !isObserver(member));
    return crew.some(isActive) || now - this.changedAt() < QUIET_MS;
  }

  /** The workers with work of their own. Without one a Swarm is just about to start. */
  get hands(): SwarmMember[] {
    return this.workers.filter((worker) => !isObserver(worker));
  }
}
